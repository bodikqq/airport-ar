import { Matrix4, Quaternion, Vector3 } from 'three';
import { evaluatePoseValidity, type PoseSessionSnapshot, type Vec3, type Quat } from './session-state.js';

export interface RigidPose { position: Vec3; orientation: Quat }
export interface AnchorBinding {
  version: 1;
  origin: string;
  floorId: string;
  handle: string;
  /** T_anchor_map: transforms a map-space point into the named anchor space. */
  anchorFromMap: RigidPose;
}
export type LocalizationState = 'searching' | 'restored' | 'manual-required';
export const LOCALIZATION_LABELS: Record<LocalizationState, string> = {
  searching: 'Шукаю прив’язку', restored: 'Прив’язку відновлено', 'manual-required': 'Потрібна ручна прив’язка',
};
const REQUEST_TIMEOUT_MS = 12_000;

export function rigidMatrix(pose: RigidPose): Matrix4 {
  const { position: p, orientation: q } = pose;
  if (![p.x,p.y,p.z,q.x,q.y,q.z,q.w].every(Number.isFinite) || Math.abs(Math.hypot(q.x,q.y,q.z,q.w)-1)>0.001) {
    throw new Error('Invalid rigid pose');
  }
  return new Matrix4().compose(new Vector3(p.x,p.y,p.z), new Quaternion(q.x,q.y,q.z,q.w), new Vector3(1,1,1));
}
export function rigidPose(matrix: Matrix4): RigidPose {
  const position=new Vector3(), orientation=new Quaternion();
  matrix.decompose(position,orientation,new Vector3());
  const pose={position:{x:position.x,y:position.y,z:position.z},orientation:{x:orientation.x,y:orientation.y,z:orientation.z,w:orientation.w}};
  rigidMatrix(pose);
  return pose;
}
export function floorFrame(a: {x:number;z:number}, b?: {x:number;z:number}, y=0): Matrix4 {
  const angle=b ? -Math.atan2(b.z-a.z,b.x-a.x) : 0;
  return new Matrix4().makeRotationY(angle).setPosition(a.x,y,a.z);
}
export function usableHead(snapshot: PoseSessionSnapshot, now: number): boolean {
  const head=snapshot.headPose;
  return evaluatePoseValidity(snapshot).canCalibrateRoute && head!=null && !head.emulatedPosition &&
    [head.position.x,head.position.y,head.position.z].every(Number.isFinite) && snapshot.lastPoseAtMs!=null &&
    now>=snapshot.lastPoseAtMs && now-snapshot.lastPoseAtMs<=250;
}

/**
 * Owns only native WebXR anchors. No SceneUnderstandingSystem component/private
 * methods: an unsuccessful restore must never fall through to createAnchor().
 */
export class AnchorLocalizer {
  state: LocalizationState = 'manual-required';
  message = 'Увійдіть в AR. Для нової зйомки запишіть A.';
  binding: AnchorBinding | null;
  manualStep: 'a' | 'b' | null = null;
  mode: 'anchor' | 'manual' | null = null;
  private session: XRSession | null = null;
  private anchor: XRAnchor | null = null;
  private generation = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pending = false;
  private pendingHandle: string | null = null;
  private pendingNewAnchor: XRAnchor | null = null;
  private createCommit: ((handle: string, worldFromAnchor: Matrix4)=>void) | null = null;
  private poseDeadline = 0;
  private worldAnchor: Matrix4 | null = null;
  private worldMap: Matrix4 | null = null;
  private manualMap: Matrix4 | null = null;
  private manualA: {x:number;z:number} | null = null;
  private lastFrameAt = -Infinity;
  private released = new WeakSet<XRAnchor>();

  constructor(binding: AnchorBinding | null = null) { this.binding=binding; }

  begin(session: XRSession, simulateRestoreFailure = false): void {
    if (this.session===session) return;
    this.end(); this.session=session;
    if (!this.binding) { this.fail('Немає збереженого handle. Нова зйомка: запишіть A; збережена карта: ручна A/B.'); return; }
    this.state='searching'; this.message='Відновлюю саме збережений handle. Огляньте кімнату.';
    if (simulateRestoreFailure || typeof session.restorePersistentAnchor!=='function') {
      this.fail(simulateRestoreFailure?'Тестова відмова restore. Старий handle збережено.':'restorePersistentAnchor недоступний.'); return;
    }
    const token=this.startRequest();
    try {
      void session.restorePersistentAnchor(this.binding.handle).then(anchor=>{
        if (!this.current(session,token)) { this.release(anchor); return; }
        if (!anchor) throw new Error('Runtime не повернув якір.');
        this.clearTimer(); this.pending=false;
        this.anchor=anchor; this.poseDeadline=performance.now()+REQUEST_TIMEOUT_MS;
      }).catch(error=>{
        if (this.current(session,token)) this.fail(`Не вдалося відновити якір: ${errorText(error)}`);
      });
    } catch(error) { if (this.current(session,token)) this.fail(errorText(error)); }
  }

  /** Call synchronously during the frame that captured the geometry. */
  createAt(frame: XRFrame, reference: XRReferenceSpace, worldFromAnchor: Matrix4,
    commit: (handle:string, worldFromAnchor:Matrix4)=>void): void {
    if (this.binding) throw new Error('Збережений handle вже існує. Створення заміни під час restore заборонене.');
    if (this.pending || this.anchor) throw new Error('Запит якоря вже виконується.');
    if (typeof frame.createAnchor!=='function' || typeof frame.session.restorePersistentAnchor!=='function') {
      this.fail('Persistent anchors недоступні. Можна явно продовжити без persistence.'); return;
    }
    const session=frame.session;
    if (this.session!==session) this.begin(session);
    this.state='searching'; this.message='Зберігаю просторовий якір.';
    const token=this.startRequest();
    const pose=rigidPose(worldFromAnchor);
    let created: XRAnchor | null = null;
    let handle: string | null = null;
    try {
      // Do not move createAnchor into an async continuation: frame must be active.
      const request=frame.createAnchor(new XRRigidTransform(pose.position,pose.orientation),reference);
      void request.then(async anchor=>{
        created=anchor;
        if (!this.current(session,token)) { this.release(anchor); return; }
        // Keep the uncommitted local anchor reachable while the runtime is
        // requesting a handle, so timeout/session end can dispose it even when
        // requestPersistentHandle never settles.
        this.pendingNewAnchor=anchor;
        if (typeof anchor.requestPersistentHandle!=='function') throw new Error('requestPersistentHandle недоступний.');
        handle=await anchor.requestPersistentHandle();
        if (!this.current(session,token)) { this.discardNew(session,anchor,handle); return; }
        if (!handle) throw new Error('Runtime повернув порожній handle.');
        this.clearTimer(); this.pending=false;
        this.anchor=anchor; this.pendingHandle=handle; this.createCommit=commit;
        this.poseDeadline=performance.now()+REQUEST_TIMEOUT_MS;
      }).catch(error=>{
        if (created) this.discardNew(session,created,handle);
        if (this.current(session,token)) this.fail(`Якір не збережено: ${errorText(error)}`);
      });
    } catch(error) { this.fail(errorText(error)); }
  }

  update(frame: XRFrame, reference: XRReferenceSpace | null, snapshot: PoseSessionSnapshot, now: number): void {
    // A missing pose invalidates placement and navigation in this very frame.
    this.worldMap=null; this.worldAnchor=null; this.lastFrameAt=now;
    if (frame.session!==this.session || !reference || !usableHead(snapshot,now) || frame.session.visibilityState==='hidden') {
      if (this.expireUncommitted(now)) return;
      if (this.mode || this.anchor) {
        this.state='manual-required';
        this.message=snapshot.referenceResetAtMs!==null
          ? 'Reference reset: завершіть AR та увійдіть знову для повторного пошуку якоря.'
          : 'Немає валідного tracking/reference. Позицію для навігації заблоковано.';
      }
      return;
    }
    if (this.manualMap) {
      this.worldMap=this.manualMap.clone(); this.state='restored'; this.mode='manual'; return;
    }
    if (!this.anchor) return;
    let pose: XRPose | null = null;
    try {
      if (frame.trackedAnchors && !frame.trackedAnchors.has(this.anchor)) throw new Error('Якір не відстежується.');
      pose=frame.getPose(this.anchor.anchorSpace,reference) ?? null;
      if (pose?.emulatedPosition) pose=null;
      if (pose) {
        const transform: RigidPose = {
          position:{x:pose.transform.position.x,y:pose.transform.position.y,z:pose.transform.position.z},
          orientation:{x:pose.transform.orientation.x,y:pose.transform.orientation.y,z:pose.transform.orientation.z,w:pose.transform.orientation.w},
        };
        this.worldAnchor=rigidMatrix(transform);
      }
    } catch { this.worldAnchor=null; }
    if (!this.worldAnchor) {
      if (this.expireUncommitted(now)) return;
      this.state=now<this.poseDeadline?'searching':'manual-required';
      this.message='Немає актуальної pose якоря. Позицію для навігації заблоковано. Правий grip — ручна A/B.';
      return;
    }
    if (this.pendingHandle && this.createCommit) {
      try {
        // Storage and anchor-relative geometry commit as one application record.
        this.createCommit(this.pendingHandle,this.worldAnchor.clone());
        this.pendingHandle=null; this.createCommit=null; this.pendingNewAnchor=null;
      } catch(error) { this.fail(`Не вдалося зберегти прив’язку: ${errorText(error)}`); return; }
    }
    if (!this.binding) return;
    this.worldMap=this.worldAnchor.clone().multiply(rigidMatrix(this.binding.anchorFromMap));
    this.state='restored'; this.mode='anchor';
    this.message='Збережений якір відстежується. Карта прив’язана через його handle.';
  }

  beginManual(): void {
    this.cancelRequest(); this.release(this.anchor); this.anchor=null;
    this.worldAnchor=null; this.worldMap=null; this.manualMap=null; this.mode=null;
    this.manualStep='a'; this.manualA=null; this.state='manual-required';
    this.message='Ручна прив’язка: станьте над збереженою A та натисніть правий trigger.';
  }
  continueWithoutPersistence():void { this.fail('Явно обрано режим без persistent anchor.'); }
  captureManual(snapshot: PoseSessionSnapshot, baseline: number, now: number): void {
    if (!this.manualStep) throw new Error('Спочатку оберіть ручну прив’язку.');
    if (!usableHead(snapshot,now)) throw new Error('Для A/B потрібен свіжий local-floor tracking.');
    const p=snapshot.headPose!.position;
    if (this.manualStep==='a') {
      this.manualA={x:p.x,z:p.z}; this.manualStep='b';
      this.message='A записано. Станьте над збереженою B та натисніть правий trigger.'; return;
    }
    const a=this.manualA!;
    if (!Number.isFinite(baseline) || baseline<1 || Math.abs(Math.hypot(p.x-a.x,p.z-a.z)-baseline)>0.25) {
      throw new Error('A–B не збігається зі збереженою довжиною (допуск 0,25 м). Повторіть B.');
    }
    this.manualMap=floorFrame(a,p); this.worldMap=this.manualMap.clone();
    this.lastFrameAt=now; this.manualStep=null; this.state='restored'; this.mode='manual';
    this.message='Ручну A/B прив’язку відновлено лише для цього сеансу. Старий handle не змінено.';
  }
  get mapTransform(): Matrix4 | null { return this.worldMap?.clone() ?? null; }
  get requestInProgress(): boolean { return this.pending || this.createCommit !== null; }
  get anchorTransform(): Matrix4 | null { return this.worldAnchor?.clone() ?? null; }
  position(snapshot: PoseSessionSnapshot, now: number): {x:number;z:number} | null {
    if (this.state!=='restored' || !this.worldMap || now-this.lastFrameAt>250 || !usableHead(snapshot,now)) return null;
    const p=new Vector3().copy(snapshot.headPose!.position).applyMatrix4(this.worldMap.clone().invert());
    return {x:p.x,z:p.z};
  }
  end(): void {
    this.cancelRequest(); this.release(this.anchor); this.anchor=null;
    this.worldMap=null; this.worldAnchor=null; this.manualMap=null; this.manualA=null;
    this.manualStep=null; this.mode=null; this.session=null; this.state='manual-required';
    this.message='Увійдіть в AR для пошуку збереженої прив’язки.';
  }
  private startRequest(): number {
    this.cancelRequest(); this.pending=true;
    const token=this.generation;
    this.timer=setTimeout(()=>{if (token===this.generation) this.fail('Час очікування якоря вичерпано. Старий handle не змінено.');},REQUEST_TIMEOUT_MS);
    return token;
  }
  private current(session:XRSession,token:number): boolean { return this.session===session && this.generation===token; }
  private clearTimer(): void { if(this.timer) clearTimeout(this.timer); this.timer=null; }
  private cancelRequest(): void {
    this.generation++; this.pending=false; this.clearTimer();
    if (this.pendingHandle && this.anchor && this.session) this.discardNew(this.session,this.anchor,this.pendingHandle);
    this.pendingHandle=null; this.createCommit=null;
    const pendingNew=this.pendingNewAnchor; this.pendingNewAnchor=null; this.release(pendingNew);
  }
  private fail(message:string): void {
    this.cancelRequest(); this.release(this.anchor); this.anchor=null;
    this.state='manual-required'; this.message=message;
    this.worldAnchor=null; this.worldMap=null; this.mode=null;
  }
  private release(anchor:XRAnchor|null): void {
    if(!anchor || this.released.has(anchor)) return;
    this.released.add(anchor);
    try { anchor.delete(); } catch { /* Session may already be closed. */ }
  }
  private discardNew(session:XRSession,anchor:XRAnchor,handle:string|null): void {
    // Only clean up our uncommitted NEW handle. Never delete a saved restore handle.
    if (this.pendingNewAnchor===anchor) this.pendingNewAnchor=null;
    if(handle) { try { void session.deletePersistentAnchor?.(handle).catch(()=>{}); } catch { /* optional */ } }
    this.release(anchor);
  }
  private expireUncommitted(now:number): boolean {
    if (!this.pendingHandle || now<this.poseDeadline) return false;
    this.fail('Якір створено, але його pose не знайдено.');
    return true;
  }
}
function errorText(error:unknown): string { return error instanceof Error?error.message:String(error); }
