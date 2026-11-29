export type SessionPhase =
  | 'checking'
  | 'ready'
  | 'requesting'
  | 'active'
  | 'ended'
  | 'unsupported'
  | 'insecure-context'
  | 'failed';

export type TrackingState =
  | 'inactive'
  | 'pending'
  | 'valid'
  | 'lost'
  | 'reset';

export type ReferenceSpaceKind =
  | 'unknown'
  | 'local-floor'
  | 'local'
  | 'viewer'
  | 'unavailable';

export type BlendMode = 'opaque' | 'additive' | 'alpha-blend' | 'unknown';

export type XrFailureCode =
  | 'unsupported'
  | 'permission-denied'
  | 'request-failed'
  | 'request-timeout'
  | 'reference-space'
  | 'world-init'
  | 'unknown';

export type PermissionStateLike = 'granted' | 'denied' | 'prompt' | 'unknown';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

export interface PoseSample {
  position: Vec3;
  orientation: Quat;
  emulatedPosition: boolean;
}

export interface ControllerSample {
  handedness: 'none' | 'left' | 'right';
  targetRayMode: XRTargetRayMode;
  profile: string;
  targetRayPose: PoseSample | null;
  gripPose: PoseSample | null;
}

export interface ViewerFrameSample {
  viewerPose: PoseSample | null;
  controllers: ControllerSample[];
}

export interface XrFailure {
  code: XrFailureCode;
  title: string;
  recovery: string;
}

export interface PoseSessionSnapshot {
  phase: SessionPhase;
  secureContext: boolean | null;
  webXrAvailable: boolean | null;
  arSupported: boolean | null;
  failure: XrFailure | null;
  warning: string | null;
  sessionId: string | null;
  sessionStartedAtMs: number | null;
  tracking: TrackingState;
  poseValid: boolean;
  referenceSpace: ReferenceSpaceKind;
  blendMode: BlendMode;
  headPose: PoseSample | null;
  controllers: ControllerSample[];
  lastPoseAtMs: number | null;
  missedPoseFrames: number;
  referenceResetAtMs: number | null;
  endedReason: 'user' | 'runtime' | null;
}

export type PoseValidityReason =
  | 'ok'
  | 'no-session'
  | 'reference-reset'
  | 'reference-space-unavailable'
  | 'tracking-pending'
  | 'tracking-lost'
  | 'pose-invalid'
  | 'floor-estimated';

export interface PoseValidity {
  /** Head/controller poses can be used for runtime diagnostics. */
  poseUsable: boolean;
  /** Y=0 is the real floor, so navigation calibration may trust the frame. */
  floorAligned: boolean;
  /** A route calibration may consume this pose without an estimated floor. */
  canCalibrateRoute: boolean;
  reason: PoseValidityReason;
}

export interface FailureDescription {
  title: string;
  recovery: string;
}

const MISSING_POSE_FRAME_LIMIT = 4;

/**
 * One authoritative validity decision for calibration and navigation code.
 * `local` remains useful for diagnostics, but it is not floor-aligned because
 * its origin is near the viewer rather than at Y=0 on the physical floor.
 */
export function evaluatePoseValidity(
  snapshot: PoseSessionSnapshot,
): PoseValidity {
  if (snapshot.phase !== 'active') {
    return {
      poseUsable: false,
      floorAligned: false,
      canCalibrateRoute: false,
      reason: 'no-session',
    };
  }
  if (snapshot.referenceResetAtMs != null) {
    return {
      poseUsable: false,
      floorAligned: false,
      canCalibrateRoute: false,
      reason: 'reference-reset',
    };
  }
  if (
    snapshot.referenceSpace !== 'local-floor' &&
    snapshot.referenceSpace !== 'local'
  ) {
    return {
      poseUsable: false,
      floorAligned: false,
      canCalibrateRoute: false,
      reason: 'reference-space-unavailable',
    };
  }
  if (snapshot.tracking === 'inactive' || snapshot.tracking === 'pending') {
    return {
      poseUsable: false,
      floorAligned: false,
      canCalibrateRoute: false,
      reason: 'tracking-pending',
    };
  }
  if (snapshot.tracking === 'lost') {
    return {
      poseUsable: false,
      floorAligned: false,
      canCalibrateRoute: false,
      reason: 'tracking-lost',
    };
  }
  if (!snapshot.poseValid || snapshot.headPose == null) {
    return {
      poseUsable: false,
      floorAligned: false,
      canCalibrateRoute: false,
      reason: 'pose-invalid',
    };
  }
  if (snapshot.referenceSpace === 'local') {
    return {
      poseUsable: true,
      floorAligned: false,
      canCalibrateRoute: false,
      reason: 'floor-estimated',
    };
  }
  return {
    poseUsable: true,
    floorAligned: true,
    canCalibrateRoute: true,
    reason: 'ok',
  };
}

export function isPoseUsable(snapshot: PoseSessionSnapshot): boolean {
  return evaluatePoseValidity(snapshot).poseUsable;
}

export function classifyXrRequestFailure(
  error: unknown,
  permissionState: PermissionStateLike = 'unknown',
): XrFailureCode {
  if (permissionState === 'denied') {
    return 'permission-denied';
  }

  const name =
    error != null && typeof error === 'object' && 'name' in error
      ? String((error as { name: unknown }).name)
      : '';

  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'permission-denied';
  }
  if (name === 'NotSupportedError') {
    return 'unsupported';
  }
  if (name === 'InvalidStateError' || name === 'AbortError') {
    return 'request-failed';
  }
  return 'request-failed';
}

export function describeFailure(
  code: XrFailureCode,
  detail?: string,
): FailureDescription {
  const suffix = detail ? ` Технічна деталь: ${detail}` : '';
  switch (code) {
    case 'unsupported':
      return {
        title: 'Immersive AR недоступний',
        recovery:
          'Відкрийте сторінку в актуальному Meta Quest Browser через HTTPS. Перевірте, що runtime підтримує immersive-ar; звичайний desktop Chrome без IWER не є доказом підтримки на пристрої.',
      };
    case 'permission-denied':
      return {
        title: 'Доступ до AR відхилено',
        recovery:
          'Перезавантажте сторінку, натисніть «Увійти в AR» і дозвольте просторовий трекінг/камеру. Якщо дозвіл уже відхилено, змініть його в налаштуваннях сайту Meta Quest Browser.',
      };
    case 'request-failed':
      return {
        title: 'AR-сесію не відкрито',
        recovery:
          'Перевірте дозвіл сайту на просторовий трекінг, закрийте іншу активну XR-сесію та повторіть вхід. Стандартна веб-сторінка залишається доступною.',
      };
    case 'request-timeout':
      return {
        title: 'AR-сесія не відповіла',
        recovery:
          'Завершіть завислі immersive-сесії, перевірте дозволи сайту та повторіть вхід. Якщо помилка повторюється, зберіть console log і версії браузера/прошивки.',
      };
    case 'reference-space':
      return {
        title: 'Немає придатного reference space',
        recovery:
          'Завершіть AR, перевірте налаштування підлоги/меж у Quest та повторіть вхід. Для world-aligned маркера потрібен local-floor; local є лише degraded fallback.',
      };
    case 'world-init':
      return {
        title: 'IWSDK-сцену не створено',
        recovery:
          'Перевірте, що браузер підтримує WebGL, оновіть сторінку та перегляньте console. Діагностична панель і стандартний режим мають залишатися видимими.',
      };
    case 'unknown':
      return {
        title: 'Невідома XR-помилка',
        recovery:
          'Повторіть вхід після перезавантаження та зберіть console log для діагностики.',
      };
  }
  return { title: `XR error${suffix}`, recovery: 'Повторіть вхід.' };
}

function failure(code: XrFailureCode, detail?: string): XrFailure {
  return { code, ...describeFailure(code, detail) };
}

function blendWarning(blendMode: BlendMode): string | null {
  if (blendMode === 'opaque') {
    return 'Runtime повідомляє opaque blend: passthrough не підтверджено.';
  }
  if (blendMode === 'unknown') {
    return 'environmentBlendMode невідомий: passthrough треба перевірити очима на Quest.';
  }
  return null;
}

function joinWarnings(...warnings: Array<string | null>): string | null {
  const present = warnings.filter((value): value is string => value != null);
  return present.length > 0 ? present.join(' ') : null;
}

const INITIAL_SNAPSHOT: PoseSessionSnapshot = {
  phase: 'checking',
  secureContext: null,
  webXrAvailable: null,
  arSupported: null,
  failure: null,
  warning: null,
  sessionId: null,
  sessionStartedAtMs: null,
  tracking: 'inactive',
  poseValid: false,
  referenceSpace: 'unknown',
  blendMode: 'unknown',
  headPose: null,
  controllers: [],
  lastPoseAtMs: null,
  missedPoseFrames: 0,
  referenceResetAtMs: null,
  endedReason: null,
};

/**
 * Framework-independent lifecycle and pose validity state machine.
 *
 * The WebXR/IWSDK binding lives in SessionRuntime; keeping this adapter pure
 * makes denial, reset, tracking loss and re-entry behavior deterministic to test.
 */
export class PoseSessionAdapter {
  private snapshot: PoseSessionSnapshot = { ...INITIAL_SNAPSHOT };
  private readonly listeners = new Set<(snapshot: PoseSessionSnapshot) => void>();

  getSnapshot(): PoseSessionSnapshot {
    return this.snapshot;
  }

  subscribe(listener: (snapshot: PoseSessionSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => this.listeners.delete(listener);
  }

  setSupport(input: {
    secureContext: boolean;
    webXrAvailable: boolean;
    arSupported: boolean | null;
  }): void {
    if (!input.secureContext) {
      this.markInsecureContext();
      return;
    }
    if (!input.webXrAvailable) {
      this.markUnsupported('navigator.xr відсутній', false);
      return;
    }
    if (input.arSupported !== true) {
      this.markUnsupported('immersive-ar не підтримується', true);
      return;
    }
    this.update({
      phase: 'ready',
      secureContext: true,
      webXrAvailable: true,
      arSupported: true,
      failure: null,
      warning: null,
    });
  }

  markInsecureContext(): void {
    this.update({
      phase: 'insecure-context',
      secureContext: false,
      webXrAvailable: null,
      arSupported: false,
      tracking: 'inactive',
      poseValid: false,
      failure: {
        code: 'unsupported',
        title: 'Потрібен HTTPS secure context',
        recovery:
          'Відкрийте Network URL з HTTPS і прийміть попередження локального сертифіката. HTTP/localhost на комп’ютері не доводить роботу на Quest.',
      },
    });
  }

  markUnsupported(detail?: string, webXrAvailable?: boolean): void {
    this.update({
      phase: 'unsupported',
      webXrAvailable: webXrAvailable ?? this.snapshot.webXrAvailable ?? true,
      arSupported: false,
      failure: failure('unsupported', detail),
      tracking: 'inactive',
      poseValid: false,
    });
  }

  markWorldInitFailure(detail: string): void {
    this.update({
      phase: 'failed',
      failure: failure('world-init', detail),
      tracking: 'inactive',
      poseValid: false,
    });
  }

  beginRequest(nowMs: number): boolean {
    if (this.snapshot.phase === 'requesting' || this.snapshot.phase === 'active') {
      return false;
    }
    if (
      this.snapshot.secureContext !== true ||
      this.snapshot.arSupported !== true ||
      this.snapshot.phase === 'unsupported' ||
      this.snapshot.phase === 'insecure-context'
    ) {
      return false;
    }
    this.update({
      phase: 'requesting',
      failure: null,
      warning: null,
      sessionId: null,
      sessionStartedAtMs: nowMs,
      tracking: 'pending',
      poseValid: false,
      referenceSpace: 'unknown',
      blendMode: 'unknown',
      headPose: null,
      controllers: [],
      lastPoseAtMs: null,
      missedPoseFrames: 0,
      referenceResetAtMs: null,
      endedReason: null,
    });
    return true;
  }

  markRequestFailure(
    error: unknown,
    permissionState: PermissionStateLike = 'unknown',
  ): void {
    const code = classifyXrRequestFailure(error, permissionState);
    const detail =
      error instanceof Error ? error.message : error == null ? undefined : String(error);
    this.update({
      phase: 'failed',
      failure: failure(code, detail),
      tracking: 'inactive',
      poseValid: false,
      headPose: null,
      controllers: [],
    });
  }

  markRequestTimeout(): void {
    this.update({
      phase: 'failed',
      failure: failure('request-timeout'),
      tracking: 'inactive',
      poseValid: false,
      headPose: null,
      controllers: [],
    });
  }

  onSessionStart(input: {
    sessionId: string;
    blendMode: BlendMode;
    nowMs: number;
  }): void {
    this.update({
      phase: 'active',
      failure: null,
      warning: blendWarning(input.blendMode),
      sessionId: input.sessionId,
      sessionStartedAtMs: input.nowMs,
      tracking: 'pending',
      poseValid: false,
      referenceSpace: 'unknown',
      blendMode: input.blendMode,
      headPose: null,
      controllers: [],
      lastPoseAtMs: null,
      missedPoseFrames: 0,
      referenceResetAtMs: null,
      endedReason: null,
    });
  }

  onReferenceSpaceResolved(referenceSpace: ReferenceSpaceKind): void {
    if (this.snapshot.phase !== 'active') {
      return;
    }
    const referenceWarning =
      referenceSpace === 'local-floor'
        ? null
        : referenceSpace === 'local'
          ? 'local-floor недоступний: використано local. Floor alignment і Y=0 є degraded.'
          : referenceSpace === 'viewer'
            ? 'Доступний лише viewer space: world-locked marker неможливий.'
            : 'Reference space не визначено.';
    this.update({
      referenceSpace,
      warning: joinWarnings(
        referenceWarning,
        blendWarning(this.snapshot.blendMode),
      ),
    });
  }

  markReferenceSpaceUnavailable(): void {
    this.update({
      phase: 'failed',
      failure: failure('reference-space'),
      warning: null,
      tracking: 'lost',
      poseValid: false,
      referenceSpace: 'unavailable',
      headPose: null,
      controllers: [],
    });
  }

  onTrackedFrame(sample: ViewerFrameSample, nowMs: number, canRecoverReferenceReset = false): void {
    if (this.snapshot.phase !== 'active') {
      return;
    }

    const referenceReset = this.snapshot.referenceResetAtMs !== null;
    const head = sample.viewerPose;
    // An anchored room can be placed again from fresh poses in the new
    // reference frame. A session-local calibration still needs re-entry.
    if (referenceReset && (!canRecoverReferenceReset || this.snapshot.referenceSpace !== 'local-floor' ||
      !head || head.emulatedPosition || ![head.position.x, head.position.y, head.position.z].every(Number.isFinite))) {
      this.update({
        tracking: 'reset',
        poseValid: false,
        controllers: [],
        missedPoseFrames: 0,
      });
      return;
    }

    if (
      this.snapshot.referenceSpace !== 'local-floor' &&
      this.snapshot.referenceSpace !== 'local'
    ) {
      this.update({
        tracking: 'pending',
        poseValid: false,
        controllers: sample.controllers,
        missedPoseFrames: 0,
      });
      return;
    }

    if (sample.viewerPose == null) {
      const missedPoseFrames = this.snapshot.missedPoseFrames + 1;
      const lost = missedPoseFrames >= MISSING_POSE_FRAME_LIMIT;
      this.update({
        tracking: lost ? 'lost' : this.snapshot.tracking,
        poseValid: false,
        headPose: lost ? null : this.snapshot.headPose,
        controllers: sample.controllers,
        missedPoseFrames,
      });
      return;
    }

    this.update({
      tracking: 'valid',
      poseValid: true,
      headPose: sample.viewerPose,
      controllers: sample.controllers,
      lastPoseAtMs: nowMs,
      missedPoseFrames: 0,
      referenceResetAtMs: null,
      warning: referenceReset ? blendWarning(this.snapshot.blendMode) : this.snapshot.warning,
    });
  }

  onReferenceReset(nowMs: number, canRecoverReferenceReset = false): void {
    if (this.snapshot.phase !== 'active') {
      return;
    }
    this.update({
      tracking: 'reset',
      poseValid: false,
      headPose: null,
      controllers: [],
      missedPoseFrames: 0,
      referenceResetAtMs: nowMs,
      warning: joinWarnings(
        canRecoverReferenceReset
          ? 'Відновлюю прив’язку до збереженої кімнати.'
          : 'XR reference space reset. Маркер більше не можна вважати world-aligned; завершіть і повторно увійдіть в AR.',
        blendWarning(this.snapshot.blendMode),
      ),
    });
  }

  onSessionEnd(reason: 'user' | 'runtime'): void {
    const priorFailure =
      this.snapshot.phase === 'failed' ? this.snapshot.failure : null;
    this.update({
      phase: 'ended',
      failure: priorFailure,
      warning: null,
      sessionId: null,
      sessionStartedAtMs: null,
      tracking: 'inactive',
      poseValid: false,
      referenceSpace: 'unknown',
      blendMode: 'unknown',
      headPose: null,
      controllers: [],
      lastPoseAtMs: null,
      missedPoseFrames: 0,
      referenceResetAtMs: null,
      endedReason: reason,
    });
  }

  private update(patch: Partial<PoseSessionSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) {
      listener(this.snapshot);
    }
  }
}
