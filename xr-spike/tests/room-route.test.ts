import { expect, it } from 'vitest';
import type { RoomGeometry } from '../src/room/geometry.js';
import { planRoomRoute, type RoutePoint } from '../src/room/route.js';

type Vertex = [number, number, number];
type Quad = [Vertex, Vertex, Vertex, Vertex];

function geometry(...quads: Quad[]): RoomGeometry {
  return {
    vertices: quads.flat(2),
    indices: quads.flatMap((_, index) => [0, 1, 2, 0, 2, 3].map(vertex => vertex + 4 * index)),
    surfaces: quads.length,
  };
}

function slab(x1: number, z1: number, x2: number, z2: number, y = 0): Quad {
  return [[x1, y, z1], [x2, y, z1], [x2, y, z2], [x1, y, z2]];
}

function wall(x: number, z1: number, z2: number): Quad {
  return [[x, 0, z1], [x, 2.4, z1], [x, 2.4, z2], [x, 0, z2]];
}

function ready(scan: RoomGeometry, goal: { x: number; z: number }) {
  const plan = planRoomRoute(scan, goal);
  if (plan.status !== 'ready') throw new Error(`Expected a route plan, received ${plan.status}`);
  return plan.planner;
}

function everySegment(points: RoutePoint[], check: (x: number, z: number) => void): void {
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const steps = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.025);
    for (let j = 0; j <= steps; j++) check(a.x + (b.x - a.x) * j / steps, a.z + (b.z - a.z) * j / steps);
  }
}

it('reroutes around the end of a vertical wall and keeps every shortcut out of its clearance', () => {
  const planner = ready(geometry(slab(0, 0, 6, 5), wall(3, 0, 3.25)), { x: 5, z: 1 });
  const route = planner.from({ x: 1, z: 1 });
  if (route.status !== 'walking') throw new Error('Expected a detour');
  expect(route.meters).toBeGreaterThan(6);
  expect(route.points[0].x).toBeLessThan(3);
  expect(route.points.at(-1)!.x).toBeGreaterThan(3);
  everySegment(route.points, (x, z) => {
    const wallDistance = Math.hypot(x - 3, Math.max(0, z - 3.25));
    expect(wallDistance).toBeGreaterThan(0.2);
  });
  const afterTurn = planner.from({ x: 4, z: 3.75 });
  expect(afterTurn.status === 'walking' && afterTurn.meters).toBeLessThan(route.meters);
  expect(planner.from({ x: 5.02, z: 1.02 })).toEqual({ status: 'arrived' });
});

it('keeps a destination on the other side of a wall even when a nearby cell is on the start side', () => {
  const planner = ready(geometry(slab(0, 0, 6, 5), wall(3, 0, 5)), { x: 3.19, z: 2.3 });
  expect(planner.from({ x: 2, z: 2.3 })).toEqual({ status: 'no-path' });
  expect(planner.from({ x: 4, z: 2.3 }).status).toBe('walking');
});

it('leaves furniture out of the route and ends at an approachable floor point beside a marked table', () => {
  const table = slab(2.25, 1.8, 3.15, 2.7, 0.8);
  const goal = { x: 2.7, z: 2.25 };
  const planner = ready(geometry(slab(0, 0, 6, 5, 0.08), table), goal);
  const route = planner.from({ x: 1, z: 2.25 });
  if (route.status !== 'walking') throw new Error('Expected a tabletop approach');
  const end = route.points.at(-1)!;
  expect(end.x).toBeLessThan(2.05);
  expect(end.y).toBeCloseTo(0.08);
  expect(Math.hypot(end.x - goal.x, end.z - goal.z)).toBeLessThan(0.9);
  expect(planner.from(end)).toEqual({ status: 'arrived' });
});

it('recognizes a usable doorway, but rejects narrow openings and gaps in the scanned floor', () => {
  const floor = slab(0, 0, 6, 5);
  const start = { x: 1, z: 1 }, goal = { x: 5, z: 1 };
  const wide = ready(geometry(floor, wall(3, 0, 1.6), wall(3, 2.8, 5)), goal);
  expect(wide.from(start).status).toBe('walking');
  const narrow = ready(geometry(floor, wall(3, 0, 1.9), wall(3, 2.2, 5)), goal);
  expect(narrow.from(start)).toEqual({ status: 'no-path' });
  const gap = ready(geometry(slab(0, 0, 2.85, 5), slab(3.15, 0, 6, 5)), goal);
  expect(gap.from(start)).toEqual({ status: 'no-path' });
  expect(gap.from({ x: 3, z: 2 })).toEqual({ status: 'outside-floor' });
});

it('ignores overhead geometry and reports scans or marks without floor coverage', () => {
  const overhead = slab(0, 0, 6, 5, 2.5);
  const goal = { x: 5, z: 1 };
  expect(planRoomRoute(geometry(overhead), goal)).toEqual({ status: 'no-floor' });
  expect(planRoomRoute(geometry(slab(0, 0, 6, 5)), { x: 8, z: 1 })).toEqual({ status: 'no-destination' });
  const route = ready(geometry(slab(0, 0, 6, 5), overhead), goal).from({ x: 1, z: 1 });
  expect(route.status === 'walking' && route.meters).toBeCloseTo(4, 0);
});

it('approaches a marker on the floor perimeter from inside the room', () => {
  const planner = ready(geometry(slab(0, 0, 6, 5), wall(6, 0, 5)), { x: 6, z: 2 });
  const route = planner.from({ x: 3, z: 2 });
  if (route.status !== 'walking') throw new Error('Expected a route to the perimeter');
  expect(route.points.at(-1)!.x).toBeGreaterThan(5);
  expect(route.points.at(-1)!.x).toBeLessThan(5.8);
});
