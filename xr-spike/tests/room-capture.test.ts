import { afterEach, describe, expect, it, vi } from 'vitest';
import { Matrix4, Vector3 } from 'three';
import { RoomCapture } from '../src/room/capture.js';
import { scannedFloorContains } from '../src/room/geometry.js';
import { readScans, storeScan, type SavedScan } from '../src/room/storage.js';
import { AnchorLocalizer, rigidPose, type RigidPose } from '../src/xr/anchor-localizer.js';
import { PoseSessionAdapter } from '../src/xr/session-state.js';

const IDENTITY = { id: 'demo-room', name: 'Вітальня', origin: 'https://room.test' };
const REFERENCE = {} as XRReferenceSpace;
const PLANE = {} as XRSpace;
const ANCHOR = {} as XRSpace;

function pose(matrix: Matrix4): XRPose {
  return { transform: { ...rigidPose(matrix), matrix: new Float32Array(matrix.elements) }, emulatedPosition: false } as XRPose;
}

function fixture() {
  const data = new Map<string, string>();
  const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: vi.fn((key: string, value: string) => data.set(key, value)) };
  const commit = vi.fn((scan: SavedScan) => storeScan(storage, scan, IDENTITY.origin));
  const anchor = {
    anchorSpace: ANCHOR, requestPersistentHandle: vi.fn(async () => 'room-anchor'), delete: vi.fn(),
  } as unknown as XRAnchor;
  const session = {
    visibilityState: 'visible', initiateRoomCapture: vi.fn(async () => undefined),
    restorePersistentAnchor: vi.fn(async () => anchor), deletePersistentAnchor: vi.fn(async () => undefined),
  } as unknown as XRSession;
  const frame = {
    session, detectedPlanes: new Set<unknown>(), trackedAnchors: new Set([anchor]),
    getPose: vi.fn((space: XRSpace) => space === PLANE
      ? pose(new Matrix4().setPosition(5, 0, 6)) : pose(new Matrix4().setPosition(4.1, 0, 6))),
    createAnchor: vi.fn(async () => anchor),
  };
  const surface = { planeSpace: PLANE, polygon: [
    { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 1, y: 0, z: 1 }, { x: 0, y: 0, z: 1 },
  ], lastChangedTime: 1 };
  const adapter = new PoseSessionAdapter();
  adapter.onSessionStart({ sessionId: 'session', blendMode: 'alpha-blend', nowMs: 0 });
  adapter.onReferenceSpaceResolved('local-floor');
  const localizer = new AnchorLocalizer();
  const capture = new RoomCapture(session, 0, localizer, IDENTITY, commit);
  function tick(now: number, finish = false) {
    adapter.onTrackedFrame({ viewerPose: {
      position: { x: 4, y: 1.6, z: 6 }, orientation: { x: 0, y: 0, z: 0, w: 1 }, emulatedPosition: false,
    }, controllers: [] }, now);
    capture.tick(frame as unknown as XRFrame, REFERENCE, adapter.getSnapshot(), now, finish);
  }
  vi.stubGlobal('XRRigidTransform', class { constructor(readonly position: RigidPose['position']) {} });
  return { storage, session, frame, surface, localizer, capture, adapter, commit, tick };
}

async function settle() { for (let i = 0; i < 8; i++) await Promise.resolve(); }
afterEach(() => vi.unstubAllGlobals());

describe('Quest room scan', () => {
  it('requests setup for a room with cached surfaces and blocks saving unchanged data', async () => {
    const f = fixture();
    f.frame.detectedPlanes.add(f.surface);
    f.tick(10);
    f.tick(3100, true);
    await settle();
    f.tick(4000, true);
    expect(f.session.initiateRoomCapture).toHaveBeenCalledOnce();
    expect(f.capture.preview).toBeNull();
    expect(f.frame.createAnchor).not.toHaveBeenCalled();
    expect(f.commit).not.toHaveBeenCalled();
    f.tick(10100, true);
    expect(f.capture.needsExternalSetup).toBe(true);
  });
  it('opens native setup once when geometry is missing, then captures and saves after the finish button', async () => {
    const f = fixture();
    f.tick(10); f.tick(2000, true);
    expect(f.session.initiateRoomCapture).not.toHaveBeenCalled();
    expect(f.frame.createAnchor).not.toHaveBeenCalled();
    f.tick(3100); await settle(); f.tick(4000); f.tick(5000, true);
    expect(f.session.initiateRoomCapture).toHaveBeenCalledOnce();
    expect(f.frame.createAnchor).not.toHaveBeenCalled();
    f.frame.detectedPlanes.add(f.surface);
    f.tick(6000);
    expect(f.capture.state).toBe('ready');
    expect(f.capture.preview?.surfaces).toBe(1);
    expect(f.commit).not.toHaveBeenCalled();
    f.tick(6100, true); await settle();
    expect(f.capture.state).toBe('saving');
    f.tick(6200);
    expect(f.capture.state).toBe('saved');
    const [scan] = readScans(f.storage, IDENTITY.origin);
    expect(scan.name).toBe(IDENTITY.name);
    expect(scan.binding.handle).toBe('room-anchor');
    expect(scan.geometry.vertices.slice(0, 3)).toEqual([1, 0, 0]);
    expect(scan.geometry.indices).toHaveLength(6);
    expect(scannedFloorContains(scan.geometry, 1.5, 0.5)).toBe(true);
    expect(scannedFloorContains(scan.geometry, 0, 0)).toBe(false);
    expect(scan.binding.anchorFromMap.position.x).toBeCloseTo(-0.1);
    f.localizer.end();

    // Reopen with an anchor in a different XR reference frame. No live scan
    // data is needed to restore either the surface or the headset coordinates.
    const reopened = new AnchorLocalizer(scan.binding);
    reopened.begin(f.session); await settle();
    const newAnchorPose = new Matrix4().makeRotationY(Math.PI / 2).setPosition(1, 0, 2);
    f.frame.getPose.mockReturnValue(pose(newAnchorPose));
    reopened.update(f.frame as unknown as XRFrame, REFERENCE, f.adapter.getSnapshot(), 6200);
    const surface = new Vector3().fromArray(scan.geometry.vertices).applyMatrix4(reopened.mapTransform!);
    expect(surface.toArray()[2]).toBeCloseTo(1.1);
    expect(reopened.position(f.adapter.getSnapshot(), 6200)).not.toBeNull();
    expect(f.session.restorePersistentAnchor).toHaveBeenCalledExactlyOnceWith('room-anchor');
    expect(f.frame.createAnchor).toHaveBeenCalledOnce();
    reopened.end();

    const replacement = { ...scan, binding: { ...scan.binding, handle: 'second-anchor' } };
    expect(() => storeScan(f.storage, replacement, IDENTITY.origin, { handle: 'missing-anchor', placeCount: 0 })).toThrow();
    expect(readScans(f.storage, IDENTITY.origin)).toEqual([scan]);
    expect(storeScan(f.storage, replacement, IDENTITY.origin, { handle: scan.binding.handle, placeCount: 0 })).toEqual([replacement]);
  });

  it('accepts updated surfaces for the same room and keeps AR open if persisting fails', async () => {
    const f = fixture();
    f.storage.setItem.mockImplementation(() => { throw new Error('quota'); });
    f.frame.detectedPlanes.add(f.surface);
    f.tick(4000); await settle();
    f.surface.lastChangedTime = 4100;
    f.tick(4100, true); await settle(); f.tick(4200);
    expect(f.capture.state).toBe('error');
    expect(f.capture.message).toContain('quota');
    expect(f.session.initiateRoomCapture).toHaveBeenCalledOnce();
    expect(f.session.deletePersistentAnchor).toHaveBeenCalledExactlyOnceWith('room-anchor');
    expect(readScans(f.storage, IDENTITY.origin)).toEqual([]);
    f.localizer.end();
  });
});

it('uses separated floor patches without treating furniture as floor', () => {
  const geometry = { surfaces: 3, indices: [0, 1, 2, 3, 4, 5, 6, 7, 8], vertices: [
    0, 0, 0, 1, 0, 0, 0, 0, 1,
    10, 0, 0, 11, 0, 0, 10, 0, 1,
    4, 0.8, 0, 5, 0.8, 0, 4, 0.8, 1,
  ] };
  expect(scannedFloorContains(geometry, 0.2, 0.2)).toBe(true);
  expect(scannedFloorContains(geometry, 10.2, 0.2)).toBe(true);
  expect(scannedFloorContains(geometry, 4.2, 0.2)).toBe(false);
  expect(scannedFloorContains(geometry, 5.2, 0.2)).toBe(false);
});
