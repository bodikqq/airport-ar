import { BufferGeometry, DoubleSide, Float32BufferAttribute, Mesh, MeshBasicMaterial } from 'three';
import type { RoutePoint } from './route.js';

export function createRouteOverlay(points: RoutePoint[]): Mesh<BufferGeometry, MeshBasicMaterial> {
  const positions: number[] = [];
  const colors: number[] = [];
  const pathColor = [0.02, 0.65, 1];
  const arrowColor = [0.85, 1, 1];
  const vertex = (x: number, y: number, z: number, color: number[]): void => {
    positions.push(x, y + 0.035, z);
    colors.push(...color);
  };

  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    const dx = (b.x - a.x) / length, dz = (b.z - a.z) / length;
    const width = 0.043;
    for (const [point, side] of [[a, -1], [a, 1], [b, -1], [b, -1], [a, 1], [b, 1]] as const) {
      vertex(point.x - dz * width * side, point.y, point.z + dx * width * side, pathColor);
    }
    const arrows = Math.max(1, Math.round(length / 0.55));
    for (let j = 0; j < arrows; j++) {
      const t = (j + 0.5) / arrows;
      const x = a.x + (b.x - a.x) * t, z = a.z + (b.z - a.z) * t;
      const y = a.y + (b.y - a.y) * t + 0.007;
      const tip = Math.min(0.09, length / 2);
      vertex(x + dx * tip, y, z + dz * tip, arrowColor);
      vertex(x - dx * tip - dz * 0.09, y, z - dz * tip + dx * 0.09, arrowColor);
      vertex(x - dx * tip + dz * 0.09, y, z - dz * tip - dx * 0.09, arrowColor);
    }
  }

  const end = points[points.length - 1];
  for (let i = 0; i < 24; i++) {
    const a = i * Math.PI / 12, b = (i + 1) * Math.PI / 12;
    for (const [angle, radius] of [[a, 0.13], [a, 0.09], [b, 0.13], [b, 0.13], [a, 0.09], [b, 0.09]]) {
      vertex(end.x + Math.cos(angle) * radius, end.y + 0.01, end.z + Math.sin(angle) * radius, arrowColor);
    }
  }
  const geometry = new BufferGeometry()
    .setAttribute('position', new Float32BufferAttribute(positions, 3))
    .setAttribute('color', new Float32BufferAttribute(colors, 3));
  const mesh = new Mesh(geometry, new MeshBasicMaterial({ vertexColors: true, side: DoubleSide }));
  mesh.name = 'room-route';
  return mesh;
}
