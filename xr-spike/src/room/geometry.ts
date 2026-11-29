import { Matrix4, ShapeUtils, Vector2, Vector3 } from 'three';

// Bounding the snapshot keeps controller-triggered capture and local storage
// manageable on the headset. Planes remain usable when a mesh is too large.
const MAX_VERTICES = 16_000;
const MAX_INDICES = 60_000;
export interface RoomGeometry {
  // Metres, XYZ triplets. Indices are triangle triplets.
  vertices: number[];
  indices: number[];
  surfaces: number;
}

export function isFloorTriangle(a: number, b: number, c: number): boolean {
  const low = Math.min(a, b, c);
  const high = Math.max(a, b, c);
  return low >= -0.15 && high <= 0.15 && high - low <= 0.1;
}

export function surfaceVersions(frame: XRFrame): Map<XRPlane | XRMesh, number> {
  const versions = new Map<XRPlane | XRMesh, number>();
  try {
    for (const plane of frame.detectedPlanes ?? []) versions.set(plane, plane.lastChangedTime);
  } catch { /* Planes are optional. */ }
  try {
    for (const mesh of frame.detectedMeshes ?? []) versions.set(mesh, mesh.lastChangedTime);
  } catch { /* Meshes are optional. */ }
  return versions;
}

/** Test the user's X/Z against every scanned triangle at floor level. */
export function scannedFloorContains(geometry: RoomGeometry, x: number, z: number): boolean {
  const v = geometry.vertices;
  for (let t = 0; t < geometry.indices.length; t += 3) {
    const a = geometry.indices[t] * 3, b = geometry.indices[t + 1] * 3, c = geometry.indices[t + 2] * 3;
    if (!isFloorTriangle(v[a + 1], v[b + 1], v[c + 1])) continue;
    const abx = v[b] - v[a], abz = v[b + 2] - v[a + 2];
    const acx = v[c] - v[a], acz = v[c + 2] - v[a + 2];
    const area = abx * acz - abz * acx;
    if (Math.abs(area) < 1e-8) continue;
    const px = x - v[a], pz = z - v[a + 2];
    const u = (px * acz - pz * acx) / area;
    const w = (abx * pz - abz * px) / area;
    if (u >= -1e-6 && w >= -1e-6 && u + w <= 1 + 1e-6) return true;
  }
  return false;
}

export function validGeometry(value: unknown): value is RoomGeometry {
  if (!value || typeof value !== 'object') return false;
  const g = value as RoomGeometry;
  if (!Array.isArray(g.vertices) || !Array.isArray(g.indices)) return false;
  const count = g.vertices.length / 3;
  return Number.isInteger(count) && count >= 3 && count <= MAX_VERTICES &&
    g.indices.length >= 3 && g.indices.length <= MAX_INDICES && g.indices.length % 3 === 0 &&
    Number.isSafeInteger(g.surfaces) && g.surfaces > 0 &&
    g.vertices.every(Number.isFinite) &&
    g.indices.every(i => Number.isSafeInteger(i) && i >= 0 && i < count);
}

/** Samples actual browser-reported geometry in a single active XR frame. */
export function captureGeometry(frame: XRFrame, reference: XRReferenceSpace, mapFromWorld: Matrix4): RoomGeometry | null {
  const result: RoomGeometry = { vertices: [], indices: [], surfaces: 0 };
  const point = new Vector3();
  const append = (space: XRSpace, vertices: ArrayLike<number>, indices: ArrayLike<number>): void => {
    const count = vertices.length / 3;
    const offset = result.vertices.length / 3;
    if (!Number.isInteger(count) || count < 3 || offset + count > MAX_VERTICES ||
      indices.length < 3 || indices.length % 3 || result.indices.length + indices.length > MAX_INDICES) return;
    const pose = frame.getPose(space, reference);
    if (!pose || pose.emulatedPosition) return;
    const matrix = mapFromWorld.clone().multiply(new Matrix4().fromArray(pose.transform.matrix));
    const transformed: number[] = [];
    for (let i = 0; i < vertices.length; i += 3) {
      point.set(vertices[i], vertices[i + 1], vertices[i + 2]).applyMatrix4(matrix);
      if (![point.x, point.y, point.z].every(Number.isFinite)) return;
      transformed.push(...[point.x, point.y, point.z].map(n => Math.round(n * 1000) / 1000));
    }
    const triangles: number[] = [];
    for (let i = 0; i < indices.length; i++) {
      const index = indices[i];
      if (!Number.isSafeInteger(index) || index < 0 || index >= count) return;
      triangles.push(index + offset);
    }
    for (const coordinate of transformed) result.vertices.push(coordinate);
    for (const index of triangles) result.indices.push(index);
    result.surfaces++;
  };

  // Probe each feature independently. The browser may grant only one of them.
  try {
    for (const plane of frame.detectedPlanes ?? []) {
      if (plane.polygon.length < 3 || plane.polygon.length > 256) continue;
      const contour = plane.polygon.map(p => new Vector2(p.x, p.z));
      const indices = ShapeUtils.triangulateShape(contour, []).flat();
      const vertices = plane.polygon.flatMap(p => [p.x, p.y, p.z]);
      append(plane.planeSpace, vertices, indices);
    }
  } catch { /* This feature may be unavailable or the runtime lost geometry. */ }
  try {
    for (const mesh of frame.detectedMeshes ?? []) append(mesh.meshSpace, mesh.vertices, mesh.indices);
  } catch { /* Keep any supported planes. */ }
  return result.surfaces > 0 ? result : null;
}
