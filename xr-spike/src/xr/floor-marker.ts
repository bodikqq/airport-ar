import {
  BoxGeometry,
  CanvasTexture,
  CircleGeometry,
  Color,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  RingGeometry,
  SRGBColorSpace,
  Sprite,
  SpriteMaterial,
  type World,
} from '@iwsdk/core';
import {
  evaluatePoseValidity,
  type PoseSample,
  type PoseSessionSnapshot,
  type ReferenceSpaceKind,
  type Vec3,
} from './session-state.js';
import {
  MARKER_FLOOR_Y,
  formatVec3,
  markerFloorYForReferenceSpace,
  markerPositionFromHead,
} from './pose-math.js';

const VALID_COLOR = 0x62ffd9;
const DEGRADED_COLOR = 0xffc857;
const INVALID_COLOR = 0xff617a;

export interface FloorMarker {
  readonly group: Group;
  position: Vec3;
  armForNewSession(): void;
  placeFromHead(
    head: PoseSample,
    referenceSpace: Extract<ReferenceSpaceKind, 'local-floor' | 'local'>,
  ): Vec3;
  update(snapshot: PoseSessionSnapshot): void;
}

function flatMaterial(color: number, opacity = 1): MeshBasicMaterial {
  return new MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    depthWrite: false,
    side: DoubleSide,
    toneMapped: false,
  });
}

function createFloorGeometry(): {
  group: Group;
  materials: MeshBasicMaterial[];
} {
  const group = new Group();
  group.name = 'inert-floor-checkpoint';

  const discMaterial = flatMaterial(VALID_COLOR, 0.15);
  const disc = new Mesh(new CircleGeometry(0.48, 64), discMaterial);
  disc.rotation.x = -Math.PI / 2;
  disc.position.y = 0.001;
  disc.renderOrder = 8;
  group.add(disc);

  const ringMaterial = flatMaterial(VALID_COLOR, 0.9);
  const innerRing = new Mesh(new RingGeometry(0.29, 0.325, 64), ringMaterial);
  innerRing.rotation.x = -Math.PI / 2;
  innerRing.position.y = 0.003;
  innerRing.renderOrder = 9;
  group.add(innerRing);

  const outerRing = new Mesh(new RingGeometry(0.435, 0.476, 64), ringMaterial);
  outerRing.rotation.x = -Math.PI / 2;
  outerRing.position.y = 0.003;
  outerRing.renderOrder = 9;
  group.add(outerRing);

  const crossMaterial = flatMaterial(VALID_COLOR, 0.95);
  const barGeometry = new BoxGeometry(0.56, 0.006, 0.026);
  const xBar = new Mesh(barGeometry, crossMaterial);
  xBar.position.y = 0.004;
  xBar.renderOrder = 10;
  group.add(xBar);
  const zBar = new Mesh(barGeometry, crossMaterial);
  zBar.rotation.y = Math.PI / 2;
  zBar.position.y = 0.004;
  zBar.renderOrder = 10;
  group.add(zBar);

  return {
    group,
    materials: [discMaterial, ringMaterial, crossMaterial],
  };
}

function createTelemetrySprite(): {
  sprite: Sprite;
  draw(snapshot: PoseSessionSnapshot, marker: Vec3): void;
} {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 512;
  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('Canvas 2D unavailable for XR telemetry');
  }

  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  const material = new SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const sprite = new Sprite(material);
  sprite.name = 'xr-telemetry-billboard';
  sprite.position.set(0, 0.62, 0);
  sprite.scale.set(1.18, 0.59, 1);
  sprite.renderOrder = 30;

  const draw = (snapshot: PoseSessionSnapshot, marker: Vec3): void => {
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = 'rgba(4, 15, 27, 0.82)';
    context.fillRect(16, 16, canvas.width - 32, canvas.height - 32);
    context.strokeStyle = 'rgba(110, 235, 255, 0.72)';
    context.lineWidth = 4;
    context.strokeRect(20, 20, canvas.width - 40, canvas.height - 40);

    context.fillStyle = '#7feaff';
    context.font = '700 34px ui-monospace, SFMono-Regular, Consolas, monospace';
    context.fillText('AEROLENS · MR RUNTIME SPIKE', 54, 82);

    context.fillStyle = '#eaffff';
    context.font = '600 31px ui-monospace, SFMono-Regular, Consolas, monospace';
    const head = snapshot.headPose
      ? formatVec3(snapshot.headPose.position)
      : '—';
    const ref = snapshot.referenceSpace.toUpperCase();
    const tracking = snapshot.referenceResetAtMs != null ? 'RESET' : snapshot.tracking.toUpperCase();
    const blend = snapshot.blendMode.toUpperCase();
    context.fillText(`REFERENCE  ${ref}`, 54, 145);
    context.fillText(`TRACKING   ${tracking}`, 54, 195);
    context.fillText(`BLEND      ${blend}`, 54, 245);
    context.fillText(`HEAD XYZ   ${head}`, 54, 295);
    context.fillText(`MARKER XZ  ${marker.x.toFixed(2)}, ${marker.z.toFixed(2)}`, 54, 345);
    context.fillText(`CONTROLLERS ${snapshot.controllers.length}`, 54, 395);

    context.fillStyle = evaluatePoseValidity(snapshot).floorAligned
      ? '#71ffcb'
      : '#ffc857';
    context.font = '700 27px ui-monospace, SFMono-Regular, Consolas, monospace';
    const note = snapshot.referenceResetAtMs != null
      ? 'REFERENCE RESET · EXIT + RE-ENTER'
      : evaluatePoseValidity(snapshot).poseUsable
        ? 'POSE VALID · WALK + ROTATE AROUND MARKER'
        : 'POSE PENDING / INVALID';
    context.fillText(note, 54, 463);

    texture.needsUpdate = true;
  };

  return { sprite, draw };
}

export function createFloorMarker(world: World): FloorMarker {
  const floor = createFloorGeometry();
  const telemetry = createTelemetrySprite();
  floor.group.add(telemetry.sprite);
  floor.group.position.set(0, MARKER_FLOOR_Y, -1.25);
  floor.group.visible = false;
  world.createTransformEntity(floor.group);

  let placedInThisSession = false;
  let currentPosition: Vec3 = {
    x: floor.group.position.x,
    y: floor.group.position.y,
    z: floor.group.position.z,
  };
  let lastTelemetryDrawMs = -Infinity;

  return {
    group: floor.group,
    get position() {
      return currentPosition;
    },
    armForNewSession(): void {
      placedInThisSession = false;
      floor.group.visible = false;
    },
    placeFromHead(head, referenceSpace): Vec3 {
      if (placedInThisSession) {
        return currentPosition;
      }
      currentPosition = markerPositionFromHead(
        head,
        undefined,
        markerFloorYForReferenceSpace(head, referenceSpace),
      );
      floor.group.position.set(
        currentPosition.x,
        currentPosition.y,
        currentPosition.z,
      );
      placedInThisSession = true;
      floor.group.visible = true;
      lastTelemetryDrawMs = -Infinity;
      return currentPosition;
    },
    update(snapshot: PoseSessionSnapshot): void {
      floor.group.visible =
        snapshot.phase === 'active' && placedInThisSession;
      const validity = evaluatePoseValidity(snapshot);
      const color = !validity.poseUsable
        ? INVALID_COLOR
        : validity.floorAligned
          ? VALID_COLOR
          : DEGRADED_COLOR;
      for (const material of floor.materials) {
        material.color.setHex(color);
        material.opacity = material === floor.materials[0] ? 0.15 : material.opacity;
      }

      const now = performance.now();
      if (now - lastTelemetryDrawMs >= 100) {
        telemetry.draw(snapshot, currentPosition);
        lastTelemetryDrawMs = now;
      }
    },
  };
}
