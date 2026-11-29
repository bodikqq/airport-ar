import type { World } from '@iwsdk/core';
import {
  BufferGeometry, Camera, DynamicDrawUsage, Float32BufferAttribute, LineBasicMaterial, LineSegments,
  Quaternion, Raycaster, Vector3, type Intersection, type Sprite,
} from 'three';
import type { PoseSample } from '../xr/session-state.js';

const HANDS = ['right', 'left'] as const;

export class DestinationPointer {
  private readonly positions = new Float32BufferAttribute(new Float32Array(12), 3).setUsage(DynamicDrawUsage);
  readonly beam = new LineSegments(
    new BufferGeometry().setAttribute('position', this.positions),
    new LineBasicMaterial({ color: 0x91ebff, depthWrite: false, toneMapped: false }),
  );
  private readonly camera = new Camera();
  private readonly raycaster = new Raycaster(undefined, undefined, 0.02, 50);
  private readonly origin = new Vector3();
  private readonly direction = new Vector3();
  private readonly orientation = new Quaternion();
  private readonly end = new Vector3();
  private readonly intersections: Intersection<Sprite>[] = [];

  constructor() {
    this.beam.visible = false;
    this.beam.frustumCulled = false;
    this.raycaster.camera = this.camera;
  }

  update(
    frame: XRFrame, reference: XRReferenceSpace, head: PoseSample,
    gamepads: World['input']['xr']['gamepads'], markers: Sprite[],
  ): Sprite | undefined {
    // A sprite faces the headset, while the selection ray comes from the controller.
    this.camera.position.copy(head.position);
    this.camera.quaternion.copy(head.orientation);
    this.camera.updateMatrixWorld();

    let vertex = 0;
    let selected: Sprite | undefined;
    for (const hand of HANDS) {
      const pad = gamepads[hand];
      if (!pad || pad.inputSource.targetRayMode !== 'tracked-pointer') continue;
      let pose: XRPose | undefined;
      try {
        pose = frame.getPose(pad.inputSource.targetRaySpace, reference);
      } catch {
        // An input source can disconnect during this frame.
        continue;
      }
      if (!pose || pose.emulatedPosition) continue;

      const { position, orientation } = pose.transform;
      this.origin.copy(position);
      this.direction.set(0, 0, -1).applyQuaternion(this.orientation.copy(orientation));
      this.raycaster.set(this.origin, this.direction);
      this.intersections.length = 0;
      const [hit] = this.raycaster.intersectObjects(markers, false, this.intersections);
      this.raycaster.ray.at(hit?.distance ?? 0.85, this.end);
      this.positions.setXYZ(vertex++, this.origin.x, this.origin.y, this.origin.z);
      this.positions.setXYZ(vertex++, this.end.x, this.end.y, this.end.z);
      if (pad.getButtonDown('xr-standard-trigger')) selected ??= hit?.object;
    }

    this.beam.visible = vertex > 0;
    this.beam.geometry.setDrawRange(0, vertex);
    if (vertex > 0) this.positions.needsUpdate = true;
    return selected;
  }

  dispose(): void {
    this.beam.removeFromParent();
    this.beam.geometry.dispose();
    this.beam.material.dispose();
  }
}
