import type {
  Destination,
  MetricCoordinate,
  NavigationAction,
  NavigationMap,
  RouteContract,
} from "../types.js";
import { findDestinationById } from "./destination-resolver.js";
import {
  planRoute,
  type RouteFailureCode,
  type RoutePlan,
} from "./route-planner.js";

export type NavigationStatusCode =
  | "idle"
  | "active"
  | "arrived"
  | "cancelled"
  | "interrupted"
  | "error";

export type NavigationErrorCode =
  | RouteFailureCode
  | "INVALID_ACTION"
  | "INVALID_POSITION"
  | "NO_ACTIVE_DESTINATION";

export interface NavigationError {
  code: NavigationErrorCode;
  message: string;
}

export interface NavigationState {
  status: NavigationStatusCode;
  position: MetricCoordinate | null;
  destination: Destination | null;
  route: RouteContract | null;
  lastError?: NavigationError;
  synthetic: boolean;
  revision: number;
}

export type NavigationActionResult =
  | {
      ok: true;
      kind: "set" | "recalculate" | "cancel";
      destination: Destination | null;
      route: RouteContract | null;
      state: NavigationState;
    }
  | {
      ok: false;
      kind: "set" | "recalculate" | "cancel";
      code: NavigationErrorCode;
      message: string;
      state: NavigationState;
    };

export interface NavigationServiceOptions {
  map: NavigationMap;
  now?: () => Date;
  position?: MetricCoordinate | null;
}

function cloneCoordinate(
  position: MetricCoordinate | null,
): MetricCoordinate | null {
  return position === null ? null : { x: position.x, z: position.z };
}

function cloneDestination(destination: Destination | null): Destination | null {
  return destination === null
    ? null
    : { ...destination, aliases: [...destination.aliases] };
}

function cloneRoute(route: RouteContract | null): RouteContract | null {
  if (route === null) {
    return null;
  }
  return {
    ...route,
    points: route.points.map((point) => ({ ...point })),
    segments: [...route.segments],
    sources: route.sources.map((source) => ({ ...source })),
  };
}

function finiteCoordinate(position: MetricCoordinate | null): boolean {
  return (
    position !== null &&
    Number.isFinite(position.x) &&
    Number.isFinite(position.z)
  );
}

export class NavigationService {
  private readonly map: NavigationMap;
  private readonly now: () => Date;
  private readonly listeners = new Set<(state: NavigationState) => void>();
  private state: NavigationState;
  private readonly synthetic: boolean;

  constructor(options: NavigationServiceOptions) {
    this.map = options.map;
    this.now = options.now ?? (() => new Date());
    this.synthetic =
      options.map.geometryStatus === "illustrative" ||
      options.map.sources.some((source) => source.synthetic);
    this.state = {
      status: "idle",
      position: cloneCoordinate(options.position ?? null),
      destination: null,
      route: null,
      synthetic: this.synthetic,
      revision: 0,
    };
  }

  getMap(): NavigationMap {
    return this.map;
  }

  getState(): NavigationState {
    return {
      ...this.state,
      position: cloneCoordinate(this.state.position),
      destination: cloneDestination(this.state.destination),
      route: cloneRoute(this.state.route),
      lastError:
        this.state.lastError === undefined
          ? undefined
          : { ...this.state.lastError },
    };
  }

  subscribe(listener: (state: NavigationState) => void): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => {
      this.listeners.delete(listener);
    };
  }

  setPosition(position: MetricCoordinate | null): NavigationState {
    if (position !== null && !finiteCoordinate(position)) {
      this.commit({
        ...this.state,
        lastError: {
          code: "INVALID_POSITION",
          message: "The current calibrated position is not usable for routing.",
        },
      });
      return this.getState();
    }

    const nextStatus =
      this.state.route === null
        ? this.state.status
        : position === null
          ? "interrupted"
          : "active";
    this.commit({
      ...this.state,
      position: cloneCoordinate(position),
      status: nextStatus,
      lastError: undefined,
    });
    return this.getState();
  }

  setDestination(destinationId: string): NavigationActionResult {
    return this.planDestination(destinationId, "set");
  }

  recalculate(): NavigationActionResult {
    if (this.state.destination === null) {
      return this.fail("recalculate", "NO_ACTIVE_DESTINATION", "There is no active destination to recalculate.");
    }
    return this.planDestination(this.state.destination.id, "recalculate");
  }

  cancelRoute(): NavigationActionResult {
    const next = this.commit({
      ...this.state,
      status: "cancelled",
      destination: null,
      route: null,
      lastError: undefined,
    });
    return {
      ok: true,
      kind: "cancel",
      destination: null,
      route: null,
      state: next,
    };
  }

  applyAction(action: NavigationAction): NavigationActionResult {
    if (!this.isValidAction(action)) {
      return this.fail(
        "set",
        "INVALID_ACTION",
        "The assistant returned an unsupported navigation action.",
      );
    }
    if (action.type === "STOP_NAVIGATION") {
      return this.cancelRoute();
    }
    return this.setDestination(action.destinationId);
  }

  private isValidAction(action: unknown): action is NavigationAction {
    if (typeof action !== "object" || action === null) {
      return false;
    }
    const candidate = action as Record<string, unknown>;
    if (candidate.type === "STOP_NAVIGATION") {
      return Object.keys(candidate).length === 1;
    }
    return (
      candidate.type === "START_NAVIGATION" &&
      typeof candidate.destinationId === "string" &&
      Object.keys(candidate).length === 2
    );
  }

  private planDestination(
    destinationId: string,
    kind: "set" | "recalculate",
  ): NavigationActionResult {
    const destination = findDestinationById(this.map, destinationId);
    if (destination === undefined) {
      return this.fail(
        kind,
        "DESTINATION_NOT_FOUND",
        "The destination is not present in the active map.",
      );
    }

    if (this.state.position === null) {
      return this.fail(
        kind,
        "POSITION_REQUIRED",
        "A current calibrated position is required to build a route.",
      );
    }

    const now = this.now().toISOString();
    const plan: RoutePlan = planRoute(
      this.map,
      this.state.position,
      destination.id,
      now,
    );
    if (!plan.ok) {
      if (plan.code === "ALREADY_AT_DESTINATION") {
        const next = this.commit({
          ...this.state,
          status: "arrived",
          destination: cloneDestination(destination),
          route: null,
          lastError: undefined,
        });
        return {
          ok: true,
          kind,
          destination: cloneDestination(destination),
          route: null,
          state: next,
        };
      }
      return this.fail(kind, plan.code, plan.message);
    }

    const activeRoute: RouteContract = {
      ...plan.route,
      state: "active",
      updatedAt: now,
    };
    const next = this.commit({
      ...this.state,
      status: "active",
      destination: cloneDestination(destination),
      route: activeRoute,
      lastError: undefined,
    });
    return {
      ok: true,
      kind,
      destination: cloneDestination(destination),
      route: cloneRoute(activeRoute),
      state: next,
    };
  }

  private fail(
    kind: "set" | "recalculate" | "cancel",
    code: NavigationErrorCode,
    message: string,
  ): NavigationActionResult {
    const hasRoute = this.state.route !== null;
    const next = this.commit({
      ...this.state,
      status: hasRoute ? this.state.status : "error",
      lastError: { code, message },
    });
    return {
      ok: false,
      kind,
      code,
      message,
      state: next,
    };
  }

  private commit(next: NavigationState): NavigationState {
    this.state = {
      ...next,
      synthetic: this.synthetic,
      revision: this.state.revision + 1,
    };
    const snapshot = this.getState();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
    return snapshot;
  }
}
