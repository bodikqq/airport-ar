import { World } from '@iwsdk/core';
import { bootStage } from './boot-stage.js';
import projectOptions from 'virtual:iwsdk-project';
import { runMicrophoneSmokeTest } from './microphone.js';
import { AppView } from './ui/app-view.js';
import { RoomView } from './room/view.js';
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

async function boot(view: AppView, adapter: PoseSessionAdapter, report:(stage:string)=>void): Promise<void> {
  const params = new URLSearchParams(location.search);
  const mode = params.has('runtime') ? 'runtime' : params.has('demo') ? 'demo' : 'survey';
  const title = { runtime: 'Діагностика XR', demo: 'AR-демо', survey: 'Локації' }[mode];
  document.documentElement.dataset.mode = mode;
  document.getElementById('main-title')!.textContent = title;
  document.title = `AeroLens · ${title}`;
  const room = mode === 'runtime' ? null : new RoomView(mode);
  let marker: FloorMarker | null = null;
  let runtime: SessionRuntime | null = null;

  const unsubscribe = adapter.subscribe((snapshot) => {
    view.render(snapshot, marker?.position ?? null);
    room?.update(snapshot);
  });

  view.setMicrophoneEnabled(true);
  view.setHandlers({
    enter: () => {
      if (room && !room.canEnter()) return;
      runtime?.enter(room?.scanning ? { features: { planeDetection: true, meshDetection: true } } : undefined);
    },
    exit: () => runtime?.exit(),
    microphone: async () => {
      view.setMicrophoneStatus('Запитую дозвіл на мікрофон…', 'pending');
      const result = await runMicrophoneSmokeTest();
      view.setMicrophoneStatus(result.message, result.state);
    },
  });

  report('Перевірка WebXR');
  const support = await detectImmersiveAr({
    secureContext: window.isSecureContext,
    xr: navigatorXr(),
  });
  if(support.error!==null || !support.secureContext || support.arSupported!==true) {
    adapter.setSupport(support);view.setRuntimeReady(false);
    if(support.error) view.showBootError(support.error);
    return;
  }

  const container = document.getElementById('scene-container');
  if (!(container instanceof HTMLElement)) {
    throw new Error('Missing #scene-container');
  }

  let world: World;
  try {
    report('Створення XR-сцени');
    world = await bootStage('Створення XR-сцени',()=>World.create(container, projectOptions),15000,late=>late.destroy());
  } catch (error) {
    adapter.setSupport(support);
    adapter.markWorldInitFailure(describeError(error));
    view.setRuntimeReady(false);
    view.showBootError(`Не вдалося створити XR-сцену: ${describeError(error)}`);
    unsubscribe();room?.dispose();
    throw error;
  }

  if (!room) marker = createFloorMarker(world);
  runtime = new SessionRuntime(world, adapter, marker, () => room?.canRecoverReferenceReset ?? false);
  runtime.start();
  room?.attach(world, () => adapter.getSnapshot(), () => runtime?.exit());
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
      room?.dispose();
      runtime?.dispose();
      runtime = null;
      view.setRuntimeReady(false);
    },
    { once: true },
  );
}

export async function startApp(report:(stage:string)=>void):Promise<void> {
  const view=new AppView();
  const adapter=new PoseSessionAdapter();
  try {await boot(view,adapter,report);}
  catch(error:unknown) {
    const detail=describeError(error);
    console.error('[AeroLens] Boot failed:',error);
    adapter.markWorldInitFailure(detail);view.setRuntimeReady(false);view.showBootError(detail);
    throw error;
  }
}
