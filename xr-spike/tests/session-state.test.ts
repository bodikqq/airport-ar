import { describe, expect, it, vi } from 'vitest';
import {
  PoseSessionAdapter,
  classifyXrRequestFailure,
  describeFailure,
  evaluatePoseValidity,
  isPoseUsable,
  type ControllerSample,
  type PoseSample,
  type PoseSessionSnapshot,
} from '../src/xr/session-state.js';

const headPose: PoseSample = {
  position: { x: 1, y: 1.6, z: -2 },
  orientation: { x: 0, y: 0, z: 0, w: 1 },
  emulatedPosition: false,
};

const controller: ControllerSample = {
  handedness: 'right',
  targetRayMode: 'tracked-pointer',
  profile: 'oculus-touch',
  targetRayPose: headPose,
  gripPose: null,
};

function readyAdapter(): PoseSessionAdapter {
  const adapter = new PoseSessionAdapter();
  adapter.setSupport({
    secureContext: true,
    webXrAvailable: true,
    arSupported: true,
  });
  return adapter;
}

function requestingAdapter(): PoseSessionAdapter {
  const adapter = readyAdapter();
  expect(adapter.beginRequest(100)).toBe(true);
  return adapter;
}

function activeAdapter(
  referenceSpace: 'local-floor' | 'local' = 'local-floor',
): PoseSessionAdapter {
  const adapter = requestingAdapter();
  adapter.onSessionStart({
    sessionId: 'xr-test',
    blendMode: 'additive',
    nowMs: 200,
  });
  adapter.onReferenceSpaceResolved(referenceSpace);
  return adapter;
}

function snapshot(
  overrides: Partial<PoseSessionSnapshot> = {},
): PoseSessionSnapshot {
  return {
    phase: 'active',
    secureContext: true,
    webXrAvailable: true,
    arSupported: true,
    failure: null,
    warning: null,
    sessionId: 'xr-test',
    sessionStartedAtMs: 200,
    tracking: 'valid',
    poseValid: true,
    referenceSpace: 'local-floor',
    blendMode: 'additive',
    headPose,
    controllers: [],
    lastPoseAtMs: 300,
    missedPoseFrames: 0,
    referenceResetAtMs: null,
    endedReason: null,
    ...overrides,
  };
}

function trackedFrame(viewerPose: PoseSample | null = headPose) {
  return { viewerPose, controllers: [controller] };
}

describe('evaluatePoseValidity', () => {
  it.each([
    ['ready session', { phase: 'ready' as const }, 'no-session', false, false, false],
    ['reference reset', { referenceResetAtMs: 500 }, 'reference-reset', false, false, false],
    ['unknown reference', { referenceSpace: 'unknown' as const }, 'reference-space-unavailable', false, false, false],
    ['pending tracking', { tracking: 'pending' as const }, 'tracking-pending', false, false, false],
    ['lost tracking', { tracking: 'lost' as const }, 'tracking-lost', false, false, false],
    ['invalid pose', { poseValid: false }, 'pose-invalid', false, false, false],
    ['missing head pose', { headPose: null }, 'pose-invalid', false, false, false],
  ])(
    'rejects %s',
    (_label, overrides, reason, poseUsable, floorAligned, canCalibrateRoute) => {
      expect(evaluatePoseValidity(snapshot(overrides))).toEqual({
        poseUsable,
        floorAligned,
        canCalibrateRoute,
        reason,
      });
    },
  );

  it('allows diagnostics and calibration only in a tracked local-floor frame', () => {
    expect(evaluatePoseValidity(snapshot())).toEqual({
      poseUsable: true,
      floorAligned: true,
      canCalibrateRoute: true,
      reason: 'ok',
    });
    expect(isPoseUsable(snapshot())).toBe(true);
  });

  it('keeps local tracking usable for diagnostics but marks its floor degraded', () => {
    expect(evaluatePoseValidity(snapshot({ referenceSpace: 'local' }))).toEqual({
      poseUsable: true,
      floorAligned: false,
      canCalibrateRoute: false,
      reason: 'floor-estimated',
    });
  });
});

describe('classifyXrRequestFailure', () => {
  it('trusts an explicit denied permission over the error value', () => {
    expect(classifyXrRequestFailure(new Error('anything'), 'denied')).toBe(
      'permission-denied',
    );
  });

  it.each([
    [{ name: 'NotAllowedError' }, 'permission-denied'],
    [{ name: 'SecurityError' }, 'permission-denied'],
    [{ name: 'NotSupportedError' }, 'unsupported'],
    [{ name: 'InvalidStateError' }, 'request-failed'],
    [{ name: 'AbortError' }, 'request-failed'],
    [{ name: 'OtherError' }, 'request-failed'],
    [undefined, 'request-failed'],
  ])('classifies %j as %s', (error, expected) => {
    expect(classifyXrRequestFailure(error, 'prompt')).toBe(expected);
  });

  it('provides operator-facing recovery text with optional technical detail', () => {
    expect(describeFailure('permission-denied', 'camera blocked')).toMatchObject({
      title: 'Доступ до AR відхилено',
      recovery: expect.stringContaining('дозвольте просторовий трекінг'),
    });
    expect(describeFailure('request-timeout').title).toBe(
      'AR-сесія не відповіла',
    );
    expect(describeFailure('world-init').title).toBe('IWSDK-сцену не створено');
  });
});

describe('PoseSessionAdapter lifecycle', () => {
  it('starts in checking state and supplies the current snapshot on subscribe', () => {
    const adapter = new PoseSessionAdapter();
    const listener = vi.fn();

    const unsubscribe = adapter.subscribe(listener);
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: 'checking',
        secureContext: null,
        tracking: 'inactive',
      }),
    );

    adapter.markInsecureContext();
    expect(listener).toHaveBeenLastCalledWith(
      expect.objectContaining({ phase: 'insecure-context' }),
    );
    unsubscribe();
    adapter.markUnsupported('later');
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('blocks entry and reports an insecure context', () => {
    const adapter = new PoseSessionAdapter();
    adapter.setSupport({
      secureContext: false,
      webXrAvailable: true,
      arSupported: false,
    });

    expect(adapter.getSnapshot()).toMatchObject({
      phase: 'insecure-context',
      secureContext: false,
      arSupported: false,
      failure: { code: 'unsupported' },
    });
    expect(adapter.beginRequest(1)).toBe(false);
  });

  it('reports missing WebXR without claiming immersive-ar support', () => {
    const adapter = new PoseSessionAdapter();
    adapter.setSupport({
      secureContext: true,
      webXrAvailable: false,
      arSupported: false,
    });

    expect(adapter.getSnapshot()).toMatchObject({
      phase: 'unsupported',
      webXrAvailable: false,
      arSupported: false,
      failure: { code: 'unsupported' },
    });
  });

  it('becomes ready only for a supported immersive-ar system', () => {
    const adapter = readyAdapter();

    expect(adapter.getSnapshot()).toMatchObject({
      phase: 'ready',
      secureContext: true,
      webXrAvailable: true,
      arSupported: true,
      failure: null,
    });
  });

  it('starts exactly one request and blocks duplicate entry while requesting or active', () => {
    const adapter = requestingAdapter();

    expect(adapter.getSnapshot()).toMatchObject({
      phase: 'requesting',
      sessionStartedAtMs: 100,
      tracking: 'pending',
      poseValid: false,
      referenceSpace: 'unknown',
    });
    expect(adapter.beginRequest(101)).toBe(false);

    adapter.onSessionStart({
      sessionId: 'xr-1',
      blendMode: 'additive',
      nowMs: 200,
    });
    expect(adapter.getSnapshot().phase).toBe('active');
    expect(adapter.beginRequest(201)).toBe(false);
  });

  it('turns a denied request into a retryable failure', () => {
    const adapter = requestingAdapter();
    const denial = new Error('User denied spatial tracking');

    adapter.markRequestFailure(denial, 'denied');
    expect(adapter.getSnapshot()).toMatchObject({
      phase: 'failed',
      failure: { code: 'permission-denied' },
      tracking: 'inactive',
      poseValid: false,
    });
    expect(adapter.getSnapshot().failure?.recovery).toContain('дозвольте');

    expect(adapter.beginRequest(300)).toBe(true);
    expect(adapter.getSnapshot()).toMatchObject({
      phase: 'requesting',
      failure: null,
      tracking: 'pending',
      sessionStartedAtMs: 300,
    });
  });

  it('reports a request timeout as a distinct failure', () => {
    const adapter = requestingAdapter();
    adapter.markRequestTimeout();

    expect(adapter.getSnapshot()).toMatchObject({
      phase: 'failed',
      failure: { code: 'request-timeout' },
      tracking: 'inactive',
      poseValid: false,
    });
  });

  it('surfaces blend and local-space warnings together', () => {
    const adapter = readyAdapter();
    adapter.beginRequest(100);
    adapter.onSessionStart({
      sessionId: 'xr-1',
      blendMode: 'opaque',
      nowMs: 200,
    });

    expect(adapter.getSnapshot().warning).toContain('opaque blend');
    adapter.onReferenceSpaceResolved('local');

    expect(adapter.getSnapshot().warning).toContain('local-floor недоступний');
    expect(adapter.getSnapshot().warning).toContain('opaque blend');
  });

  it('ignores reference-space updates outside an active session', () => {
    const adapter = readyAdapter();
    adapter.onReferenceSpaceResolved('local');

    expect(adapter.getSnapshot().referenceSpace).toBe('unknown');
  });

  it('publishes valid local-floor frames and controller samples', () => {
    const adapter = activeAdapter();
    adapter.onTrackedFrame(trackedFrame(), 321);

    expect(adapter.getSnapshot()).toMatchObject({
      phase: 'active',
      tracking: 'valid',
      poseValid: true,
      headPose,
      controllers: [controller],
      lastPoseAtMs: 321,
      missedPoseFrames: 0,
    });
    expect(isPoseUsable(adapter.getSnapshot())).toBe(true);
  });

  it('degrades local frames without treating Y=0 as calibrated floor', () => {
    const adapter = activeAdapter('local');
    adapter.onTrackedFrame(trackedFrame(), 321);

    expect(adapter.getSnapshot().warning).toContain('degraded');
    expect(evaluatePoseValidity(adapter.getSnapshot())).toEqual({
      poseUsable: true,
      floorAligned: false,
      canCalibrateRoute: false,
      reason: 'floor-estimated',
    });
  });

  it('declares tracking lost only after four consecutive missing viewer poses', () => {
    const adapter = activeAdapter();
    adapter.onTrackedFrame(trackedFrame(), 300);

    for (let count = 1; count <= 3; count += 1) {
      adapter.onTrackedFrame({ viewerPose: null, controllers: [] }, 300 + count);
      expect(adapter.getSnapshot()).toMatchObject({
        tracking: 'valid',
        poseValid: false,
        headPose,
        missedPoseFrames: count,
      });
      expect(evaluatePoseValidity(adapter.getSnapshot()).reason).toBe(
        'pose-invalid',
      );
    }

    adapter.onTrackedFrame({ viewerPose: null, controllers: [] }, 304);
    expect(adapter.getSnapshot()).toMatchObject({
      tracking: 'lost',
      poseValid: false,
      headPose: null,
      missedPoseFrames: 4,
    });
    expect(evaluatePoseValidity(adapter.getSnapshot()).reason).toBe(
      'tracking-lost',
    );

    adapter.onTrackedFrame(trackedFrame(), 305);
    expect(adapter.getSnapshot()).toMatchObject({
      tracking: 'valid',
      poseValid: true,
      headPose,
      missedPoseFrames: 0,
    });
  });

  it('invalidates a session after reference reset and never silently revalidates it', () => {
    const adapter = activeAdapter();
    adapter.onTrackedFrame(trackedFrame(), 300);

    adapter.onReferenceReset(400);
    expect(adapter.getSnapshot()).toMatchObject({
      tracking: 'reset',
      poseValid: false,
      headPose: null,
      referenceResetAtMs: 400,
      missedPoseFrames: 0,
    });
    expect(adapter.getSnapshot().warning).toContain('reference space reset');

    adapter.onTrackedFrame(trackedFrame(), 500);
    expect(adapter.getSnapshot()).toMatchObject({
      tracking: 'reset',
      poseValid: false,
      headPose: null,
      referenceResetAtMs: 400,
    });
    expect(evaluatePoseValidity(adapter.getSnapshot()).reason).toBe(
      'reference-reset',
    );
  });

  it('ignores a reference reset outside an active session', () => {
    const adapter = readyAdapter();
    adapter.onReferenceReset(400);

    expect(adapter.getSnapshot().referenceResetAtMs).toBeNull();
    expect(adapter.getSnapshot().phase).toBe('ready');
  });

  it('clears reset state and tracking through exit and successful re-entry', () => {
    const adapter = activeAdapter();
    adapter.onTrackedFrame(trackedFrame(), 300);
    adapter.onReferenceReset(400);

    adapter.onSessionEnd('user');
    expect(adapter.getSnapshot()).toMatchObject({
      phase: 'ended',
      sessionId: null,
      tracking: 'inactive',
      referenceResetAtMs: null,
      referenceSpace: 'unknown',
      endedReason: 'user',
    });

    expect(adapter.beginRequest(500)).toBe(true);
    adapter.onSessionStart({
      sessionId: 'xr-2',
      blendMode: 'alpha-blend',
      nowMs: 600,
    });
    adapter.onReferenceSpaceResolved('local-floor');
    adapter.onTrackedFrame(trackedFrame(), 700);

    expect(adapter.getSnapshot()).toMatchObject({
      phase: 'active',
      sessionId: 'xr-2',
      tracking: 'valid',
      poseValid: true,
      referenceResetAtMs: null,
      endedReason: null,
      warning: null,
    });
  });

  it('records runtime-ended sessions and keeps them retryable', () => {
    const adapter = activeAdapter();

    adapter.onSessionEnd('runtime');

    expect(adapter.getSnapshot()).toMatchObject({
      phase: 'ended',
      endedReason: 'runtime',
      tracking: 'inactive',
      poseValid: false,
    });
    expect(adapter.beginRequest(500)).toBe(true);
  });

  it('fails closed when neither local-floor nor local is available', () => {
    const adapter = activeAdapter();
    adapter.markReferenceSpaceUnavailable();

    expect(adapter.getSnapshot()).toMatchObject({
      phase: 'failed',
      failure: { code: 'reference-space' },
      referenceSpace: 'unavailable',
      tracking: 'lost',
      poseValid: false,
      headPose: null,
    });
  });

  it('records world initialization failure without pretending an XR session exists', () => {
    const adapter = new PoseSessionAdapter();
    adapter.markWorldInitFailure('WebGL unavailable');

    expect(adapter.getSnapshot()).toMatchObject({
      phase: 'failed',
      failure: { code: 'world-init' },
      tracking: 'inactive',
      poseValid: false,
    });
    expect(adapter.getSnapshot().failure?.recovery).toContain('WebGL');
  });
});
