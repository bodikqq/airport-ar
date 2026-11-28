import type { ContractIssue } from "./validation-types.js";
import type { NavigationMap } from "./types.js";

export const EDGE_LENGTH_TOLERANCE_METERS = 0.05;

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function addDuplicateIssues(
  values: Array<{ id: string }>,
  path: string,
  label: string,
  issues: ContractIssue[],
): void {
  const seen = new Set<string>();
  values.forEach((value, index) => {
    if (seen.has(value.id)) {
      issues.push({
        path: `${path}[${index}].id`,
        code: "DUPLICATE_ID",
        message: `Duplicate ${label} ID "${value.id}".`,
      });
    }
    seen.add(value.id);
  });
}

export function findMapSemanticIssues(map: NavigationMap): ContractIssue[] {
  const issues: ContractIssue[] = [];
  const nodeIds = new Set(map.nodes.map((node) => node.id));
  const nodesById = new Map(map.nodes.map((node) => [node.id, node]));

  addDuplicateIssues(map.nodes, "$.nodes", "node", issues);
  addDuplicateIssues(map.edges, "$.edges", "edge", issues);
  addDuplicateIssues(map.destinations, "$.destinations", "destination", issues);
  addDuplicateIssues(map.sources, "$.sources", "source", issues);

  map.nodes.forEach((node, index) => {
    if (!finite(node.x) || !finite(node.z)) {
      issues.push({
        path: `$.nodes[${index}]`,
        code: "NON_FINITE_COORDINATE",
        message: `Node "${node.id}" must have finite x/z coordinates.`,
      });
    }
  });

  map.edges.forEach((edge, index) => {
    if (!finite(edge.lengthMeters) || edge.lengthMeters <= 0) {
      issues.push({
        path: `$.edges[${index}].lengthMeters`,
        code: "INVALID_EDGE_LENGTH",
        message: `Edge "${edge.id}" must have a finite length greater than zero.`,
      });
    }
    if (edge.from === edge.to) {
      issues.push({
        path: `$.edges[${index}]`,
        code: "SELF_LOOP",
        message: `Edge "${edge.id}" must connect two different nodes.`,
      });
    }
    if (!nodeIds.has(edge.from)) {
      issues.push({
        path: `$.edges[${index}].from`,
        code: "DANGLING_EDGE_REFERENCE",
        message: `Edge "${edge.id}" references unknown node "${edge.from}".`,
      });
    }
    if (!nodeIds.has(edge.to)) {
      issues.push({
        path: `$.edges[${index}].to`,
        code: "DANGLING_EDGE_REFERENCE",
        message: `Edge "${edge.id}" references unknown node "${edge.to}".`,
      });
    }

    const start = nodesById.get(edge.from);
    const end = nodesById.get(edge.to);
    if (
      start !== undefined &&
      end !== undefined &&
      edge.from !== edge.to &&
      finite(start.x) &&
      finite(start.z) &&
      finite(end.x) &&
      finite(end.z)
    ) {
      const geometricLength = Math.hypot(end.x - start.x, end.z - start.z);
      if (geometricLength <= EDGE_LENGTH_TOLERANCE_METERS) {
        issues.push({
          path: `$.edges[${index}]`,
          code: "ZERO_LENGTH_GEOMETRY",
          message: `Edge "${edge.id}" connects distinct nodes at effectively the same x/z position.`,
        });
      } else if (
        finite(edge.lengthMeters) &&
        Math.abs(edge.lengthMeters - geometricLength) >
          EDGE_LENGTH_TOLERANCE_METERS
      ) {
        issues.push({
          path: `$.edges[${index}].lengthMeters`,
          code: "EDGE_LENGTH_MISMATCH",
          message: `Edge "${edge.id}" lengthMeters must match the endpoint distance within ${EDGE_LENGTH_TOLERANCE_METERS} m.`,
        });
      }
    }
  });

  map.destinations.forEach((destination, index) => {
    if (!nodeIds.has(destination.nodeId)) {
      issues.push({
        path: `$.destinations[${index}].nodeId`,
        code: "DANGLING_DESTINATION_REFERENCE",
        message: `Destination "${destination.id}" references unknown node "${destination.nodeId}".`,
      });
    }
  });

  if (map.nodes.length > 0) {
    // This is intentionally weak connectivity over open edges. Directed
    // reachability is deferred to issue #6.
    const adjacency = new Map<string, Set<string>>(
      map.nodes.map((node) => [node.id, new Set<string>()]),
    );
    map.edges
      .filter((edge) => edge.closed !== true)
      .forEach((edge) => {
        adjacency.get(edge.from)?.add(edge.to);
        adjacency.get(edge.to)?.add(edge.from);
      });

    const visited = new Set<string>();
    const queue = [map.nodes[0].id];
    while (queue.length > 0) {
      const current = queue.shift();
      if (current === undefined || visited.has(current)) {
        continue;
      }
      visited.add(current);
      adjacency.get(current)?.forEach((neighbor) => {
        if (!visited.has(neighbor)) {
          queue.push(neighbor);
        }
      });
    }

    if (visited.size !== map.nodes.length) {
      const unreachable = map.nodes
        .filter((node) => !visited.has(node.id))
        .map((node) => node.id);
      issues.push({
        path: "$.edges",
        code: "DISCONNECTED_GRAPH",
        message: `Open graph edges do not connect every node. Unreachable: ${unreachable.join(", ")}.`,
      });
    }
  }

  const aliases = new Map<string, string>();
  map.destinations.forEach((destination, index) => {
    destination.aliases.forEach((alias, aliasIndex) => {
      const normalized = alias.trim().toLowerCase();
      const owner = aliases.get(normalized);
      if (owner !== undefined && owner !== destination.id) {
        issues.push({
          path: `$.destinations[${index}].aliases[${aliasIndex}]`,
          code: "AMBIGUOUS_ALIAS",
          message: `Alias "${alias}" is shared by destinations "${owner}" and "${destination.id}".`,
        });
      }
      aliases.set(normalized, destination.id);
    });
  });

  return issues;
}
