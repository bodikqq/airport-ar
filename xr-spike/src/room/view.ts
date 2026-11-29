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
import { DestinationPointer } from './destination-pointer.js';
import { scannedFloorContains, type RoomGeometry } from './geometry.js';
import { createPlaceMarker } from './place-marker.js';
import { planRoomRoute, type RoutePlan, type RouteResult } from './route.js';
import { createRouteOverlay } from './route-overlay.js';
import { readScans, storePlace, storeScan, type RoomPlace, type SavedScan } from './storage.js';

function element<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

type ChosenRoute = { place: RoomPlace; plan: RoutePlan };
const PICK_DESTINATION_HINT = 'Наведіть контролер на мітку й натисніть курок.';

function routePlanError(plan: RoutePlan): string | null {
  if (plan.status === 'no-floor') return 'Із цього скану не вдалося побудувати прохідну підлогу.';
  if (plan.status === 'no-destination') return 'Біля мітки немає доступної відсканованої підлоги.';
  return null;
}

export class RoomView {
  private readonly picker = element<HTMLSelectElement>('location-select');
  private readonly form = element<HTMLFormElement>('room-new-form');
  private readonly name = element<HTMLInputElement>('location-name');
  private readonly newButton = element<HTMLButtonElement>('survey-new');
  private readonly placeForm = element<HTMLFormElement>('room-place-form');
  private readonly placeName = element<HTMLInputElement>('place-name');
  private readonly addPlaceButton = element<HTMLButtonElement>('room-add-place');
  private readonly routeControls = element('room-route-controls');
  private readonly destinationPicker = element<HTMLSelectElement>('room-route-destination');
  private readonly status = element('room-status');
  private readonly confirmScan = element<HTMLButtonElement>('room-confirm-scan');
  private readonly rescanButton = element<HTMLButtonElement>('room-rescan');
  private readonly localizer = new AnchorLocalizer();
  private readonly room = new Group();
  private readonly placeMarkers = new Map<string, Sprite>();
  private readonly destinationPointer = new DestinationPointer();
  private readonly canvas = document.createElement('canvas');
  private readonly texture = new CanvasTexture(this.canvas);
  private readonly hud = new Sprite(new SpriteMaterial({ map: this.texture, depthTest: false, depthWrite: false }));
  private surfaceGeometry: RoomGeometry | null = null;
  private scans: SavedScan[] = [];
  private legacy: SavedLocation[] = [];
  private draft: { id: string; name: string; origin: string; replacement?: { handle: string; placeCount: number } } | null = null;
  private selected: SavedScan | SavedLocation | null = null;
  private pendingPlaceName: string | null = null;
  private placeMessage = '';
  private phase: SessionPhase = 'checking';
  private capture: RoomCapture | null = null;
  private currentSession: XRSession | null = null;
  private removeFrame?: () => void;
  private lastHudAt = -Infinity;
  private readonly forward = new Vector3();
  private manuallyScanned = false;
  private floorStatus = '';
  private nextFloorCheckAt = 0;
  private chosenRoute: ChosenRoute | null = null;
  private routeOverlay: ReturnType<typeof createRouteOverlay> | null = null;
  private routeResult: RouteResult | null = null;
  private routeStart: { cell: number; x: number; z: number } | null = null;

  constructor(private readonly mode: 'survey' | 'demo' = 'survey') {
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
    if (this.mode === 'survey') {
      try {
        this.legacy = loadLocations(localStorage, location.origin).locations.filter(entry => entry.room.binding);
      } catch { storageError = true; }
    }
    this.refreshPicker(this.scans.at(-1)?.id ?? this.legacy.at(-1)?.id ?? '');
    this.selectSaved();
    if (storageError) this.status.textContent = 'Деякі збережені локації не вдалося прочитати.';

    this.picker.addEventListener('change', () => this.selectSaved());
    this.destinationPicker.addEventListener('change', () => this.selectDestination());
    if (this.mode === 'demo') {
      this.form.hidden = true;
      return;
    }
    this.rescanButton.addEventListener('click', () => {
      if (this.busy || !this.selected || !('geometry' in this.selected)) return;
      const { id, name, binding, places } = this.selected;
      const placeCount = places?.length ?? 0;
      if (placeCount > 0 && !window.confirm('Після успішного пересканування мітки цієї кімнати потрібно буде додати заново. Пересканувати?')) return;
      this.prepareCapture({ id, name, origin: location.origin, replacement: { handle: binding.handle, placeCount } });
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
    this.placeForm.addEventListener('submit', event => {
      event.preventDefault();
      if (this.busy || !this.selected || !('geometry' in this.selected)) return;
      try {
        this.pendingPlaceName = locationName(this.placeName.value);
        this.destinationPicker.value = '';
        this.chosenRoute = null;
        this.status.textContent = `«${this.pendingPlaceName}» готове до розміщення. Увійдіть в AR.`;
        element<HTMLButtonElement>('enter-xr').click();
      } catch (error) { this.status.textContent = String(error); }
    });
  }

  private get busy(): boolean { return this.phase === 'active' || this.phase === 'requesting'; }
  get scanning(): boolean { return this.draft !== null; }
  get canRecoverReferenceReset(): boolean { return Boolean(this.selected); }

  private prepareCapture(draft: NonNullable<RoomView['draft']>): void {
    this.draft = draft;
    this.selected = null;
    this.pendingPlaceName = null;
    this.placeForm.hidden = true;
    this.refreshDestinations();
    this.picker.value = '';
    this.manuallyScanned = false;
    this.confirmScan.hidden = true;
    this.rescanButton.hidden = true;
    this.status.textContent = `«${draft.name}» готова до нового сканування. Увійдіть в AR.`;
  }

  canEnter(): boolean {
    if (this.draft || this.selected) return true;
    if (this.mode === 'demo') {
      this.status.textContent = this.scans.length
        ? 'Оберіть збережену кімнату.'
        : 'Спочатку збережіть кімнату в розділі «Мої локації».';
      this.picker.focus();
      return false;
    }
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
    this.placeName.disabled = this.busy;
    this.addPlaceButton.disabled = this.busy;
    this.destinationPicker.disabled = this.busy;
    if (this.phase === 'active') return;
    this.room.visible = false;
    this.hud.visible = false;
    this.destinationPointer.beam.visible = false;
    if (!this.currentSession) return;
    if (this.selected && snapshot.endedReason === 'runtime') {
      this.status.textContent = 'Quest завершив AR. Натисніть «Увійти знову», щоб відкрити цю кімнату з її мітками.';
    } else if (this.pendingPlaceName) {
      this.pendingPlaceName = null;
      this.status.textContent = 'Додавання місця скасовано.';
    }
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
    this.clearRoute();
  }

  attach(world: World, getSnapshot: () => PoseSessionSnapshot, exit: () => void): void {
    world.createTransformEntity(this.room);
    if (this.mode === 'survey') world.createTransformEntity(this.hud);
    world.createTransformEntity(this.destinationPointer.beam);
    const input = world.input.xr;
    if (this.mode === 'demo') {
      for (const pointer of Object.values(input.multiPointers)) {
        pointer.toggleSubPointer('ray', false);
        pointer.toggleSubPointer('touch', false);
      }
    }
    this.removeFrame = world.onXRFrame(frame => {
      const snapshot = getSnapshot();
      if (snapshot.phase !== 'active') return;
      const now = performance.now();
      if (frame.session !== this.currentSession) this.begin(frame.session, now);
      const reference = world.xrReferenceSpace ?? world.renderer.xr.getReferenceSpace();
      const pads = input.gamepads;
      const finish = (pads.right?.getButtonDown('a-button') ?? false) || (pads.left?.getButtonDown('x-button') ?? false);
      if (this.mode === 'demo') {
        for (const { left, right } of [input.visualAdapters.controller, input.visualAdapters.hand]) {
          left.visual?.toggle(false);
          right.visual?.toggle(false);
        }
      }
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
        const placement = this.localizer.mapTransform;
        this.setPlacement(placement);
        const position = this.localizer.position(snapshot, now);
        if (position && reference && snapshot.headPose && !this.pendingPlaceName &&
          this.placeMarkers.size && 'geometry' in this.selected) {
          this.room.updateWorldMatrix(true, true);
          const marker = this.destinationPointer.update(frame, reference, snapshot.headPose, pads, [...this.placeMarkers.values()]);
          const place = marker && this.selected.places?.find(candidate => candidate.id === marker.name);
          if (place) this.chooseDestination(this.selected, place);
        } else this.destinationPointer.beam.visible = false;
        if (this.chosenRoute) {
          const hint = this.updateRoute(this.chosenRoute, position);
          if (this.mode === 'survey') this.renderHud(hint, snapshot, now);
          else if (this.status.textContent !== hint) this.status.textContent = hint;
          return;
        }
        if (this.mode === 'demo') return;
        if (this.pendingPlaceName && reference && placement && 'geometry' in this.selected &&
          pads.right?.getButtonDown('xr-standard-trigger')) {
          this.placeMessage = this.savePlace(this.selected, this.pendingPlaceName, frame, reference, placement);
        }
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
        const placeHint = placement && (this.placeMessage || (this.pendingPlaceName
          ? 'Піднесіть правий контролер до точки й натисніть курок.'
          : this.placeMarkers.size ? PICK_DESTINATION_HINT : ''));
        this.renderHud(placeHint ? `${placeHint} ${hint}` : hint, snapshot, now);
      }
    });
  }

  private begin(session: XRSession, now: number): void {
    this.currentSession = session;
    this.localizer.end();
    this.clearRoom();
    this.lastHudAt = -Infinity;
    this.floorStatus = '';
    this.placeMessage = '';
    this.nextFloorCheckAt = 0;
    if (this.draft) {
      this.localizer.binding = null;
      const draft = this.draft;
      this.capture = new RoomCapture(session, now, this.localizer, draft, scan => {
        this.scans = storeScan(localStorage, scan, location.origin, draft.replacement);
        if (draft.replacement && draft.replacement.handle !== scan.binding.handle) {
          try { void session.deletePersistentAnchor?.(draft.replacement.handle).catch(() => {}); }
          catch { /* The new scan is already committed. */ }
        }
        this.selected = scan;
        this.draft = null;
        this.localizer.binding = scan.binding;
        this.refreshPicker(scan.id);
        this.rescanButton.hidden = false;
        this.placeForm.hidden = false;
        this.refreshDestinations();
        this.status.textContent = `«${scan.name}» збережено. Можна відкрити її знову.`;
      }, this.manuallyScanned);
      this.manuallyScanned = false;
      this.confirmScan.hidden = true;
    } else if (this.selected) {
      this.localizer.binding = 'geometry' in this.selected ? this.selected.binding : this.selected.room.binding;
      this.localizer.begin(session);
      if ('geometry' in this.selected) {
        if (this.mode === 'survey') this.renderGeometry(this.selected.geometry);
        this.renderPlaces(this.selected.places ?? []);
      } else this.renderLegacy(this.selected);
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
    this.pendingPlaceName = null;
    this.placeName.value = '';
    this.manuallyScanned = false;
    this.confirmScan.hidden = true;
    this.selected = [...this.scans, ...this.legacy].find(room => room.id === this.picker.value) ?? null;
    this.refreshDestinations();
    this.rescanButton.hidden = this.mode === 'demo' || !this.selected || !('geometry' in this.selected);
    this.placeForm.hidden = this.rescanButton.hidden;
    if (this.mode === 'demo') {
      const pickHint = this.selected && 'geometry' in this.selected && this.selected.places?.length
        ? ` ${PICK_DESTINATION_HINT}` : '';
      this.status.textContent = this.selected
        ? `Увійдіть в AR, перебуваючи в обраній кімнаті.${pickHint} A або X — вийти.`
        : this.scans.length ? 'Оберіть збережену кімнату.' : 'Спочатку збережіть кімнату в розділі «Мої локації».';
    } else {
      this.status.textContent = this.selected
        ? `Обрано «${this.selected.name}». Увійдіть в AR, перебуваючи в цій кімнаті.`
        : 'Створіть нову локацію або виберіть збережену.';
    }
  }

  private refreshDestinations(): void {
    const places = this.selected && 'geometry' in this.selected ? this.selected.places ?? [] : [];
    this.chosenRoute = null;
    this.destinationPicker.replaceChildren(new Option('Без маршруту', ''));
    for (const place of places) this.destinationPicker.add(new Option(place.name, place.id));
    this.destinationPicker.value = '';
    this.routeControls.hidden = places.length === 0;
  }

  private selectDestination(): void {
    if (this.busy || !this.selected || !('geometry' in this.selected)) return;
    const place = this.selected.places?.find(place => place.id === this.destinationPicker.value);
    this.chooseDestination(this.selected, place);
    if (this.chosenRoute) {
      this.pendingPlaceName = null;
      const hint = routePlanError(this.chosenRoute.plan) ?? 'Увійдіть в AR, щоб почати маршрут.';
      this.status.textContent = `Ціль — «${this.chosenRoute.place.name}». ${hint}`;
    } else {
      this.status.textContent = `Обрано «${this.selected.name}». Увійдіть в AR, перебуваючи в цій кімнаті.`;
    }
  }

  private chooseDestination(scan: SavedScan, place: RoomPlace | undefined): void {
    const previous = this.chosenRoute?.place;
    if (previous?.id === place?.id) return;

    this.clearRoute();
    this.chosenRoute = place ? { place, plan: planRoomRoute(scan.geometry, place) } : null;
    this.destinationPicker.value = place?.id ?? '';
    this.lastHudAt = -Infinity;
    if (this.phase === 'active') {
      for (const changed of [previous, place]) {
        if (changed && this.placeMarkers.has(changed.id)) this.renderPlace(changed);
      }
    }
  }

  private updateRoute({ place, plan }: ChosenRoute, position: { x: number; z: number } | null): string {
    const title = `До «${place.name}»`;
    const exit = 'A або X — вийти.';
    if (!position) {
      this.removeRouteOverlay();
      this.routeStart = null;
      const hint = this.localizer.state === 'manual-required'
        ? 'Просторовий якір не відстежується. Переконайтеся, що ви в цій кімнаті, й озирніться.'
        : 'Відновлюю прив’язку до кімнати…';
      return `${hint} ${exit}`;
    }
    if (plan.status !== 'ready') return `${title}. ${routePlanError(plan)} ${exit}`;
    if (this.routeResult?.status === 'arrived') return `Ви біля місця «${place.name}». ${exit}`;

    const cell = plan.planner.cellAt(position);
    const previous = this.routeStart;
    let result = this.routeResult;
    const nearArrival = result?.status === 'walking' && result.meters < 0.45;
    if (!result || !previous || previous.cell !== cell ||
      (nearArrival && Math.hypot(position.x - previous.x, position.z - previous.z) >= 0.035)) {
      this.routeStart = { ...position, cell };
      result = plan.planner.from(position);
      this.routeResult = result;
      this.removeRouteOverlay();
      if (result.status === 'walking') {
        this.routeOverlay = createRouteOverlay(result.points);
        this.room.add(this.routeOverlay);
      }
    }
    switch (result.status) {
      case 'walking': return `${title} ≈ ${result.meters.toFixed(1)} м. Слідуйте за стрілками. ${exit}`;
      case 'arrived': return `Ви біля місця «${place.name}». ${exit}`;
      case 'outside-floor': return `${title}. Перейдіть на відкриту відскановану підлогу. ${exit}`;
      case 'no-path': return `${title}. Із цієї позиції прохід не знайдено. ${exit}`;
    }
  }

  private savePlace(scan: SavedScan, name: string, frame: XRFrame, reference: XRReferenceSpace, placement: Matrix4): string {
    try {
      const grip = Array.from(frame.session.inputSources).find(source =>
        source.handedness === 'right' && source.gamepad && source.gripSpace)?.gripSpace;
      const pose = grip ? frame.getPose(grip, reference) : null;
      if (!pose || pose.emulatedPosition) return 'Позиція контролера недоступна. Натисніть курок ще раз.';

      const point = new Vector3().copy(pose.transform.position).applyMatrix4(placement.clone().invert());
      const place = { id: crypto.randomUUID(), name, x: point.x, y: point.y, z: point.z };
      const saved = storePlace(localStorage, location.origin, scan, place);
      this.scans = saved.scans;
      this.selected = saved.scan;
      this.pendingPlaceName = null;
      this.placeName.value = '';
      this.renderPlaces(saved.scan.places ?? []);
      this.refreshDestinations();
      return `«${name}» збережено.`;
    } catch (error) {
      return `Помилка додавання місця: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  private renderPlaces(places: RoomPlace[]): void {
    for (const place of places) {
      if (!this.placeMarkers.has(place.id)) this.renderPlace(place);
    }
  }

  private renderPlace(place: RoomPlace): void {
    const marker = createPlaceMarker(place, place.id === this.chosenRoute?.place.id);
    if (!marker) return;
    const previous = this.placeMarkers.get(place.id);
    if (previous) {
      previous.removeFromParent();
      previous.material.map?.dispose();
      previous.material.dispose();
    }
    this.placeMarkers.set(place.id, marker);
    this.room.add(marker);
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
    this.clearRoute();
    this.destinationPointer.beam.visible = false;
    this.placeMarkers.clear();
    for (const child of [...this.room.children]) {
      this.room.remove(child);
      if (child instanceof Mesh || child instanceof LineSegments) {
        child.geometry.dispose();
        if (!Array.isArray(child.material)) child.material.dispose();
      } else if (child instanceof Sprite) {
        child.material.map?.dispose();
        child.material.dispose();
      }
    }
    this.surfaceGeometry = null;
  }

  private removeRouteOverlay(): void {
    if (!this.routeOverlay) return;
    this.room.remove(this.routeOverlay);
    this.routeOverlay.geometry.dispose();
    this.routeOverlay.material.dispose();
    this.routeOverlay = null;
  }

  private clearRoute(): void {
    this.removeRouteOverlay();
    this.routeResult = null;
    this.routeStart = null;
  }

  dispose(): void {
    this.removeFrame?.();
    this.capture?.stop();
    this.localizer.end();
    this.clearRoom();
    this.destinationPointer.dispose();
    this.hud.material.dispose();
    this.texture.dispose();
  }
}
