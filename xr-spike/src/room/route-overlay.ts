import { BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Mesh, MeshBasicMaterial } from 'three';
import type { RoutePoint } from './route.js';

const FLOOR_OFFSET = 0.035;
const OUTLINE = new Color(0x123444);
const CYAN = new Color(0x42a9bc);
const LIGHT_CYAN = new Color(0x91ebff);
const WHITE = new Color(0xe9fcff);
const QUAD = [[0, 0], [0, 1], [1, 0], [1, 0], [0, 1], [1, 1]] as const;
const CHEVRON = [
  [0.105, 0, WHITE], [-0.075, 0.102, LIGHT_CYAN], [-0.105, 0.061, LIGHT_CYAN],
  [0.026, 0, WHITE], [-0.105, -0.061, LIGHT_CYAN], [-0.075, -0.102, LIGHT_CYAN],
] as const;
const CHEVRON_TRIANGLES = [0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 5];
const CHEVRON_LAYERS = [
  { size: 1.16, lift: 0.007, color: OUTLINE },
  { size: 1, lift: 0.01 },
];
const RIBBON_LAYERS = [
  { halfWidth: 0.037, lift: 0, color: OUTLINE },
  { halfWidth: 0.025, lift: 0.002, color: CYAN },
  { halfWidth: 0.009, lift: 0.004, color: LIGHT_CYAN },
];
const ARRIVAL_RADIUS = 0.15;
const ARRIVAL_RINGS = [
  { inner: 0.104, outer: ARRIVAL_RADIUS, lift: 0.01, color: OUTLINE },
  { inner: 0.115, outer: 0.139, lift: 0.012, color: LIGHT_CYAN },
];

export function createRouteOverlay(points: RoutePoint[]): Mesh<BufferGeometry, MeshBasicMaterial> {
  const positions: number[] = [];
  const colors: number[] = [];
  const vertex = (x: number, y: number, z: number, color: Color): void => {
    positions.push(x, y + FLOOR_OFFSET, z);
    colors.push(color.r, color.g, color.b);
  };

  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    if (length === 0) continue;
    const dx = (b.x - a.x) / length, dz = (b.z - a.z) / length;
    const alongSegment = (distance: number, lateral: number, lift: number, color: Color): void => {
      vertex(
        a.x + dx * distance - dz * lateral,
        a.y + (b.y - a.y) * (distance / length) + lift,
        a.z + dz * distance + dx * lateral,
        color,
      );
    };

    for (const { halfWidth, lift, color } of RIBBON_LAYERS) {
      for (const [end, side] of QUAD) {
        alongSegment(end * length, (2 * side - 1) * halfWidth, lift, color);
      }
    }

    // Keep the last chevron clear of the arrival ring.
    const arrowLength = i === points.length - 1 ? length - ARRIVAL_RADIUS - 0.035 : length;
    if (arrowLength < 0.12) continue;
    const arrows = Math.max(1, Math.round(arrowLength / 0.55));
    const spacing = arrowLength / arrows;
    const scale = Math.min(1, spacing / 0.28);
    for (let j = 0; j < arrows; j++) {
      const center = (j + 0.5) * spacing;
      for (const { size, lift, color } of CHEVRON_LAYERS) {
        for (const index of CHEVRON_TRIANGLES) {
          const [forward, side, fill] = CHEVRON[index];
          alongSegment(center + forward * scale * size, side * scale * size, lift, color ?? fill);
        }
      }
    }
  }

  const end = points[points.length - 1];
  if (end) {
    const segments = 32;
    for (const { inner, outer, lift, color } of ARRIVAL_RINGS) {
      for (let i = 0; i < segments; i++) {
        for (const [step, edge] of QUAD) {
          const angle = (i + step) * 2 * Math.PI / segments;
          const radius = edge ? inner : outer;
          vertex(end.x + Math.cos(angle) * radius, end.y + lift, end.z + Math.sin(angle) * radius, color);
        }
      }
    }
  }
  const geometry = new BufferGeometry()
    .setAttribute('position', new Float32BufferAttribute(positions, 3))
    .setAttribute('color', new Float32BufferAttribute(colors, 3));
  const mesh = new Mesh(geometry, new MeshBasicMaterial({ vertexColors: true, side: DoubleSide, toneMapped: false }));
  mesh.name = 'room-route';
  return mesh;
}
