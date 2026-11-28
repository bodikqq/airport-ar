import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionRuntime } from '../src/xr/session-runtime.js';
import {
  PoseSessionAdapter,
  evaluatePoseValidity,
  type PoseSample,
} from '../src/xr/session-state.js';

type XrListener = () => void;

const viewerPose: PoseSample = {
  position: { x: 0.5, y: 1.65, z: -1 },
  orientation: { x: 0, y: 0, z: 0, w: 1 },
  emulatedPosition: false,
};

function asXrPose(pose: PoseSample) {
  return {
    transform: {
      position: pose.position,
      orientation: pose.orientation,
    },
    emulatedPosition: pose.emulatedPosition,
  };
}

class FakeReferenceSpace {
  readonly resetListeners = new Set<XrListener>();
  readonly addEventListener = vi.fn((type: string, listener: XrListener) => {
    if (type === 'reset') {
      this.resetListeners.add(listener);
    }
  });
  readonly removeEventListener = vi.fn((type: string, listener: XrListener) => {
    if (type === 'reset') {
      this.resetListeners.delete(listener);
    }
  });

  emitReset(): void {
    for (const listener of this.resetListeners) {
      listener();
    }
  }
}

class FakeSession {
  readonly endListeners = new Set<XrListener>();
  inputSources: unknown[] = [];
  environmentBlendMode = 'additive';
  readonly addEventListener = vi.fn((type: string, listener: XrListener) => {
    if (type === 'end') {
      this.endListeners.add(listener);
    }
  });
  readonly removeEventListener = vi.fn(
    (type: string, listener: XrListener) => {
      if (type === 'end') {
        this.endListeners.delete(listener);
      }
    },
  );
  readonly requestReferenceSpace = vi.fn(async (type: string) => {
    const space = this.referenceSpaces[type];
    if (!space) {
      throw new Error(`No ${type} reference space`);
    }
    return space;
  });

  constructor(
    readonly referenceSpaces: Record<string, FakeReferenceSpace> = {
      'local-floor': new FakeReferenceSpace(),
    },
  ) {}

  emitEnd(): void {
    for (const listener of [...this.endListeners]) {
      listener();
    }
  }
}

class FakeXrManager {
  session: FakeSession | null = null;
  referenceSpace: FakeReferenceSpace | null = null;
  readonly listeners = new Map<string, Set<XrListener>>();
  readonly getSession = vi.fn(() => this.session);
  readonly getReferenceSpace = vi.fn(() => this.referenceSpace);
  readonly addEventListener = vi.fn((type: string, listener: XrListener) => {
    const listeners = this.listeners.get(type) ?? new Set<XrListener>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  });
  readonly removeEventListener = vi.fn(
    (type: string, listener: XrListener) => {
      this.listeners.get(type)?.delete(listener);
    },
  );

  emit(type: string): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener();
    }
  }
}

function createFakeMarker() {
  return {
    position: { x: 0, y: 0.012, z: -1.25 },
    armForNewSession: vi.fn(),
    placeFromHead: vi.fn((head: PoseSample) => ({
      x: head.position.x,
      y: 0.012,
      z: head.position.z - 1.25,
    })),
    update: vi.fn(),
  };
}

function createHarness() {
  const xr = new FakeXrManager();
  let frameHandler: ((frame: unknown) => void) | null = null;
  const stopXRFrame = vi.fn();
  const world = {
    renderer: { xr },
    xrReferenceSpace: null as FakeReferenceSpace | null,
    sessionRequestPending: true,
    launchXR: vi.fn(),
    exitXR: vi.fn(),
    onXRFrame: vi.fn((handler: (frame: unknown) => void) => {
      frameHandler = handler;
      return stopXRFrame;
    }),
  };
  const adapter = new PoseSessionAdapter();
  adapter.setSupport({
    secureContext: true,
    webXrAvailable: true,
    arSupported: true,
  });
  const marker = createFakeMarker();
  const runtime = new SessionRuntime(
    world as never,
    adapter,
    marker as never,
  );

  return {
    xr,
    world,
    adapter,
    marker,
    runtime,
    stopXRFrame,
    getFrameHandler: () => frameHandler,
    startSession(session: FakeSession): void {
      xr.session = session;
      xr.referenceSpace = session.referenceSpaces['local-floor'] ?? null;
      xr.emit('sessionstart');
    },
    endSession(session: FakeSession): void {
      session.emitEnd();
      xr.session = null;
      xr.emit('sessionend');
    },
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function frameFor(pose: PoseSample | null): {
  getViewerPose: ReturnType<typeof vi.fn>;
  getPose: ReturnType<typeof vi.fn>;
} {
  return {
    getViewerPose: vi.fn(() => (pose ? asXrPose(pose) : null)),
    getPose: vi.fn(() => null),
  };
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'performance',
    ],
  });
  vi.stubGlobal('window', globalThis);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('SessionRuntime lifecycle', () => {
  it('enters, tracks, exits and supports a fresh re-entry session', async () => {
    const harness = createHarness();
    harness.runtime.start();

    harness.runtime.enter();
    expect(harness.world.launchXR).toHaveBeenCalledOnce();
    expect(harness.marker.armForNewSession).toHaveBeenCalledOnce();
    expect(harness.adapter.getSnapshot().phase).toBe('requesting');

    harness.runtime.enter();
    expect(harness.world.launchXR).toHaveBeenCalledOnce();

    const firstSession = new FakeSession();
    harness.startSession(firstSession);
    await flushMicrotasks();

    expect(harness.adapter.getSnapshot()).toMatchObject({
      phase: 'active',
      sessionId: 'xr-1',
      referenceSpace: 'local-floor',
      tracking: 'pending',
    });
    expect(firstSession.requestReferenceSpace).toHaveBeenCalledWith(
      'local-floor',
    );
    expect(
      firstSession.referenceSpaces['local-floor'].addEventListener,
    ).toHaveBeenCalledWith('reset', expect.any(Function));

    const frame = frameFor(viewerPose);
    harness.getFrameHandler()?.(frame as never);
    expect(harness.adapter.getSnapshot()).toMatchObject({
      tracking: 'valid',
      poseValid: true,
      headPose: viewerPose,
    });
    expect(harness.marker.placeFromHead).toHaveBeenCalledWith(
      viewerPose,
      'local-floor',
    );
    expect(harness.marker.update).toHaveBeenLastCalledWith(
      harness.adapter.getSnapshot(),
    );

    harness.runtime.exit();
    expect(harness.world.exitXR).toHaveBeenCalledOnce();
    harness.endSession(firstSession);
    expect(harness.adapter.getSnapshot()).toMatchObject({
      phase: 'ended',
      endedReason: 'user',
      tracking: 'inactive',
    });

    harness.runtime.enter();
    expect(harness.world.launchXR).toHaveBeenCalledTimes(2);
    expect(harness.marker.armForNewSession).toHaveBeenCalledTimes(2);

    const secondSession = new FakeSession();
    harness.startSession(secondSession);
    await flushMicrotasks();
    harness.getFrameHandler()?.(frameFor(viewerPose) as never);

    expect(harness.adapter.getSnapshot()).toMatchObject({
      phase: 'active',
      sessionId: 'xr-2',
      tracking: 'valid',
      poseValid: true,
    });
  });

  it('falls back from local-floor to degraded local tracking', async () => {
    const harness = createHarness();
    harness.runtime.start();
    harness.runtime.enter();
    const localSpace = new FakeReferenceSpace();
    const session = new FakeSession({ local: localSpace });
    harness.startSession(session);
    await flushMicrotasks();

    expect(session.requestReferenceSpace).toHaveBeenNthCalledWith(
      1,
      'local-floor',
    );
    expect(session.requestReferenceSpace).toHaveBeenNthCalledWith(2, 'local');
    expect(harness.adapter.getSnapshot()).toMatchObject({
      phase: 'active',
      referenceSpace: 'local',
      tracking: 'pending',
    });
    expect(harness.adapter.getSnapshot().warning).toContain('degraded');

    harness.getFrameHandler()?.(frameFor(viewerPose) as never);
    expect(evaluatePoseValidity(harness.adapter.getSnapshot())).toEqual({
      poseUsable: true,
      floorAligned: false,
      canCalibrateRoute: false,
      reason: 'floor-estimated',
    });
    expect(harness.marker.placeFromHead).toHaveBeenCalledWith(
      viewerPose,
      'local',
    );
  });

  it('fails closed and exits when no usable reference space resolves', async () => {
    const harness = createHarness();
    harness.runtime.start();
    harness.runtime.enter();
    const session = new FakeSession({});
    harness.startSession(session);
    await flushMicrotasks();

    expect(harness.adapter.getSnapshot()).toMatchObject({
      phase: 'failed',
      failure: { code: 'reference-space' },
      referenceSpace: 'unavailable',
      tracking: 'lost',
      poseValid: false,
    });
    expect(harness.world.exitXR).toHaveBeenCalledOnce();
    expect(harness.marker.placeFromHead).not.toHaveBeenCalled();
  });

  it('invalidates tracking on reference reset and does not place the marker again', async () => {
    const harness = createHarness();
    harness.runtime.start();
    harness.runtime.enter();
    const localFloor = new FakeReferenceSpace();
    const session = new FakeSession({ 'local-floor': localFloor });
    harness.startSession(session);
    await flushMicrotasks();

    harness.getFrameHandler()?.(frameFor(viewerPose) as never);
    expect(harness.marker.placeFromHead).toHaveBeenCalledOnce();

    localFloor.emitReset();
    expect(harness.adapter.getSnapshot()).toMatchObject({
      tracking: 'reset',
      poseValid: false,
      referenceResetAtMs: expect.any(Number),
    });
    expect(harness.marker.update).toHaveBeenLastCalledWith(
      harness.adapter.getSnapshot(),
    );

    harness.getFrameHandler()?.(frameFor(viewerPose) as never);
    expect(harness.marker.placeFromHead).toHaveBeenCalledOnce();
    expect(harness.adapter.getSnapshot().tracking).toBe('reset');
  });

  it('turns four viewer-pose misses into a tracking-loss state', async () => {
    const harness = createHarness();
    harness.runtime.start();
    harness.runtime.enter();
    const session = new FakeSession();
    harness.startSession(session);
    await flushMicrotasks();
    const missingFrame = frameFor(null);

    for (let index = 0; index < 4; index += 1) {
      harness.getFrameHandler()?.(missingFrame as never);
    }

    expect(harness.adapter.getSnapshot()).toMatchObject({
      tracking: 'lost',
      poseValid: false,
      headPose: null,
      missedPoseFrames: 4,
    });
    expect(harness.marker.placeFromHead).not.toHaveBeenCalled();
  });

  it('maps controller target-ray poses and tolerates a missing grip pose', async () => {
    const harness = createHarness();
    harness.runtime.start();
    harness.runtime.enter();
    const session = new FakeSession();
    const targetRaySpace = {};
    session.inputSources = [
      {
        handedness: 'left',
        targetRayMode: 'tracked-pointer',
        profiles: ['oculus-touch', 'generic'],
        targetRaySpace,
        gripSpace: null,
      },
    ];
    harness.startSession(session);
    await flushMicrotasks();

    const frame = frameFor(viewerPose);
    frame.getPose.mockImplementation((space: unknown) =>
      space === targetRaySpace ? asXrPose(viewerPose) : null,
    );
    harness.getFrameHandler()?.(frame as never);

    expect(harness.adapter.getSnapshot().controllers).toEqual([
      {
        handedness: 'left',
        targetRayMode: 'tracked-pointer',
        profile: 'oculus-touch,generic',
        targetRayPose: viewerPose,
        gripPose: null,
      },
    ]);
  });

  it('reports a synchronous launch failure and allows another attempt', () => {
    const harness = createHarness();
    harness.world.launchXR.mockImplementationOnce(() => {
      throw new Error('XR gesture was lost');
    });
    harness.runtime.start();

    harness.runtime.enter();
    expect(harness.adapter.getSnapshot()).toMatchObject({
      phase: 'failed',
      failure: { code: 'request-failed' },
    });

    harness.runtime.enter();
    expect(harness.world.launchXR).toHaveBeenCalledTimes(2);
    expect(harness.adapter.getSnapshot().phase).toBe('requesting');
  });

  it('maps a stalled permission prompt without a session to permission denied', async () => {
    const query = vi.fn().mockResolvedValue({ state: 'denied' });
    vi.stubGlobal('navigator', { permissions: { query } });
    const harness = createHarness();
    harness.world.sessionRequestPending = false;
    harness.runtime.start();
    harness.runtime.enter();

    await vi.advanceTimersByTimeAsync(250);
    await flushMicrotasks();

    expect(query).toHaveBeenCalledWith({ name: 'xr-spatial-tracking' });
    expect(harness.adapter.getSnapshot()).toMatchObject({
      phase: 'failed',
      failure: { code: 'permission-denied' },
    });
  });

  it('times out a request that never produces a session', async () => {
    const harness = createHarness();
    harness.world.sessionRequestPending = true;
    harness.runtime.start();
    harness.runtime.enter();

    await vi.advanceTimersByTimeAsync(20_000);
    await flushMicrotasks();

    expect(harness.adapter.getSnapshot()).toMatchObject({
      phase: 'failed',
      failure: { code: 'request-timeout' },
    });
  });

  it('dispose detaches XR, frame, session and reference-space listeners', async () => {
    const harness = createHarness();
    harness.runtime.start();
    harness.runtime.enter();
    const referenceSpace = new FakeReferenceSpace();
    const session = new FakeSession({ 'local-floor': referenceSpace });
    harness.startSession(session);
    await flushMicrotasks();

    harness.runtime.dispose();

    expect(harness.stopXRFrame).toHaveBeenCalledOnce();
    expect(harness.xr.removeEventListener).toHaveBeenCalledWith(
      'sessionstart',
      expect.any(Function),
    );
    expect(harness.xr.removeEventListener).toHaveBeenCalledWith(
      'sessionend',
      expect.any(Function),
    );
    expect(session.removeEventListener).toHaveBeenCalledWith(
      'end',
      expect.any(Function),
    );
    expect(referenceSpace.removeEventListener).toHaveBeenCalledWith(
      'reset',
      expect.any(Function),
    );
  });
});
