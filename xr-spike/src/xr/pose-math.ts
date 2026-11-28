import type { PoseSample, Quat, Vec3 } from './session-state.js';

export const MARKER_FLOOR_Y = 0.012;
export const DEFAULT_MARKER_DISTANCE_M = 1.25;
export const DEFAULT_EYE_HEIGHT_M = 1.6;

function rotateVector(q: Quat, vector: Vec3): Vec3 {
  // q * v * q^-1, expanded to keep this helper independent of Three.js.
  const ix = q.w * vector.x + q.y * vector.z - q.z * vector.y;
  const iy = q.w * vector.y + q.z * vector.x - q.x * vector.z;
  const iz = q.w * vector.z + q.x * vector.y - q.y * vector.x;
  const iw = -q.x * vector.x - q.y * vector.y - q.z * vector.z;

  return {
    x: ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y,
    y: iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z,
    z: iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x,
  };
}

/**
 * Place a floor marker in front of the first valid head pose. The returned
 * position is in the active local-floor coordinate system and is then kept
 * fixed for the rest of the session.
 */
export function markerPositionFromHead(
  head: PoseSample,
  distanceM = DEFAULT_MARKER_DISTANCE_M,
  floorY = MARKER_FLOOR_Y,
): Vec3 {
  const forward = rotateVector(head.orientation, { x: 0, y: 0, z: -1 });
  const horizontalLength = Math.hypot(forward.x, forward.z);
  const fallback = horizontalLength < 0.05;
  const dx = fallback ? 0 : forward.x / horizontalLength;
  const dz = fallback ? -1 : forward.z / horizontalLength;

  return {
    x: head.position.x + dx * distanceM,
    y: floorY,
    z: head.position.z + dz * distanceM,
  };
}

/**
 * local-floor supplies a real Y=0 floor. local has no floor guarantee, so the
 * marker uses a visibly degraded eye-height estimate and must not be used as
 * navigation calibration evidence.
 */
export function markerFloorYForReferenceSpace(
  head: PoseSample,
  referenceSpace: 'local-floor' | 'local',
): number {
  if (referenceSpace === 'local-floor') {
    return MARKER_FLOOR_Y;
  }
  const estimatedFloor = head.position.y - DEFAULT_EYE_HEIGHT_M;
  return Number.isFinite(estimatedFloor) ? estimatedFloor : MARKER_FLOOR_Y;
}

export function horizontalDistance(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

export function formatVec3(value: Vec3, precision = 2): string {
  return `${value.x.toFixed(precision)}, ${value.y.toFixed(precision)}, ${value.z.toFixed(precision)}`;
}
