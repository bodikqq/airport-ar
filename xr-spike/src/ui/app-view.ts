import {
  evaluatePoseValidity,
  type PoseSessionSnapshot,
  type SessionPhase,
  type Vec3,
} from '../xr/session-state.js';
import { formatVec3 } from '../xr/pose-math.js';

type ButtonHandler = () => void;

const PHASE_LABEL: Record<SessionPhase, string> = {
  checking: 'Ініціалізація',
  ready: 'Готово',
  requesting: 'Запит AR',
  active: 'AR активна',
  ended: 'AR завершено',
  unsupported: 'Не підтримується',
  'insecure-context': 'Потрібен HTTPS',
  failed: 'Помилка',
};

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (element == null) {
    throw new Error(`Missing required element #${id}`);
  }
  return element as T;
}

function yesNoUnknown(value: boolean | null): string {
  if (value == null) return '…';
  return value ? 'так' : 'ні';
}

export class AppView {
  private readonly phaseBadge = byId<HTMLSpanElement>('phase-badge');
  private readonly statusTitle = byId<HTMLElement>('status-title');
  private readonly statusMessage = byId<HTMLElement>('status-message');
  private readonly statusAction = byId<HTMLElement>('status-action');
  private readonly enterButton = byId<HTMLButtonElement>('enter-xr');
  private readonly exitButton = byId<HTMLButtonElement>('exit-xr');
  private readonly microphoneButton = byId<HTMLButtonElement>('test-microphone');
  private readonly microphoneStatus = byId<HTMLElement>('microphone-status');
  private readonly metricSecure = byId<HTMLElement>('metric-secure');
  private readonly metricSupport = byId<HTMLElement>('metric-support');
  private readonly metricReference = byId<HTMLElement>('metric-reference');
  private readonly metricTracking = byId<HTMLElement>('metric-tracking');
  private readonly metricBlend = byId<HTMLElement>('metric-blend');
  private readonly metricControllers = byId<HTMLElement>('metric-controllers');
  private readonly poseValidity = byId<HTMLElement>('pose-validity');
  private readonly poseReadout = byId<HTMLElement>('pose-readout');
  private readonly markerReadout = byId<HTMLElement>('marker-readout');
  private readonly bootError = byId<HTMLElement>('boot-error');

  private renderedOnce = false;
  private runtimeReady = false;
  private microphoneEnabled = false;
  private microphonePending = false;
  private microphoneSecureContext: boolean | null = null;
  private enterHandler: ButtonHandler = () => {};
  private exitHandler: ButtonHandler = () => {};
  private microphoneHandler: ButtonHandler = () => {};

  constructor() {
    this.enterButton.addEventListener('click', () => this.enterHandler());
    this.exitButton.addEventListener('click', () => this.exitHandler());
    this.microphoneButton.addEventListener('click', () => this.microphoneHandler());
  }

  setHandlers(handlers: {
    enter?: ButtonHandler;
    exit?: ButtonHandler;
    microphone?: ButtonHandler;
  }): void {
    this.enterHandler = handlers.enter ?? this.enterHandler;
    this.exitHandler = handlers.exit ?? this.exitHandler;
    this.microphoneHandler = handlers.microphone ?? this.microphoneHandler;
  }

  showBootError(message: string): void {
    this.bootError.hidden = false;
    this.bootError.textContent = message;
    byId<HTMLButtonElement>('boot-retry').hidden=false;
  }

  setMicrophoneStatus(
    message: string,
    state: 'idle' | 'pending' | 'ok' | 'error' = 'idle',
  ): void {
    this.microphoneStatus.textContent = message;
    this.microphoneStatus.dataset.state = state;
    this.microphonePending = state === 'pending';
    this.syncMicrophoneButton();
  }

  setMicrophoneEnabled(enabled: boolean): void {
    this.microphoneEnabled = enabled;
    this.syncMicrophoneButton();
  }

  setRuntimeReady(ready: boolean): void {
    this.runtimeReady = ready;
  }

  render(snapshot: PoseSessionSnapshot, marker: Vec3 | null): void {
    const phase = snapshot.phase;
    document.documentElement.dataset.xrPhase = phase;
    this.phaseBadge.textContent = PHASE_LABEL[phase];
    this.phaseBadge.className = `badge badge--${phase}`;

    const failure = snapshot.failure;
    const validity = evaluatePoseValidity(snapshot);

    if (failure != null) {
      this.statusTitle.textContent = failure.title;
      this.statusMessage.textContent = failure.recovery;
      this.statusAction.textContent = snapshot.warning ?? '';
    } else {
      const copy = this.statusCopy(snapshot);
      this.statusTitle.textContent = copy.title;
      this.statusMessage.textContent = copy.message;
      this.statusAction.textContent = snapshot.warning ?? copy.action;
    }

    const canEnter =
      snapshot.secureContext === true &&
      snapshot.arSupported === true &&
      this.runtimeReady &&
      (phase === 'ready' || phase === 'ended' || phase === 'failed');
    this.enterButton.disabled = !canEnter;
    this.enterButton.textContent =
      phase === 'requesting'
        ? 'Очікую дозвіл…'
        : phase === 'active'
          ? 'AR активна'
          : phase === 'ended' || phase === 'failed'
            ? 'Увійти знову'
            : 'Увійти в AR';
    this.exitButton.disabled = phase !== 'active';

    this.metricSecure.textContent = yesNoUnknown(snapshot.secureContext);
    this.metricSupport.textContent = yesNoUnknown(snapshot.arSupported);
    this.metricReference.textContent = snapshot.referenceSpace;
    this.metricTracking.textContent =
      snapshot.referenceResetAtMs != null ? 'reset' : snapshot.tracking;
    this.metricBlend.textContent = snapshot.blendMode;
    this.metricControllers.textContent = String(snapshot.controllers.length);

    document.documentElement.dataset.poseValidity = validity.reason;
    this.poseValidity.textContent = validity.floorAligned
      ? 'floor + pose valid'
      : validity.poseUsable
        ? 'pose valid · floor degraded'
        : validity.reason;
    this.poseValidity.className = `mini-badge ${
      validity.floorAligned
        ? 'mini-badge--ok'
        : validity.poseUsable
          ? 'mini-badge--warn'
          : 'mini-badge--bad'
    }`;

    const head = snapshot.headPose;
    this.poseReadout.textContent = head
      ? `head: ${formatVec3(head.position, 3)}\nquat: ${head.orientation.x.toFixed(2)}, ${head.orientation.y.toFixed(2)}, ${head.orientation.z.toFixed(2)}, ${head.orientation.w.toFixed(2)}${head.emulatedPosition ? '\nemulated: true' : ''}`
      : 'head: —';

    this.markerReadout.textContent = marker
      ? `marker: ${formatVec3(marker, 3)} · ${
          snapshot.referenceSpace === 'local-floor'
            ? 'floor-aligned'
            : snapshot.referenceSpace === 'local'
              ? 'degraded: estimated floor'
              : 'unverified'
        }`
      : 'marker: не створено';

    this.microphoneSecureContext = snapshot.secureContext;
    this.syncMicrophoneButton();
    if (!this.renderedOnce && snapshot.secureContext === false) {
      this.microphoneStatus.textContent =
        'Мікрофон недоступний без HTTPS secure context.';
    }
    this.renderedOnce = true;
  }

  private syncMicrophoneButton(): void {
    this.microphoneButton.disabled =
      !this.microphoneEnabled ||
      this.microphonePending ||
      this.microphoneSecureContext === false;
  }

  private statusCopy(snapshot: PoseSessionSnapshot): {
    title: string;
    message: string;
    action: string;
  } {
    switch (snapshot.phase) {
      case 'checking':
        return {
          title: 'Готую IWSDK-сцену',
          message: 'Створюю Three.js/IWSDK world і перевіряю доступність immersive AR.',
          action: 'Зачекайте завершення ініціалізації.',
        };
      case 'ready':
        return {
          title: 'Runtime готовий до перевірки',
          message:
            'Натисніть кнопку в межах user gesture. Застосунок запросить immersive-ar; до натискання мікрофон не активується.',
          action:
            'Надягніть Quest 3, переконайтеся, що навколо безпечний простір, і увійдіть в AR.',
        };
      case 'requesting':
        return {
          title: 'Очікую дозвіл Meta Quest Browser',
          message:
            'Якщо браузер показує запит просторового трекінгу/камери, дозвольте його. Сесія не запускається автоматично.',
          action: 'Не закривайте сторінку під час запиту.',
        };
      case 'active':
        return {
          title: evaluatePoseValidity(snapshot).floorAligned
            ? 'Pose і floor reference валідні'
            : evaluatePoseValidity(snapshot).poseUsable
              ? 'Pose валідна, floor degraded'
              : 'AR-сесія відкрита',
          message: evaluatePoseValidity(snapshot).poseUsable
            ? `Head tracking оновлюється. Reference: ${snapshot.referenceSpace}. Перевірте passthrough, маркер на підлозі та контролери.`
            : 'Сесія є, але pose/reference ще не готові для калібрування. Зачекайте трекінг або перевірте освітлення/межі.',
          action:
            snapshot.blendMode === 'additive' || snapshot.blendMode === 'alpha-blend'
              ? 'Очікуваний passthrough blend підтверджено runtime-метаданими; фізичну видимість треба перевірити очима.'
              : 'Blend mode не підтверджує passthrough. Перевірте реальний світ очима; якщо він не видно, завершіть сесію.',
        };
      case 'ended':
        return {
          title: 'AR-сесію завершено',
          message:
            snapshot.endedReason === 'user'
              ? 'Сесію завершено через Exit/системне керування. Можна повторно увійти без перезавантаження.'
              : 'Сесію завершив runtime або браузер. Перевірте дозволи та спробуйте повторний вхід.',
          action: 'Натисніть «Увійти знову» для перевірки lifecycle.',
        };
      case 'unsupported':
      case 'insecure-context':
      case 'failed':
        return {
          title: 'Потрібне відновлення',
          message: snapshot.failure?.recovery ?? 'Перевірте діагностику нижче.',
          action: 'Використовуйте стандартну сторінку як non-XR fallback.',
        };
    }
  }
}
