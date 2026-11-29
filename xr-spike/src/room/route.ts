import { scannedFloorContains, type RoomGeometry } from './geometry.js';
import { buildNavigationGrid, type FloorPoint, type NavigationGrid } from './navigation-grid.js';

const START_REACH = 0.45;
const DESTINATION_REACH = 0.9;
const ARRIVAL_DISTANCE = 0.3;
const NEIGHBORS = [
  [-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [-1, 1], [1, -1], [1, 1],
];

export type RoutePoint = FloorPoint & { y: number };
export type RouteResult =
  | { status: 'outside-floor' | 'no-path' | 'arrived' }
  | { status: 'walking'; points: RoutePoint[]; meters: number };
export type RoutePlan =
  | { status: 'no-floor' | 'no-destination' }
  | { status: 'ready'; planner: RoomRoute };

interface QueueEntry { cell: number; cost: number }

class MinQueue {
  private readonly entries: QueueEntry[] = [];

  push(entry: QueueEntry): void {
    let index = this.entries.length;
    this.entries.push(entry);
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (this.entries[parent].cost <= entry.cost) break;
      this.entries[index] = this.entries[parent];
      index = parent;
    }
    this.entries[index] = entry;
  }

  pop(): QueueEntry | undefined {
    const first = this.entries[0];
    const tail = this.entries.pop();
    if (!tail || this.entries.length === 0) return first;
    let index = 0;
    while (index * 2 + 1 < this.entries.length) {
      const left = index * 2 + 1, right = left + 1;
      const child = right < this.entries.length && this.entries[right].cost < this.entries[left].cost ? right : left;
      if (tail.cost <= this.entries[child].cost) break;
      this.entries[index] = this.entries[child];
      index = child;
    }
    this.entries[index] = tail;
    return first;
  }
}

function distance(a: FloorPoint, b: FloorPoint): number { return Math.hypot(a.x - b.x, a.z - b.z); }

function nearby(grid: NavigationGrid, cell: number, point: FloorPoint, radius: number): QueueEntry[] {
  const reach = Math.ceil(radius / grid.size);
  const column = cell % grid.columns, row = Math.floor(cell / grid.columns);
  const options: QueueEntry[] = [];
  for (let dz = -reach; dz <= reach; dz++) {
    for (let dx = -reach; dx <= reach; dx++) {
      const candidate = grid.index(column + dx, row + dz);
      if (!grid.walkable[candidate]) continue;
      const gap = distance(point, grid.center(candidate));
      if (gap <= radius) options.push({ cell: candidate, cost: gap });
    }
  }
  return options;
}

export function planRoomRoute(geometry: RoomGeometry, destination: FloorPoint): RoutePlan {
  const grid = buildNavigationGrid(geometry);
  if (!grid) return { status: 'no-floor' };
  const target = grid.cellAt(destination);
  if (target < 0 || (!grid.hasFloor(target) && !scannedFloorContains(geometry, destination.x, destination.z))) {
    return { status: 'no-destination' };
  }
  const goals = grid.walkable[target]
    ? [{ cell: target, cost: 0 }]
    : nearby(grid, target, destination, DESTINATION_REACH).filter(goal => {
      // A marker may sit on furniture. Allow a contiguous obstruction at
      // the marker itself, but never jump a wall on the way to an open marker.
      let reachedOpen = false;
      return grid.trace(target, goal.cell, cell => {
        if (cell === target && !grid.hasFloor(cell)) {
          reachedOpen = !grid.solid[cell];
          return true;
        }
        if (grid.isOpen(cell)) reachedOpen = true;
        return grid.hasFloor(cell) && (!grid.solid[cell] || !reachedOpen);
      });
    });
  if (!goals.length) return { status: 'no-destination' };
  return { status: 'ready', planner: new RoomRoute(grid, goals) };
}

/** A shortest-path tree to the chosen place, reused as the headset moves. */
export class RoomRoute {
  private readonly next: Int32Array;
  private readonly costs: Float64Array;

  constructor(private readonly grid: NavigationGrid, goals: QueueEntry[]) {
    this.next = new Int32Array(grid.walkable.length).fill(-1);
    this.costs = new Float64Array(grid.walkable.length).fill(Infinity);
    const queue = new MinQueue();
    for (const goal of goals) {
      const cost = goal.cost * 2; // Favor approaches close to the marked object.
      this.costs[goal.cell] = cost;
      queue.push({ cell: goal.cell, cost });
    }
    for (let entry = queue.pop(); entry; entry = queue.pop()) {
      const { cell, cost } = entry;
      if (cost !== this.costs[cell]) continue;
      const column = cell % grid.columns, row = Math.floor(cell / grid.columns);
      for (const [dx, dz] of NEIGHBORS) {
        const neighbor = grid.index(column + dx, row + dz);
        if (!grid.walkable[neighbor]) continue;
        if (dx && dz && (!grid.walkable[grid.index(column + dx, row)] ||
          !grid.walkable[grid.index(column, row + dz)])) continue;
        const nextCost = cost + Math.hypot(dx, dz) * grid.size;
        if (nextCost >= this.costs[neighbor]) continue;
        this.costs[neighbor] = nextCost;
        this.next[neighbor] = cell;
        queue.push({ cell: neighbor, cost: nextCost });
      }
    }
  }

  cellAt(position: FloorPoint): number { return this.grid.cellAt(position); }

  from(position: FloorPoint): RouteResult {
    const grid = this.grid;
    const start = grid.cellAt(position);
    if (!grid.isOpen(start)) return { status: 'outside-floor' };
    let first = start;
    if (!grid.walkable[first]) {
      const approaches = nearby(grid, start, grid.center(start), START_REACH)
        .filter(option => this.costs[option.cell] < Infinity && grid.trace(start, option.cell, cell => grid.isOpen(cell)))
        .sort((a, b) => a.cost - b.cost);
      first = approaches[0]?.cell ?? -1;
    }
    if (first < 0 || this.costs[first] === Infinity) return { status: 'no-path' };

    const cells = [first];
    for (let cell = this.next[first]; cell !== -1; cell = this.next[cell]) cells.push(cell);
    const points = [grid.center(first)];
    for (let current = 0; current < cells.length - 1;) {
      // Limit lookahead so winding routes stay cheap to update on the headset.
      let shortcut = Math.min(current + 32, cells.length - 1);
      while (!grid.trace(cells[current], cells[shortcut], cell => Boolean(grid.walkable[cell]))) shortcut--;
      points.push(grid.center(cells[shortcut]));
      current = shortcut;
    }

    let pathLength = 0;
    for (let i = 1; i < points.length; i++) pathLength += distance(points[i - 1], points[i]);
    const meters = distance(position, points[0]) + pathLength;
    if (meters <= ARRIVAL_DISTANCE) {
      return { status: 'arrived' };
    }
    return { status: 'walking', points, meters };
  }
}
