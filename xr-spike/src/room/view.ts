import type { World } from '@iwsdk/core';
import {
  BufferGeometry, CanvasTexture, DoubleSide, Float32BufferAttribute, Group, LineSegments,
  LineBasicMaterial, Matrix4, Mesh, MeshBasicMaterial, Sprite, SpriteMaterial, SRGBColorSpace, Vector3,
} from 'three';
import { loadLocations, locationName, type SavedLocation } from '../survey/location-library.js';
import { toMap } from '../survey/survey.js';
import { AnchorLocalizer, usableHead } from '../xr/anchor-localizer.js';
import type { PoseSessionSnapshot, SessionPhase } from '../xr/session-state.js';
import { RoomCapture } from './capture.js';
import { scannedFloorContains, type RoomGeometry } from './geometry.js';
import { readScans, storeScan, type SavedScan } from './storage.js';

function element<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

export class RoomView {
  private readonly picker = element<HTMLSelectElement>('location-select');
  private readonly form = element<HTMLFormElement>('room-new-form');
  private readonly name = element<HTMLInputElement>('location-name');
  private readonly newButton = element<HTMLButtonElement>('survey-new');
  private readonly status = element('room-status');
  private readonly confirmScan = element<HTMLButtonElement>('room-confirm-scan');
  private readonly rescanButton = element<HTMLButtonElement>('room-rescan');
  private readonly localizer = new AnchorLocalizer();
  private readonly room = new Group();
  private readonly canvas = document.createElement('canvas');
  private readonly texture = new CanvasTexture(this.canvas);
  private readonly hud = new Sprite(new SpriteMaterial({ map: this.texture, depthTest: false, depthWrite: false }));
  private surfaceGeometry: RoomGeometry | null = null;
  private scans: SavedScan[] = [];
  private legacy: SavedLocation[] = [];
  private draft: { id: string; name: string; origin: string; replacingHandle?: string } | null = null;
  private selected: SavedScan | SavedLocation | null = null;
  private phase: SessionPhase = 'checking';
  private capture: RoomCapture | null = null;
  private currentSession: XRSession | null = null;
  private removeFrame?: () => void;
  private lastHudAt = -Infinity;
  private readonly forward = new Vector3();
  private manuallyScanned = false;
  private floorStatus = '';
  private nextFloorCheckAt = 0;

  constructor() {
    this.canvas.width = 1024;
    this.canvas.height = 384;
    this.texture.colorSpace = SRGBColorSpace;
    this.hud.scale.set(0.95, 0.356, 1);
    this.hud.renderOrder = 20;
    this.hud.visible = false;
    this.room.matrixAutoUpdate = false;
    this.room.visible = false;

    let storageError = false;
    try { this.scans = readScans(localStorage, location.origin); }
    catch { storageError = true; }
    try {
      this.legacy = loadLocations(localStorage, location.origin).locations.filter(entry => entry.room.binding);
    } catch { storageError = true; }
    this.refreshPicker(this.scans.at(-1)?.id ?? this.legacy.at(-1)?.id ?? '');
    this.selectSaved();
    if (storageError) this.status.textContent = 'Деякі збережені локації не вдалося прочитати.';

    this.picker.addEventListener('change', () => this.selectSaved());
    this.rescanButton.addEventListener('click', () => {
      if (this.busy || !this.selected || !('geometry' in this.selected)) return;
      const { id, name, binding } = this.selected;
      this.prepareCapture({ id, name, origin: location.origin, replacingHandle: binding.handle });
    });
    this.confirmScan.addEventListener('click', () => {
      if (!this.draft || this.busy) return;
      this.manuallyScanned = true;
      this.confirmScan.hidden = true;
      this.status.textContent = 'Увійдіть в AR, щоб зберегти геометрію після нового Space Setup.';
    });
    this.form.addEventListener('submit', event => {
      event.preventDefault();
      if (this.busy) return;
      try {
        const name = locationName(this.name.value);
        if ([...this.scans, ...this.legacy].some(room => room.name.toLowerCase() === name.toLowerCase())) {
          throw new Error('Локація з такою назвою вже існує.');
        }
        this.prepareCapture({ id: crypto.randomUUID(), name, origin: location.origin });
        this.name.value = '';
      } catch (error) { this.status.textContent = String(error); }
    });
  }

  private get busy(): boolean { return this.phase === 'active' || this.phase === 'requesting'; }
  get scanning(): boolean { return this.draft !== null; }

  private prepareCapture(draft: NonNullable<RoomView['draft']>): void {
    this.draft = draft;
    this.selected = null;
    this.picker.value = '';
    this.manuallyScanned = false;
    this.confirmScan.hidden = true;
    this.rescanButton.hidden = true;
    this.status.textContent = `«${draft.name}» готова до нового сканування. Увійдіть в AR.`;
  }

  canEnter(): boolean {
    if (this.draft || this.selected) return true;
    this.status.textContent = 'Створіть нову локацію або виберіть збережену.';
    this.name.focus();
    return false;
  }

  update(snapshot: PoseSessionSnapshot): void {
    if (this.phase === snapshot.phase) return;
    this.phase = snapshot.phase;
    this.picker.disabled = this.busy;
    this.name.disabled = this.busy;
    this.newButton.disabled = this.busy;
    this.rescanButton.disabled = this.busy;
    if (this.phase === 'active') return;
    this.room.visible = false;
    this.hud.visible = false;
    if (!this.currentSession) return;
    if (this.capture && this.capture.state !== 'saved') {
      if (this.capture.needsExternalSetup || this.capture.awaitingSetupResult) {
        this.confirmScan.hidden = false;
        this.status.textContent = 'Завершіть новий скан у Space Setup Quest, потім підтвердьте його тут.';
      } else this.status.textContent = 'Сканування перервано. Увійдіть в AR знову, щоб почати новий скан.';
    }
    this.capture?.stop();
    this.capture = null;
    this.currentSession = null;
    this.localizer.end();
  }

  attach(world: World, getSnapshot: () => PoseSessionSnapshot, exit: () => void): void {
    world.createTransformEntity(this.room);
    world.createTransformEntity(this.hud);
    this.removeFrame = world.onXRFrame(frame => {
      const snapshot = getSnapshot();
      if (snapshot.phase !== 'active') return;
      const now = performance.now();
      if (frame.session !== this.currentSession) this.begin(frame.session, now);
      const reference = world.xrReferenceSpace ?? world.renderer.xr.getReferenceSpace();
      const pads = world.input.xr.gamepads;
      const finish = (pads.right?.getButtonDown('a-button') ?? false) || (pads.left?.getButtonDown('x-button') ?? false);
      if (this.capture) {
        this.capture.tick(frame, reference, snapshot, now, finish);
        if (this.capture.state === 'saved') {
          this.capture.stop();
          this.capture = null;
          exit();
          return;
        }
        this.renderGeometry(this.capture.preview);
        this.setPlacement(this.capture.preview && usableHead(snapshot, now) ? new Matrix4() : null);
        this.renderHud(this.capture.message, snapshot, now);
      } else if (this.selected) {
        if (finish) { exit(); return; }
        this.localizer.update(frame, reference, snapshot, now);
        this.setPlacement(this.localizer.mapTransform);
        const position = this.localizer.position(snapshot, now);
        if (position && 'geometry' in this.selected && now >= this.nextFloorCheckAt) {
          this.nextFloorCheckAt = now + 200;
          this.floorStatus = scannedFloorContains(this.selected.geometry, position.x, position.z)
            ? 'На сканованій підлозі. ' : 'Підлогу в цій точці не зафіксовано. ';
        }
        const hint = position
          ? `${this.floorStatus}Позиція: ${position.x.toFixed(1)}, ${position.z.toFixed(1)} м. A або X — вийти.`
          : this.localizer.state === 'manual-required'
            ? 'Якір не знайдено. Переконайтеся, що ви в цій кімнаті, і озирніться навколо.'
            : 'Відновлюю прив’язку до кімнати…';
        this.renderHud(hint, snapshot, now);
      }
    });
  }

  private begin(session: XRSession, now: number): void {
    this.currentSession = session;
    this.localizer.end();
    this.clearRoom();
    this.lastHudAt = -Infinity;
    this.floorStatus = '';
    this.nextFloorCheckAt = 0;
    if (this.draft) {
      this.localizer.binding = null;
      const draft = this.draft;
      this.capture = new RoomCapture(session, now, this.localizer, draft, scan => {
        this.scans = storeScan(localStorage, scan, location.origin, draft.replacingHandle);
        if (draft.replacingHandle && draft.replacingHandle !== scan.binding.handle) {
          try { void session.deletePersistentAnchor?.(draft.replacingHandle).catch(() => {}); }
          catch { /* The new scan is already committed. */ }
        }
        this.selected = scan;
        this.draft = null;
        this.localizer.binding = scan.binding;
        this.refreshPicker(scan.id);
        this.rescanButton.hidden = false;
        this.status.textContent = `«${scan.name}» збережено. Можна відкрити її знову.`;
      }, this.manuallyScanned);
      this.manuallyScanned = false;
      this.confirmScan.hidden = true;
    } else if (this.selected) {
      this.localizer.binding = 'geometry' in this.selected ? this.selected.binding : this.selected.room.binding;
      this.localizer.begin(session);
      if ('geometry' in this.selected) this.renderGeometry(this.selected.geometry);
      else this.renderLegacy(this.selected);
    }
  }

  private refreshPicker(id: string): void {
    this.picker.replaceChildren(new Option('Оберіть збережену локацію', ''));
    for (const room of this.scans) this.picker.add(new Option(room.name, room.id));
    for (const room of this.legacy) this.picker.add(new Option(`${room.name} · попередня карта`, room.id));
    this.picker.value = id;
  }

  private selectSaved(): void {
    if (this.busy) return;
    this.draft = null;
    this.manuallyScanned = false;
    this.confirmScan.hidden = true;
    this.selected = [...this.scans, ...this.legacy].find(room => room.id === this.picker.value) ?? null;
    this.rescanButton.hidden = !this.selected || !('geometry' in this.selected);
    this.status.textContent = this.selected
      ? `Обрано «${this.selected.name}». Увійдіть в AR, перебуваючи в цій кімнаті.`
      : 'Створіть нову локацію або виберіть збережену.';
  }

  private renderGeometry(geometry: RoomGeometry | null): void {
    if (geometry === this.surfaceGeometry) return;
    this.clearRoom();
    this.surfaceGeometry = geometry;
    if (!geometry) return;
    const buffer = new BufferGeometry();
    buffer.setAttribute('position', new Float32BufferAttribute(geometry.vertices, 3));
    buffer.setIndex(geometry.indices);
    this.room.add(new Mesh(buffer, new MeshBasicMaterial({
      color: 0x71ffcb, side: DoubleSide, transparent: true, opacity: 0.28, depthWrite: false,
    })));
  }

  private renderLegacy(entry: SavedLocation): void {
    const draft = entry.room.draft;
    const points = new Map(draft.points.flatMap(point => {
      try { return [[point.id, toMap(point, draft.points)] as const]; }
      catch { return []; }
    }));
    const coords: number[] = [0, 0.02, -0.15, 0, 0.02, 0.15, -0.15, 0.02, 0, 0.15, 0.02, 0];
    for (const link of draft.links) {
      const a = points.get(link.from), b = points.get(link.to);
      if (a && b) coords.push(a.x, 0.02, a.z, b.x, 0.02, b.z);
    }
    const geometry = new BufferGeometry().setAttribute('position', new Float32BufferAttribute(coords, 3));
    this.room.add(new LineSegments(geometry, new LineBasicMaterial({ color: 0x71ffcb })));
  }

  private setPlacement(placement: Matrix4 | null): void {
    this.room.visible = placement !== null;
    if (placement) {
      this.room.matrix.copy(placement);
      this.room.matrixWorldNeedsUpdate = true;
    }
  }

  private renderHud(message: string, snapshot: PoseSessionSnapshot, now: number): void {
    const head = snapshot.headPose;
    if (head) {
      this.forward.set(0, 0, -1).applyQuaternion(head.orientation).setY(0).normalize();
      this.hud.position.copy(head.position).addScaledVector(this.forward, 1.4);
      this.hud.position.y -= 0.34;
      this.hud.visible = true;
    } else this.hud.visible = false;
    if (now - this.lastHudAt < 200) return;
    this.lastHudAt = now;
    this.status.textContent = message;
    const c = this.canvas.getContext('2d');
    if (!c) return;
    c.clearRect(0, 0, 1024, 384);
    c.fillStyle = 'rgba(8, 23, 34, 0.92)';
    c.fillRect(0, 0, 1024, 384);
    c.fillStyle = '#71ffcb';
    c.font = 'bold 44px sans-serif';
    c.fillText(this.draft?.name ?? this.selected?.name ?? '', 32, 72, 960);
    c.fillStyle = '#ffffff';
    c.font = '36px sans-serif';
    let line = '';
    let y = 140;
    for (const word of message.split(' ')) {
      if (line && c.measureText(`${line} ${word}`).width > 960) {
        c.fillText(line, 32, y);
        line = '';
        y += 46;
      }
      line = `${line}${line ? ' ' : ''}${word}`;
    }
    c.fillText(line, 32, y, 960);
    this.texture.needsUpdate = true;
  }

  private clearRoom(): void {
    for (const child of [...this.room.children]) {
      this.room.remove(child);
      if (child instanceof Mesh || child instanceof LineSegments) {
        child.geometry.dispose();
        if (!Array.isArray(child.material)) child.material.dispose();
      }
    }
    this.surfaceGeometry = null;
  }

  dispose(): void {
    this.removeFrame?.();
    this.capture?.stop();
    this.localizer.end();
    this.clearRoom();
    this.hud.material.dispose();
    this.texture.dispose();
  }
}
