import { isFloorTriangle, type RoomGeometry } from './geometry.js';

export interface FloorPoint { x: number; z: number }
interface Vertex extends FloorPoint { y: number }

const CELL_SIZE = 0.15;
const CLEARANCE = 0.22;
const MAX_CELLS = 120_000;
const MAX_RASTER_CELLS = 2_500_000;
const EPSILON = 1e-7;
const FLOOR_SAMPLES = [[0.5, 0.5], [0, 0], [1, 0], [0, 1], [1, 1]];
const FULL_FLOOR = (1 << FLOOR_SAMPLES.length) - 1;

export class NavigationGrid {
  readonly floor: Uint8Array;
  readonly heights: Float32Array;
  readonly solid: Uint8Array;
  readonly walkable: Uint8Array;
  readonly size = CELL_SIZE;

  constructor(readonly x: number, readonly z: number, readonly columns: number, readonly rows: number) {
    const length = columns * rows;
    this.floor = new Uint8Array(length);
    this.heights = new Float32Array(length).fill(-Infinity);
    this.solid = new Uint8Array(length);
    this.walkable = new Uint8Array(length);
  }

  cellAt(point: FloorPoint): number {
    return this.index(Math.floor((point.x - this.x) / CELL_SIZE), Math.floor((point.z - this.z) / CELL_SIZE));
  }

  index(column: number, row: number): number {
    return column >= 0 && column < this.columns && row >= 0 && row < this.rows
      ? row * this.columns + column : -1;
  }

  center(cell: number): Vertex {
    return {
      x: this.x + (cell % this.columns + 0.5) * CELL_SIZE,
      y: this.heights[cell],
      z: this.z + (Math.floor(cell / this.columns) + 0.5) * CELL_SIZE,
    };
  }

  hasFloor(cell: number): boolean { return this.floor[cell] === FULL_FLOOR; }
  isOpen(cell: number): boolean { return this.hasFloor(cell) && this.solid[cell] === 0; }

  /** Visit all touched cells, including both flanks of a diagonal corner. */
  trace(from: number, to: number, visit: (cell: number) => boolean): boolean {
    let x = from % this.columns;
    let z = Math.floor(from / this.columns);
    const dx = to % this.columns - x;
    const dz = Math.floor(to / this.columns) - z;
    const nx = Math.abs(dx), nz = Math.abs(dz);
    const sx = Math.sign(dx), sz = Math.sign(dz);
    let ix = 0, iz = 0;
    while (ix < nx || iz < nz) {
      if (!visit(this.index(x, z))) return false;
      const nextX = (1 + 2 * ix) * nz;
      const nextZ = (1 + 2 * iz) * nx;
      if (nextX === nextZ &&
        (!visit(this.index(x + sx, z)) || !visit(this.index(x, z + sz)))) return false;
      if (nextX <= nextZ) { x += sx; ix++; }
      if (nextZ <= nextX) { z += sz; iz++; }
    }
    return visit(to);
  }
}

function cross(a: FloorPoint, b: FloorPoint, x: number, z: number): number {
  return (b.x - a.x) * (z - a.z) - (b.z - a.z) * (x - a.x);
}

function clipHeight(points: Vertex[], height: number, direction: number): Vertex[] {
  const clipped: Vertex[] = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    const keepA = direction * (a.y - height) >= 0;
    const keepB = direction * (b.y - height) >= 0;
    if (keepA) clipped.push(a);
    if (keepA !== keepB) {
      const t = (height - a.y) / (b.y - a.y);
      clipped.push({ x: a.x + t * (b.x - a.x), y: height, z: a.z + t * (b.z - a.z) });
    }
  }
  return clipped;
}

/** X/Z bounding-box overlap is checked by the raster loop. Test polygon edge axes too. */
function overlapsCell(polygon: Vertex[], x: number, z: number): boolean {
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i], b = polygon[(i + 1) % polygon.length];
    const room = (Math.abs(b.x - a.x) + Math.abs(b.z - a.z)) * CELL_SIZE / 2 + EPSILON;
    const cell = cross(a, b, x, z);
    if (polygon.every(p => cross(a, b, p.x, p.z) > cell + room) ||
      polygon.every(p => cross(a, b, p.x, p.z) < cell - room)) return false;
  }
  return true;
}

export function buildNavigationGrid(geometry: RoomGeometry): NavigationGrid | null {
  const vertices: Vertex[] = [];
  const triangles: { points: Vertex[]; floor: boolean }[] = [];
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < geometry.vertices.length; i += 3) {
    vertices.push({ x: geometry.vertices[i], y: geometry.vertices[i + 1], z: geometry.vertices[i + 2] });
  }
  for (let i = 0; i < geometry.indices.length; i += 3) {
    const points = geometry.indices.slice(i, i + 3).map(index => vertices[index]);
    const [a, b, c] = points;
    const floor = isFloorTriangle(a.y, b.y, c.y) && Math.abs(cross(a, b, c.x, c.z)) > EPSILON;
    if (floor) {
      for (const point of points) {
        minX = Math.min(minX, point.x); maxX = Math.max(maxX, point.x);
        minZ = Math.min(minZ, point.z); maxZ = Math.max(maxZ, point.z);
      }
      triangles.push({ points, floor });
    } else {
      // Clip before projection so a slanted mesh above head height does not
      // cast its entire footprint onto otherwise usable floor.
      const obstacle = clipHeight(clipHeight(points, 0.04, 1), 2.15, -1);
      if (obstacle.length) triangles.push({ points: obstacle, floor });
    }
  }
  // Keep a cell for markers exactly on the outer floor edge. Its floor samples
  // are incomplete, so a marker there can only route to an interior approach.
  const columns = Math.floor((maxX - minX) / CELL_SIZE + EPSILON) + 1;
  const rows = Math.floor((maxZ - minZ) / CELL_SIZE + EPSILON) + 1;
  if (!(columns > 0 && rows > 0 && columns * rows <= MAX_CELLS)) return null;
  const grid = new NavigationGrid(minX, minZ, columns, rows);
  let rasterCells = 0;

  for (const { points, floor } of triangles) {
    const xs = points.map(p => p.x - grid.x);
    const zs = points.map(p => p.z - grid.z);
    const left = Math.max(0, Math.floor((Math.min(...xs) - EPSILON) / CELL_SIZE));
    const right = Math.min(columns - 1, Math.floor((Math.max(...xs) + EPSILON) / CELL_SIZE));
    const top = Math.max(0, Math.floor((Math.min(...zs) - EPSILON) / CELL_SIZE));
    const bottom = Math.min(rows - 1, Math.floor((Math.max(...zs) + EPSILON) / CELL_SIZE));
    if (right < left || bottom < top) continue;
    rasterCells += (right - left + 1) * (bottom - top + 1);
    if (rasterCells > MAX_RASTER_CELLS) return null;
    const [a, b, c] = points;
    const area = floor ? cross(a, b, c.x, c.z) : 0;
    for (let row = top; row <= bottom; row++) {
      for (let column = left; column <= right; column++) {
        const cell = grid.index(column, row);
        const x = grid.x + column * CELL_SIZE, z = grid.z + row * CELL_SIZE;
        if (floor) {
          for (const [sample, [dx, dz]] of FLOOR_SAMPLES.entries()) {
            const px = x + dx * CELL_SIZE, pz = z + dz * CELL_SIZE;
            const u = cross(b, c, px, pz) / area;
            const v = cross(c, a, px, pz) / area;
            const w = 1 - u - v;
            if (u < -EPSILON || v < -EPSILON || w < -EPSILON) continue;
            grid.floor[cell] |= 1 << sample;
            if (sample === 0) grid.heights[cell] = Math.max(grid.heights[cell], u * a.y + v * b.y + w * c.y);
          }
        } else if (overlapsCell(points, x + CELL_SIZE / 2, z + CELL_SIZE / 2)) {
          grid.solid[cell] = 1;
        }
      }
    }
  }

  // Measure to the edge of neighboring closed cells (including unknown floor).
  const offsets: number[][] = [];
  const reach = Math.ceil(CLEARANCE / CELL_SIZE);
  for (let dz = -reach; dz <= reach; dz++) {
    for (let dx = -reach; dx <= reach; dx++) {
      const gap = Math.hypot(Math.max(0, Math.abs(dx) - 0.5), Math.max(0, Math.abs(dz) - 0.5)) * CELL_SIZE;
      if (gap <= CLEARANCE) offsets.push([dx, dz]);
    }
  }
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      if (offsets.every(([dx, dz]) => grid.isOpen(grid.index(column + dx, row + dz)))) {
        grid.walkable[grid.index(column, row)] = 1;
      }
    }
  }
  return grid;
}
