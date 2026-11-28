import { World } from '@iwsdk/core';
import projectOptions from 'virtual:iwsdk-project';
import { runMicrophoneSmokeTest } from './microphone.js';
import { AppView } from './ui/app-view.js';
import { createFloorMarker, type FloorMarker } from './xr/floor-marker.js';
import { PoseSessionAdapter } from './xr/session-state.js';
import { SessionRuntime } from './xr/session-runtime.js';
import {
  detectImmersiveAr,
  type ImmersiveArSystem,
} from './xr/support.js';

function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function navigatorXr(): ImmersiveArSystem | null {
  const candidate = (navigator as Navigator & { xr?: ImmersiveArSystem }).xr;
  return candidate ?? null;
}

async function boot(view: AppView, adapter: PoseSessionAdapter): Promise<void> {
  let marker: FloorMarker | null = null;
  let runtime: SessionRuntime | null = null;

  const unsubscribe = adapter.subscribe((snapshot) => {
    view.render(snapshot, marker?.position ?? null);
  });

  view.setMicrophoneEnabled(true);
  view.setHandlers({
    enter: () => runtime?.enter(),
    exit: () => runtime?.exit(),
    microphone: async () => {
      view.setMicrophoneStatus('Запитую дозвіл на мікрофон…', 'pending');
      const result = await runMicrophoneSmokeTest();
      view.setMicrophoneStatus(result.message, result.state);
    },
  });

  const support = await detectImmersiveAr({
    secureContext: window.isSecureContext,
    xr: navigatorXr(),
  });

  const container = document.getElementById('scene-container');
  if (!(container instanceof HTMLElement)) {
    throw new Error('Missing #scene-container');
  }

  let world: World;
  try {
    world = await World.create(container, projectOptions);
  } catch (error) {
    adapter.setSupport(support);
    adapter.markWorldInitFailure(describeError(error));
    view.setRuntimeReady(false);
    view.showBootError(
      'IWSDK world не ініціалізовано. Діагностична панель і non-XR fallback залишаються доступними.',
    );
    return;
  }

  marker = createFloorMarker(world);
  runtime = new SessionRuntime(world, adapter, marker);
  runtime.start();
  view.setRuntimeReady(true);

  if (support.error != null) {
    adapter.markUnsupported(
      `перевірка isSessionSupported() не вдалася: ${support.error}`,
      true,
    );
  } else {
    adapter.setSupport(support);
  }

  window.addEventListener(
    'pagehide',
    () => {
      unsubscribe();
      runtime?.dispose();
      runtime = null;
      view.setRuntimeReady(false);
    },
    { once: true },
  );
}

const view = new AppView();
const adapter = new PoseSessionAdapter();

void boot(view, adapter).catch((error: unknown) => {
  const detail = describeError(error);
  console.error('[AeroLens XR spike] Boot failed:', error);
  adapter.markWorldInitFailure(detail);
  view.setRuntimeReady(false);
  view.showBootError(
    `Не вдалося запустити XR spike: ${detail}. Перевірте console та non-XR fallback.`,
  );
});
