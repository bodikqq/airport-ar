import type {
  Destination,
  MetricCoordinate,
  NavigationMap,
  RouteContract,
  SourceMetadata,
} from "../types.js";
import { CONTRACT_VERSION } from "../types.js";
import { findDestinationById } from "./destination-resolver.js";

export const WALKING_SPEED_METERS_PER_SECOND = 1.4;

export type RouteFailureCode =
  | "MAP_UNAVAILABLE"
  | "DESTINATION_NOT_FOUND"
  | "DESTINATION_NODE_NOT_FOUND"
  | "POSITION_REQUIRED"
  | "INVALID_POSITION"
  | "NO_PATH"
  | "ALREADY_AT_DESTINATION";

export type RoutePlan =
  | { ok: true; route: RouteContract }
  | { ok: false; code: RouteFailureCode; message: string };

function finite(value: number): boolean {
  return Number.isFinite(value);
}

function validPosition(position: MetricCoordinate | null | undefined): boolean {
  return (
    position !== null &&
    position !== undefined &&
    finite(position.x) &&
    finite(position.z)
  );
}

function distance(a: MetricCoordinate, b: MetricCoordinate): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

export function routeSourceMetadata(
  map: NavigationMap,
  now: string,
): SourceMetadata {
  const mapIsSynthetic =
    map.geometryStatus === "illustrative" ||
    map.sources.some((source) => source.synthetic);
  return {
    id: "src-computed-route",
    type: "computed",
    label: mapIsSynthetic
      ? "Computed route on illustrative demo graph"
      : "Computed walking route",
    synthetic: mapIsSynthetic,
    retrievedAt: now,
    updatedAt: now,
    notes: mapIsSynthetic
      ? "Synthetic demo graph. This is not a physically verified terminal route."
      : "Computed from the active map; physical verification is tracked separately.",
  };
}

export function planRoute(
  map: NavigationMap,
  position: MetricCoordinate | null | undefined,
  destinationId: string,
  now: string = new Date().toISOString(),
): RoutePlan {
  if (!Array.isArray(map.nodes) || map.nodes.length === 0) {
    return {
      ok: false,
      code: "MAP_UNAVAILABLE",
      message: "The active map has no walkable graph.",
    };
  }

  const destination = findDestinationById(map, destinationId);
  if (destination === undefined) {
    return {
      ok: false,
      code: "DESTINATION_NOT_FOUND",
      message: "The destination is not present in the active map.",
    };
  }

  const destinationNode = map.nodes.find(
    (node) => node.id === destination.nodeId,
  );
  if (destinationNode === undefined) {
    return {
      ok: false,
      code: "DESTINATION_NODE_NOT_FOUND",
      message: "The destination has no graph node in the active map.",
    };
  }

  if (position === null || position === undefined) {
    return {
      ok: false,
      code: "POSITION_REQUIRED",
      message: "A current calibrated position is required to build a route.",
    };
  }
  if (!validPosition(position)) {
    return {
      ok: false,
      code: "INVALID_POSITION",
      message: "The current calibrated position is not usable for routing.",
    };
  }

  const nodesById = new Map(map.nodes.map((node) => [node.id, node]));
  const adjacency = new Map<
    string,
    Array<{ to: string; edgeId: string; cost: number }>
  >(map.nodes.map((node) => [node.id, []]));

  for (const edge of map.edges) {
    if (edge.closed === true) {
      continue;
    }
    if (!nodesById.has(edge.from) || !nodesById.has(edge.to)) {
      continue;
    }
    adjacency.get(edge.from)?.push({
      to: edge.to,
      edgeId: edge.id,
      cost: edge.lengthMeters,
    });
    if (edge.bidirectional !== false) {
      adjacency.get(edge.to)?.push({
        to: edge.from,
        edgeId: edge.id,
        cost: edge.lengthMeters,
      });
    }
  }

  let startNode = map.nodes[0];
  let approachDistance = distance(position, startNode);
  for (const node of map.nodes.slice(1)) {
    const candidate = distance(position, node);
    if (candidate < approachDistance) {
      startNode = node;
      approachDistance = candidate;
    }
  }

  const costs = new Map<string, number>(
    map.nodes.map((node) => [node.id, Number.POSITIVE_INFINITY]),
  );
  const previous = new Map<
    string,
    { nodeId: string; edgeId: string } | undefined
  >();
  costs.set(startNode.id, 0);
  const queue: Array<{ nodeId: string; cost: number }> = [
    { nodeId: startNode.id, cost: 0 },
  ];

  while (queue.length > 0) {
    queue.sort((a, b) => a.cost - b.cost);
    const current = queue.shift();
    if (current === undefined) {
      break;
    }
    if (current.cost !== costs.get(current.nodeId)) {
      continue;
    }
    if (current.nodeId === destination.nodeId) {
      break;
    }
    for (const neighbor of adjacency.get(current.nodeId) ?? []) {
      const nextCost = current.cost + neighbor.cost;
      if (nextCost >= (costs.get(neighbor.to) ?? Number.POSITIVE_INFINITY)) {
        continue;
      }
      costs.set(neighbor.to, nextCost);
      previous.set(neighbor.to, {
        nodeId: current.nodeId,
        edgeId: neighbor.edgeId,
      });
      queue.push({ nodeId: neighbor.to, cost: nextCost });
    }
  }

  if (!Number.isFinite(costs.get(destination.nodeId))) {
    return {
      ok: false,
      code: "NO_PATH",
      message: "No open walkable path connects the current position to the destination.",
    };
  }

  const nodePath: string[] = [];
  const segments: string[] = [];
  for (
    let nodeId: string | undefined = destination.nodeId;
    nodeId !== undefined;
    nodeId = previous.get(nodeId)?.nodeId
  ) {
    nodePath.push(nodeId);
    const step = previous.get(nodeId);
    if (step !== undefined) {
      segments.push(step.edgeId);
    }
  }
  nodePath.reverse();
  segments.reverse();

  if (segments.length === 0) {
    return {
      ok: false,
      code: "ALREADY_AT_DESTINATION",
      message: "The current position is already at the destination.",
    };
  }

  const points: MetricCoordinate[] = [{ x: position.x, z: position.z }];
  for (const nodeId of nodePath) {
    const node = nodesById.get(nodeId);
    if (node === undefined) {
      continue;
    }
    const last = points[points.length - 1];
    if (last === undefined || distance(last, node) > 1e-6) {
      points.push({ x: node.x, z: node.z });
    }
  }

  let pathDistance = approachDistance;
  for (let index = 1; index < points.length; index += 1) {
    const before = points[index - 1];
    const after = points[index];
    if (before !== undefined && after !== undefined) {
      pathDistance += distance(before, after);
    }
  }

  const stamp = now
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const routeId = `route-${destination.id}-${stamp}`.slice(0, 64);
  const route: RouteContract = {
    schemaVersion: CONTRACT_VERSION,
    id: routeId,
    destinationId: destination.id,
    floorId: map.floorId,
    state: "planned",
    points,
    segments,
    estimatedDistanceMeters: Math.round(pathDistance * 10) / 10,
    estimatedDurationSeconds: Math.max(
      1,
      Math.round(pathDistance / WALKING_SPEED_METERS_PER_SECOND),
    ),
    createdAt: now,
    updatedAt: now,
    sources: [routeSourceMetadata(map, now)],
  };

  return { ok: true, route };
}

export function destinationForRoute(
  map: NavigationMap,
  destinationId: string,
): Destination | undefined {
  return findDestinationById(map, destinationId);
}
