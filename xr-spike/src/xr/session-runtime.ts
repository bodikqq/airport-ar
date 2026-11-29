import type { World } from '@iwsdk/core';
import type { FloorMarker } from './floor-marker.js';
import { isPoseUsable } from './session-state.js';
import type {
  BlendMode,
  ControllerSample,
  PermissionStateLike,
  PoseSample,
  PoseSessionAdapter,
  ReferenceSpaceKind,
} from './session-state.js';

const REQUEST_POLL_MS = 250;
const REQUEST_TIMEOUT_MS = 20_000;
const SETTLE_GRACE_MS = 150;

type XrManagerLike = {
  getSession(): XRSession | null;
  getReferenceSpace(): XRReferenceSpace | null;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
};

type SessionWithBlend = XRSession & {
  environmentBlendMode?: string;
};

function nowMs(): number {
  return performance.now();
}

function normalizeBlendMode(value: string | undefined): BlendMode {
  return value === 'opaque' || value === 'additive' || value === 'alpha-blend'
    ? value
    : 'unknown';
}

function poseFromFramePose(
  pose: XRPose | null | undefined,
): PoseSample | null {
  if (!pose) {
    return null;
  }
  const { position, orientation } = pose.transform;
  return {
    position: { x: position.x, y: position.y, z: position.z },
    orientation: {
      x: orientation.x,
      y: orientation.y,
      z: orientation.z,
      w: orientation.w,
    },
    emulatedPosition: pose.emulatedPosition,
  };
}

function controllerSamples(
  frame: XRFrame,
  session: XRSession,
  referenceSpace: XRReferenceSpace,
): ControllerSample[] {
  const sources: XRInputSource[] = [];
  for (let index = 0; index < session.inputSources.length; index += 1) {
    const source = session.inputSources[index];
    if (source != null) {
      sources.push(source);
    }
  }

  return sources.map((source) => {
    let targetRayPose: PoseSample | null = null;
    let gripPose: PoseSample | null = null;

    try {
      targetRayPose = poseFromFramePose(
        frame.getPose(source.targetRaySpace, referenceSpace),
      );
    } catch {
      // A disconnected controller can disappear between the inputSources read
      // and this frame's pose query.
    }

    if (source.gripSpace) {
      try {
        gripPose = poseFromFramePose(
          frame.getPose(source.gripSpace, referenceSpace),
        );
      } catch {
        // Keep the source visible with a missing grip pose.
      }
    }

    return {
      handedness: source.handedness,
      targetRayMode: source.targetRayMode,
      profile: source.profiles.join(','),
      targetRayPose,
      gripPose,
    };
  });
}

async function queryXrPermission(): Promise<PermissionStateLike> {
  try {
    const descriptor = {
      name: 'xr-spatial-tracking',
    } as unknown as PermissionDescriptor;
    const status = await navigator.permissions?.query(descriptor);
    return status?.state ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Binds documented IWSDK/WebXR lifecycle APIs to the pure PoseSessionAdapter.
 * Session entry starts synchronously inside the click gesture via World.launchXR.
 */
export class SessionRuntime {
  private readonly xrManager: XrManagerLike;
  private session: XRSession | null = null;
  private referenceSpace: XRReferenceSpace | null = null;
  private stopXRFrame: (() => void) | null = null;
  private requestPoll: number | null = null;
  private requestStartedAtMs = 0;
  private sessionCounter = 0;
  private exitRequested = false;
  private endedForCurrentSession = false;

  constructor(
    private readonly world: World,
    private readonly adapter: PoseSessionAdapter,
    private readonly marker: FloorMarker | null,
    private readonly canRecoverReferenceReset: () => boolean = () => false,
  ) {
    this.xrManager = world.renderer.xr as unknown as XrManagerLike;
  }

  start(): void {
    this.xrManager.addEventListener('sessionstart', this.handleSessionStart);
    this.xrManager.addEventListener('sessionend', this.handleSessionEnd);
    this.stopXRFrame = this.world.onXRFrame(this.handleXRFrame);
  }

  enter(options?: Parameters<World['launchXR']>[0]): void {
    if (this.session != null || this.adapter.getSnapshot().phase === 'requesting') {
      return;
    }
    if (!this.adapter.beginRequest(nowMs())) {
      return;
    }

    this.exitRequested = false;
    this.endedForCurrentSession = false;
    this.marker?.armForNewSession();
    this.requestStartedAtMs = nowMs();

    try {
      // Called directly from the click handler so the browser still sees user
      // activation. IWSDK handles requestSession(), reference-space adoption and
      // transparent-background switching.
      this.world.launchXR(options);
    } catch (error) {
      this.adapter.markRequestFailure(error);
      return;
    }

    this.startRequestMonitor();
  }

  exit(): void {
    this.exitRequested = true;
    if (this.session != null) {
      this.world.exitXR();
    }
  }

  dispose(): void {
    this.stopRequestMonitor();
    this.detachReferenceReset();
    this.stopXRFrame?.();
    this.stopXRFrame = null;
    this.xrManager.removeEventListener('sessionstart', this.handleSessionStart);
    this.xrManager.removeEventListener('sessionend', this.handleSessionEnd);
    if (this.session) {
      this.session.removeEventListener('end', this.handleNativeSessionEnd);
    }
  }

  private readonly handleSessionStart = (): void => {
    const session = this.xrManager.getSession();
    if (session == null || this.session === session) {
      return;
    }
    this.stopRequestMonitor();
    this.session = session;
    this.endedForCurrentSession = false;
    session.addEventListener('end', this.handleNativeSessionEnd);

    const blendMode = normalizeBlendMode(
      (session as SessionWithBlend).environmentBlendMode,
    );
    this.sessionCounter += 1;
    this.adapter.onSessionStart({
      sessionId: `xr-${this.sessionCounter}`,
      blendMode,
      nowMs: nowMs(),
    });

    void this.resolveReferenceSpace(session);
  };

  private readonly handleSessionEnd = (): void => {
    this.finishSession();
  };

  private readonly handleNativeSessionEnd = (): void => {
    this.finishSession();
  };

  private readonly handleReferenceReset = (): void => {
    const canRecover = this.adapter.getSnapshot().referenceSpace === 'local-floor' && this.canRecoverReferenceReset();
    this.adapter.onReferenceReset(nowMs(), canRecover);
    this.marker?.update(this.adapter.getSnapshot());
  };

  private readonly handleXRFrame = (frame: XRFrame): void => {
    const previous = this.adapter.getSnapshot();
    if (previous.phase !== 'active') {
      return;
    }
    const session = this.session ?? this.xrManager.getSession();
    const referenceSpace =
      this.world.xrReferenceSpace ?? this.referenceSpace ?? this.xrManager.getReferenceSpace();
    if (session == null || referenceSpace == null) {
      return;
    }

    let viewerPose: XRViewerPose | null | undefined;
    try {
      viewerPose = frame.getViewerPose(referenceSpace);
    } catch {
      viewerPose = null;
    }

    this.adapter.onTrackedFrame(
      {
        viewerPose: poseFromFramePose(viewerPose),
        controllers: controllerSamples(frame, session, referenceSpace),
      },
      nowMs(),
      previous.referenceResetAtMs !== null && session.visibilityState === 'visible' && this.canRecoverReferenceReset(),
    );

    const snapshot = this.adapter.getSnapshot();
    if (
      isPoseUsable(snapshot) &&
      snapshot.headPose &&
      (snapshot.referenceSpace === 'local-floor' ||
        snapshot.referenceSpace === 'local')
    ) {
      this.marker?.placeFromHead(snapshot.headPose, snapshot.referenceSpace);
    }
    this.marker?.update(snapshot);
  };

  private async resolveReferenceSpace(session: XRSession): Promise<void> {
    const candidates: ReferenceSpaceKind[] = ['local-floor', 'local'];
    for (const candidate of candidates) {
      try {
        const requested = await session.requestReferenceSpace(
          candidate as XRReferenceSpaceType,
        );
        if (this.session !== session) {
          return;
        }
        this.referenceSpace = requested;
        this.adapter.onReferenceSpaceResolved(candidate);
        this.attachReferenceReset(requested);
        return;
      } catch {
        // Continue to the documented local fallback.
      }
    }

    if (this.session === session) {
      this.adapter.markReferenceSpaceUnavailable();
      this.exitRequested = true;
      this.world.exitXR();
    }
  }

  private attachReferenceReset(fallback: XRReferenceSpace): void {
    this.detachReferenceReset();
    const referenceSpace =
      this.world.xrReferenceSpace ??
      this.referenceSpace ??
      fallback ??
      this.xrManager.getReferenceSpace();
    if (referenceSpace == null) {
      return;
    }
    this.referenceSpace = referenceSpace;
    referenceSpace.addEventListener('reset', this.handleReferenceReset);
  }

  private detachReferenceReset(): void {
    this.referenceSpace?.removeEventListener('reset', this.handleReferenceReset);
  }

  private finishSession(): void {
    if (this.session == null || this.endedForCurrentSession) {
      return;
    }
    this.endedForCurrentSession = true;
    this.stopRequestMonitor();
    this.detachReferenceReset();
    this.session.removeEventListener('end', this.handleNativeSessionEnd);
    this.session = null;
    this.referenceSpace = null;
    this.adapter.onSessionEnd(this.exitRequested ? 'user' : 'runtime');
    this.marker?.update(this.adapter.getSnapshot());
    this.exitRequested = false;
  }

  private startRequestMonitor(): void {
    this.stopRequestMonitor();
    this.requestPoll = window.setInterval(() => {
      void this.checkPendingRequest();
    }, REQUEST_POLL_MS);
    void this.checkPendingRequest();
  }

  private stopRequestMonitor(): void {
    if (this.requestPoll != null) {
      window.clearInterval(this.requestPoll);
      this.requestPoll = null;
    }
  }

  private async checkPendingRequest(): Promise<void> {
    const elapsed = nowMs() - this.requestStartedAtMs;
    const session = this.xrManager.getSession();
    if (session != null) {
      this.handleSessionStart();
      return;
    }

    if (elapsed >= REQUEST_TIMEOUT_MS) {
      this.stopRequestMonitor();
      this.adapter.markRequestTimeout();
      return;
    }

    if (elapsed < SETTLE_GRACE_MS || this.world.sessionRequestPending) {
      return;
    }

    this.stopRequestMonitor();
    const permissionState = await queryXrPermission();
    if (this.xrManager.getSession() == null) {
      this.adapter.markRequestFailure(undefined, permissionState);
    }
  }
}
