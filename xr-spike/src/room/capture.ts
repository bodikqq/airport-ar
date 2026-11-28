import { Matrix4 } from 'three';
import { AnchorLocalizer, floorFrame, rigidPose, usableHead } from '../xr/anchor-localizer.js';
import type { PoseSessionSnapshot } from '../xr/session-state.js';
import { captureGeometry, surfaceVersions, type RoomGeometry } from './geometry.js';
import type { SavedScan } from './storage.js';

type CaptureState = 'waiting' | 'setup' | 'ready' | 'saving' | 'saved' | 'error';

export class RoomCapture {
  state: CaptureState = 'waiting';
  message = 'Готую нове сканування кімнати.';
  preview: RoomGeometry | null = null;
  private nextSampleAt = 0;
  private beforeSetup: Map<XRPlane | XRMesh, number> | null = null;
  private setupCompleted = false;
  private freshnessConfirmed: boolean;
  private freshnessDeadline: number | null = null;
  needsExternalSetup = false;
  private active = true;

  constructor(
    private readonly session: XRSession,
    private readonly startedAt: number,
    private readonly localizer: AnchorLocalizer,
    private readonly identity: { id: string; name: string; origin: string },
    private readonly commit: (scan: SavedScan) => void,
    manuallyScanned = false,
  ) {
    this.freshnessConfirmed = manuallyScanned;
  }

  tick(frame: XRFrame, reference: XRReferenceSpace | null, snapshot: PoseSessionSnapshot, now: number, finish: boolean): void {
    if (!this.active || frame.session !== this.session || this.state === 'saved') return;
    if (snapshot.referenceResetAtMs !== null) {
      this.localizer.end();
      this.preview = null;
      this.active = false;
      this.needsExternalSetup = this.beforeSetup !== null;
      this.state = 'error';
      this.message = 'Система координат змінилася. Вийдіть і знову увійдіть в AR для сканування.';
      return;
    }
    if (this.state === 'saving') {
      this.localizer.update(frame, reference, snapshot, now);
      if (this.state === 'saving' && !this.localizer.requestInProgress) {
        this.state = 'error';
        this.message = this.localizer.message;
      }
      return;
    }
    if (this.state === 'setup' || this.needsExternalSetup || this.session.visibilityState !== 'visible') return;
    if (!reference || !usableHead(snapshot, now)) {
      this.message = 'Очікую відстеження підлоги. Якщо воно не з’явиться, перевірте межі кімнати в Quest.';
      return;
    }
    if (now < this.nextSampleAt && !finish) return;
    this.nextSampleAt = now + 600;
    if (!this.freshnessConfirmed && !this.waitForFreshGeometry(frame, now)) return;
    const worldFromMap = finish ? floorFrame(snapshot.headPose!.position) : null;
    const geometry = captureGeometry(frame, reference, worldFromMap?.clone().invert() ?? new Matrix4());
    if (!geometry) {
      this.preview = null;
      this.state = 'waiting';
      this.message = 'Очікую, поки Quest поверне поверхні кімнати.';
      return;
    }
    if (!worldFromMap) {
      this.preview = geometry;
      if (this.state !== 'error') {
        this.state = 'ready';
        this.message = `Поверхонь знайдено: ${geometry.surfaces}. A справа або X зліва — зберегти й вийти.`;
      }
      return;
    }

    // Take geometry and the anchor origin from the same XR frame. The native
    // anchor can settle in a slightly different pose, so save the offset too.
    this.state = 'saving';
    this.message = 'Зберігаю кімнату та якір…';
    this.localizer.createAt(frame, reference, worldFromMap, (handle, worldFromAnchor) => {
      this.commit({
        id: this.identity.id,
        name: this.identity.name,
        binding: {
          version: 1, origin: this.identity.origin, floorId: this.identity.id, handle,
          anchorFromMap: rigidPose(worldFromAnchor.clone().invert().multiply(worldFromMap)),
        },
        geometry,
      });
      this.state = 'saved';
    });
  }

  stop(): void {
    this.active = false;
  }

  get awaitingSetupResult(): boolean {
    return this.beforeSetup !== null && !this.freshnessConfirmed;
  }

  private waitForFreshGeometry(frame: XRFrame, now: number): boolean {
    if (this.beforeSetup === null) {
      if (now - this.startedAt >= 3000) this.requestSetup(frame);
      return false;
    }
    if (!this.setupCompleted) return false;
    this.freshnessDeadline ??= now + 6000;
    const after = surfaceVersions(frame);
    const before = this.beforeSetup;
    const updated = [...after].some(([surface, version]) => before.has(surface) && version > before.get(surface)!);
    const added = [...after.keys()].some(surface => !before.has(surface));
    const removed = [...before.keys()].some(surface => !after.has(surface));
    if (updated || (added && (before.size === 0 || removed))) {
      this.freshnessConfirmed = true;
      return true;
    }
    if (now >= this.freshnessDeadline) this.requireExternalSetup();
    return false;
  }

  private requestSetup(frame: XRFrame): void {
    this.beforeSetup = surfaceVersions(frame);
    if (typeof this.session.initiateRoomCapture !== 'function') {
      this.requireExternalSetup();
      return;
    }
    this.state = 'setup';
    this.message = 'Запитую новий Space Setup. Дотримуйтесь підказок Quest.';
    const complete = () => {
      if (!this.active) return;
      this.state = 'waiting';
      this.setupCompleted = true;
      this.message = 'Очікую оновлену геометрію після Space Setup.';
    };
    try {
      void this.session.initiateRoomCapture().then(complete, () => this.requireExternalSetup());
    } catch { this.requireExternalSetup(); }
  }

  private requireExternalSetup(): void {
    if (!this.active) return;
    this.needsExternalSetup = true;
    this.state = 'error';
    this.message = 'Quest не підтвердив новий скан. Вийдіть з AR, перезніміть кімнату в Space Setup та підтвердьте це на сторінці.';
  }
}
