import type { World } from '@iwsdk/core';
import { Group, LineSegments, Matrix4, Mesh, Quaternion, Sprite, Vector3, type Object3D } from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { RoomView } from '../src/room/view.js';
import { readScans, storePlace, storeScan, type SavedScan } from '../src/room/storage.js';
import { rigidPose } from '../src/xr/anchor-localizer.js';
import type { FloorMarker } from '../src/xr/floor-marker.js';
import { SessionRuntime } from '../src/xr/session-runtime.js';
import { PoseSessionAdapter } from '../src/xr/session-state.js';

const ORIGIN = 'https://room.test';
const scan: SavedScan = {
  id: 'room',
  name: 'Термінал',
  geometry: { vertices: [0, 0, 0, 2, 0, 0, 0, 0, 2], indices: [0, 1, 2], surfaces: 1 },
  binding: {
    version: 1, floorId: 'room', origin: ORIGIN, handle: 'terminal-anchor',
    anchorFromMap: rigidPose(new Matrix4().makeTranslation(1, 0, 0)),
  },
};

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  };
}

const fillText = vi.fn();
class Element extends EventTarget {
  value = '';
  hidden = false;
  disabled = false;
  textContent = '';
  add() {}
  replaceChildren() {}
  focus() {}
  click() { this.dispatchEvent(new Event('click')); }
  getContext() {
    return {
      clearRect() {}, fillRect() {}, fillText, measureText: () => ({ width: 0 }),
      beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, arc() {}, bezierCurveTo() {},
      roundRect() {}, fill() {}, stroke() {}, save() {}, restore() {}, translate() {},
      createLinearGradient: () => ({ addColorStop() {} }),
    };
  }
}

function mount(anchorPose: Matrix4, mode: 'survey' | 'demo' = 'survey') {
  const elements = new Map<string, Element>();
  const element = (id: string) => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id)!;
  };
  vi.stubGlobal('document', { getElementById: element, createElement: () => new Element() });
  vi.stubGlobal('Option', class {});
  const view = new RoomView(mode);
  const adapter = new PoseSessionAdapter();
  const reference = new EventTarget();
  const anchor = { anchorSpace: {}, delete: vi.fn() };
  const gripSpace = {};
  const rightRaySpace = {};
  const leftRaySpace = {};
  const controllerRays: Partial<Record<'left' | 'right', XRPose>> = {};
  const session = Object.assign(new EventTarget(), {
    visibilityState: 'visible',
    environmentBlendMode: 'alpha-blend',
    inputSources: [
      { handedness: 'right', targetRayMode: 'tracked-pointer', profiles: [], gamepad: {}, gripSpace, targetRaySpace: rightRaySpace },
      { handedness: 'left', targetRayMode: 'tracked-pointer', profiles: [], gamepad: {}, targetRaySpace: leftRaySpace },
    ],
    requestReferenceSpace: async () => reference,
    restorePersistentAnchor: vi.fn(async () => anchor),
  });
  const controllerPose = {
    transform: rigidPose(anchorPose.clone().multiply(new Matrix4().makeTranslation(3, 1.25, -2))),
    emulatedPosition: false,
  };
  let headTracked = true;
  const head = new Vector3(10, 1.6, 20);
  const headOrientation = new Quaternion();
  const trackedAnchors = new Set([anchor]);
  const frame = {
    session,
    trackedAnchors,
    getViewerPose: () => headTracked ? {
      transform: { position: head, orientation: headOrientation }, emulatedPosition: false,
    } : null,
    getPose: (space: XRSpace) => {
      if (space === gripSpace) return controllerPose;
      if (space === rightRaySpace) return controllerRays.right ?? null;
      if (space === leftRaySpace) return controllerRays.left ?? null;
      return { transform: rigidPose(anchorPose) };
    },
  } as unknown as XRFrame;
  const entities: Object3D[] = [];
  const frameCallbacks = new Set<(frame: XRFrame) => void>();
  let triggerHand: 'left' | 'right' | null = null;
  const visual = { toggle: vi.fn() };
  const pointer = { toggleSubPointer: vi.fn() };
  const bothHands = { left: { visual }, right: { visual } };
  const xr = Object.assign(new EventTarget(), { getSession: () => session, getReferenceSpace: () => reference });
  const world = {
    xrReferenceSpace: reference,
    renderer: { xr },
    input: { xr: {
      gamepads: {
        right: {
          inputSource: session.inputSources[0],
          getButtonDown: (button: string) => triggerHand === 'right' && button === 'xr-standard-trigger',
        },
        left: {
          inputSource: session.inputSources[1],
          getButtonDown: (button: string) => triggerHand === 'left' && button === 'xr-standard-trigger',
        },
      },
      multiPointers: { left: pointer, right: pointer },
      visualAdapters: { controller: bothHands, hand: bothHands },
    } },
    createTransformEntity: (object: Object3D) => { entities.push(object); },
    onXRFrame(callback: (frame: XRFrame) => void) {
      frameCallbacks.add(callback);
      return () => frameCallbacks.delete(callback);
    },
  };
  const marker = { placeFromHead: vi.fn(), update: vi.fn() } as unknown as FloorMarker;
  const runtime = new SessionRuntime(world as unknown as World, adapter, marker, () => view.canRecoverReferenceReset);
  const unsubscribe = adapter.subscribe(snapshot => view.update(snapshot));
  runtime.start();
  view.attach(world as unknown as World, () => adapter.getSnapshot(), vi.fn());
  let started = false;
  function tick(hand: typeof triggerHand, hasHeadPose: boolean): void {
    if (!started) {
      started = true;
      xr.dispatchEvent(new Event('sessionstart'));
    }
    triggerHand = hand;
    headTracked = hasHeadPose;
    for (const callback of frameCallbacks) callback(frame);
  }
  return {
    element, view, room: entities[0], entities, controllerPose, session, reference, anchor, trackedAnchors, pointer, visual,
    head, headOrientation,
    dispose() { unsubscribe(); view.dispose(); runtime.dispose(); },
    tick(pressed = false, hasHeadPose = true) {
      tick(pressed ? 'right' : null, hasHeadPose);
    },
    click(hand: 'left' | 'right', hasHeadPose = true) { tick(hand, hasHeadPose); },
    aim(hand: 'left' | 'right', from: Vector3, toward: Vector3) {
      const direction = toward.clone().sub(from).normalize();
      const orientation = new Quaternion().setFromUnitVectors(new Vector3(0, 0, -1), direction);
      controllerRays[hand] = {
        transform: rigidPose(new Matrix4().makeRotationFromQuaternion(orientation).setPosition(from)),
        emulatedPosition: false,
      } as unknown as XRPose;
    },
  };
}

afterEach(() => {
  fillText.mockClear();
  vi.unstubAllGlobals();
});

it('places a named sprite at the tracked controller and restores it in a new XR reference frame', async () => {
  const storage = memoryStorage();
  storeScan(storage, scan, ORIGIN);
  vi.stubGlobal('location', { origin: ORIGIN });
  vi.stubGlobal('localStorage', storage);
  const first = mount(new Matrix4().makeTranslation(7, 0, 4));
  const enter = vi.fn();
  first.element('enter-xr').addEventListener('click', enter);
  first.element('place-name').value = 'Gate A1';
  first.element('room-place-form').dispatchEvent(new Event('submit', { cancelable: true }));
  expect(enter).toHaveBeenCalledOnce();

  first.tick(true);
  await Promise.resolve();
  first.controllerPose.emulatedPosition = true;
  first.tick(true);
  expect(readScans(storage, ORIGIN)[0].places).toBeUndefined();

  first.controllerPose.emulatedPosition = false;
  first.tick(true);
  first.tick(true);
  const [place] = readScans(storage, ORIGIN)[0].places!;
  expect(readScans(storage, ORIGIN)[0].places).toEqual([
    { id: place.id, name: 'Gate A1', x: 2, y: 1.25, z: -2 },
  ]);
  const sprite = first.room.getObjectByName(place.id);
  expect(sprite).toBeInstanceOf(Sprite);
  expect(sprite?.getWorldPosition(new Vector3()).toArray()).toEqual([10, 1.25, 2]);
  expect(first.entities[1]).toBeInstanceOf(Sprite);
  expect(first.entities[1].visible).toBe(true);
  expect(fillText.mock.calls.map(([label]) => label)).toContain('Gate A1');
  first.dispose();

  const nextAnchorPose = new Matrix4().makeRotationY(Math.PI / 2).setPosition(-3, 0, 8);
  const reopened = mount(nextAnchorPose);
  reopened.tick(true);
  expect(reopened.room.visible).toBe(false);
  await Promise.resolve();
  reopened.tick(true);
  expect(reopened.room.visible).toBe(true);
  const restored = reopened.room.getObjectByName(place.id);
  expect(restored).toBeInstanceOf(Sprite);
  expect(restored?.getWorldPosition(new Vector3()).distanceTo(new Vector3(-5, 1.25, 5))).toBeLessThan(1e-9);
  expect(readScans(storage, ORIGIN)[0].places).toHaveLength(1);
  reopened.dispose();
});

it('restores the room after a visibility interruption and a reference reset in the same AR session', async () => {
  const place = { id: 'toilet', name: 'Toilet', x: 2, y: 1.25, z: -2 };
  const storage = memoryStorage();
  storeScan(storage, { ...scan, places: [place] }, ORIGIN);
  vi.stubGlobal('location', { origin: ORIGIN });
  vi.stubGlobal('localStorage', storage);
  const anchorPose = new Matrix4().makeTranslation(7, 0, 4);
  const mounted = mount(anchorPose);
  mounted.tick();
  await Promise.resolve();
  mounted.tick();
  const sprite = mounted.room.getObjectByName(place.id)!;
  expect(mounted.room.visible).toBe(true);

  mounted.session.visibilityState = 'hidden';
  mounted.session.dispatchEvent(new Event('visibilitychange'));
  mounted.tick(false, false);
  expect(mounted.room.visible).toBe(false);
  mounted.session.visibilityState = 'visible';
  mounted.session.dispatchEvent(new Event('visibilitychange'));
  mounted.tick();
  expect(mounted.room.visible).toBe(true);

  mounted.reference.dispatchEvent(new Event('reset'));
  mounted.tick(false, false);
  expect(mounted.room.visible).toBe(false);
  anchorPose.makeRotationY(Math.PI / 2).setPosition(-3, 0, 8);
  mounted.trackedAnchors.clear();
  mounted.tick();
  expect(mounted.room.visible).toBe(false);
  mounted.trackedAnchors.add(mounted.anchor);
  mounted.tick();
  expect(mounted.room.visible).toBe(true);
  expect(mounted.room.getObjectByName(place.id)).toBe(sprite);
  expect(sprite.getWorldPosition(new Vector3()).distanceTo(new Vector3(-5, 1.25, 5))).toBeLessThan(1e-9);
  expect(mounted.session.restorePersistentAnchor).toHaveBeenCalledOnce();
  mounted.session.dispatchEvent(new Event('end'));
  expect(mounted.room.visible).toBe(false);
  expect(mounted.element('room-status').textContent).toContain('Увійти знову');
  expect(readScans(storage, ORIGIN)[0].places).toEqual([place]);
  mounted.dispose();
});

it('opens only saved rooms in demo mode and renders only the stored destination sprites', async () => {
  const storage = memoryStorage();
  vi.stubGlobal('location', { origin: ORIGIN });
  vi.stubGlobal('localStorage', storage);

  const empty = mount(new Matrix4(), 'demo');
  expect(empty.view.canEnter()).toBe(false);
  empty.element('location-name').value = 'New room';
  empty.element('room-new-form').dispatchEvent(new Event('submit', { cancelable: true }));
  expect(empty.view.canEnter()).toBe(false);
  expect(empty.view.scanning).toBe(false);
  empty.dispose();

  const place = { id: 'gate-a1', name: 'Gate A1', x: 2, y: 1.25, z: -2 };
  storeScan(storage, { ...scan, places: [place] }, ORIGIN);
  const demo = mount(new Matrix4(), 'demo');
  expect(demo.view.canEnter()).toBe(true);
  expect(demo.element('room-new-form').hidden).toBe(true);
  expect(demo.element('room-rescan').hidden).toBe(true);
  expect(demo.element('room-place-form').hidden).toBe(true);

  demo.element('room-rescan').click();
  expect(demo.view.scanning).toBe(false);
  const enter = vi.fn();
  demo.element('enter-xr').addEventListener('click', enter);
  demo.element('place-name').value = 'Unwanted marker';
  demo.element('room-place-form').dispatchEvent(new Event('submit', { cancelable: true }));
  expect(enter).not.toHaveBeenCalled();

  demo.tick(true);
  await Promise.resolve();
  demo.tick(true);
  expect(demo.room.visible).toBe(true);
  expect(demo.entities).toEqual([expect.any(Group), expect.any(LineSegments)]);
  expect(demo.entities[1].visible).toBe(false);
  expect(demo.room.children).toEqual([expect.any(Sprite)]);
  expect(demo.room.children[0].name).toBe(place.id);
  expect(demo.pointer.toggleSubPointer).toHaveBeenCalledWith('ray', false);
  expect(demo.visual.toggle).toHaveBeenCalledWith(false);
  expect(readScans(storage, ORIGIN)[0].places).toEqual([place]);
  demo.dispose();
});

it('routes to a selected mark after anchoring, follows headset movement and clears the overlay on tracking loss and arrival', async () => {
  const storage = memoryStorage();
  vi.stubGlobal('location', { origin: ORIGIN });
  vi.stubGlobal('localStorage', storage);
  const place = { id: 'gate-a1', name: 'Gate A1', x: 5, y: 1, z: 1 };
  storeScan(storage, {
    ...scan,
    places: [place],
    geometry: {
      vertices: [0, 0, 0, 6, 0, 0, 6, 0, 5, 0, 0, 5, 3, 0, 0, 3, 2.4, 0, 3, 2.4, 3.25, 3, 0, 3.25],
      indices: [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7], surfaces: 2,
    },
  }, ORIGIN);
  const anchorPose = new Matrix4().makeRotationY(Math.PI / 2).setPosition(-3, 0, 8);
  const mounted = mount(anchorPose, 'demo');
  const moveTo = (x: number, z: number) => mounted.head.set(x + 1, 1.6, z).applyMatrix4(anchorPose);
  const overlay = () => mounted.room.getObjectByName('room-route');
  const destination = mounted.element('room-route-destination');
  expect(mounted.element('room-route-controls').hidden).toBe(false);
  destination.value = place.id;
  destination.dispatchEvent(new Event('change'));
  expect(mounted.element('room-status').textContent).toContain('Gate A1');

  moveTo(1, 1);
  mounted.tick();
  expect(destination.disabled).toBe(true);
  expect(fillText.mock.calls.map(([label]) => label)).toContain('DESTINATION');
  expect(overlay()).toBeUndefined();
  await Promise.resolve();
  mounted.tick();
  const originalRoute = overlay();
  expect(originalRoute).toBeInstanceOf(Mesh);
  expect(originalRoute?.parent).toBe(mounted.room);
  expect(mounted.entities.some(entity => entity instanceof Sprite)).toBe(false);

  moveTo(4, 3.75);
  mounted.tick();
  expect(overlay()).toBeInstanceOf(Mesh);
  expect(overlay()).not.toBe(originalRoute);
  mounted.tick(false, false);
  expect(overlay()).toBeUndefined();
  expect(mounted.room.visible).toBe(false);
  mounted.tick();
  expect(overlay()).toBeInstanceOf(Mesh);

  moveTo(place.x, place.z);
  mounted.tick();
  expect(overlay()).toBeUndefined();
  expect(mounted.room.getObjectByName(place.id)).toBeInstanceOf(Sprite);
  mounted.session.dispatchEvent(new Event('end'));
  expect(destination.disabled).toBe(false);
  expect(mounted.entities[1].visible).toBe(false);
  mounted.dispose();
});

it('shows all room markers and switches to the target clicked with either controller', async () => {
  const storage = memoryStorage();
  vi.stubGlobal('location', { origin: ORIGIN });
  vi.stubGlobal('localStorage', storage);
  const gate = { id: 'gate', name: 'Gate A1', x: 1.1, y: 1.25, z: 1.2 };
  const cafe = { id: 'cafe', name: 'Cafe', x: 4.8, y: 1.25, z: 1.2 };
  const unreachable = { id: 'unreachable', name: 'Unreachable', x: 5.1, y: 1.25, z: -0.8 };
  storeScan(storage, {
    ...scan,
    places: [gate, cafe, unreachable],
    geometry: {
      vertices: [0, 0, 0, 6, 0, 0, 6, 0, 5, 0, 0, 5],
      indices: [0, 1, 2, 0, 2, 3], surfaces: 1,
    },
  }, ORIGIN);

  const anchorPose = new Matrix4().makeRotationY(Math.PI / 3).setPosition(-3, 0, 8);
  const mounted = mount(anchorPose, 'demo');
  const worldFromMap = anchorPose.clone().multiply(new Matrix4().makeTranslation(1, 0, 0));
  const inWorld = (x: number, y: number, z: number) => new Vector3(x, y, z).applyMatrix4(worldFromMap);
  mounted.head.copy(inWorld(2.6, 1.6, 4.2));
  mounted.headOrientation.setFromRotationMatrix(anchorPose);
  const aimAt = (hand: 'right' | 'left', place: typeof gate) =>
    mounted.aim(hand, inWorld(2.7, 1.35, 4), inWorld(place.x, place.y + 0.11, place.z));
  const marker = (id: string) => mounted.room.getObjectByName(id)!;
  const overlay = () => mounted.room.getObjectByName('room-route');
  const destination = mounted.element('room-route-destination');
  const beam = mounted.entities[1];

  aimAt('right', gate);
  mounted.click('right');
  expect(destination.value).toBe('');
  expect(beam.visible).toBe(false);
  await Promise.resolve();
  mounted.tick();
  expect(beam.visible).toBe(true);
  expect(mounted.room.children.map(child => child.name)).toEqual([gate.id, cafe.id, unreachable.id]);
  const plainGateHeight = marker(gate.id).scale.y;

  mounted.click('right');
  expect(destination.value).toBe(gate.id);
  expect(marker(gate.id).scale.y).toBeGreaterThan(plainGateHeight);
  expect(overlay()).toBeInstanceOf(Mesh);

  mounted.aim('right', inWorld(2.7, 1.35, 4), inWorld(2.7, 3, 2));
  const gateRoute = overlay();
  mounted.click('right');
  expect(overlay()).toBe(gateRoute);

  aimAt('left', cafe);
  mounted.click('left', false);
  expect(beam.visible).toBe(false);
  expect(destination.value).toBe(gate.id);
  expect(overlay()).toBeUndefined();
  mounted.tick();
  const restoredRoute = overlay();
  expect(restoredRoute).toBeInstanceOf(Mesh);

  mounted.click('left');
  expect(destination.value).toBe(cafe.id);
  expect(marker(gate.id).scale.y).toBe(plainGateHeight);
  expect(marker(cafe.id).scale.y).toBeGreaterThan(plainGateHeight);
  expect(overlay()).toBeInstanceOf(Mesh);
  expect(overlay()).not.toBe(restoredRoute);
  expect(restoredRoute?.parent).toBeNull();
  expect(mounted.room.children.filter(child => child instanceof Sprite)).toHaveLength(3);
  expect(mounted.element('room-status').textContent).toContain(cafe.name);

  aimAt('right', unreachable);
  mounted.click('right');
  expect(destination.value).toBe(unreachable.id);
  expect(overlay()).toBeUndefined();
  expect(mounted.element('room-status').textContent).toContain('Біля мітки немає');
  mounted.dispose();
  expect(beam.parent).toBeNull();
});

it('keeps markers added before a stale rescan finishes and rejects writes against the replaced anchor', () => {
  const storage = memoryStorage();
  const place = { id: 'gate-a1', name: 'Gate A1', x: 1, y: 1.25, z: 2 };
  const replacement = { ...scan, binding: { ...scan.binding, handle: 'new-anchor' } };
  storeScan(storage, scan, ORIGIN);
  storePlace(storage, ORIGIN, scan, place);
  expect(() => storeScan(storage, replacement, ORIGIN, { handle: scan.binding.handle, placeCount: 0 })).toThrow();
  expect(readScans(storage, ORIGIN)[0].places).toEqual([place]);
  storeScan(storage, replacement, ORIGIN, { handle: scan.binding.handle, placeCount: 1 });
  expect(() => storePlace(storage, ORIGIN, scan, place)).toThrow();
  expect(readScans(storage, ORIGIN)).toEqual([replacement]);
});
