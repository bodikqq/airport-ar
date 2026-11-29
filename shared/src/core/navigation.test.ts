import { describe, expect, it } from "vitest";

import mapFixture from "../../fixtures/v1/demo-map.json";
import { validateRoute } from "../index.js";
import type {
  ChatResponse,
  NavigationAction,
  NavigationMap,
} from "../types.js";
import {
  AssistantService,
  type ChatTransport,
} from "./assistant-service.js";
import {
  resolveDestination,
  canonicalizePlaceText,
} from "./destination-resolver.js";
import { NavigationService } from "./navigation-service.js";
import { planRoute } from "./route-planner.js";
import { detectLanguage } from "./text.js";

const NOW = new Date("2026-11-29T10:00:00Z");

function cloneMap(): NavigationMap {
  return JSON.parse(JSON.stringify(mapFixture)) as NavigationMap;
}

function createNavigation(
  options: { position?: { x: number; z: number } | null; map?: NavigationMap } = {},
): NavigationService {
  return new NavigationService({
    map: options.map ?? cloneMap(),
    position:
      options.position === undefined ? { x: 0.2, z: 0.4 } : options.position,
    now: () => NOW,
  });
}

function chatResponse(
  action: NavigationAction | undefined,
  message = "Navigation target updated.",
): ChatResponse {
  return {
    id: "chat-core-test",
    contractVersion: "1.0.0",
    mode: "live",
    message,
    actions: action === undefined ? [] : [action],
    sources: cloneMap().sources,
    createdAt: "2026-11-29T10:00:00Z",
  };
}

describe("destination resolution", () => {
  it("resolves stable IDs from English and Slovak phrases", () => {
    const map = cloneMap();

    expect(resolveDestination(map, "Change my route to Gate 2")).toMatchObject({
      status: "unique",
      destination: { id: "gate-a2" },
    });
    expect(resolveDestination(map, "Zmeň mi trasu na bránu 2")).toMatchObject({
      status: "unique",
      destination: { id: "gate-a2" },
    });
    expect(resolveDestination(map, "Kde je toaleta?")).toMatchObject({
      status: "unique",
      destination: { id: "restroom" },
    });
    expect(canonicalizePlaceText("brána 2")).toBe("gate 2");
  });

  it("reports ambiguity instead of picking a gate", () => {
    const result = resolveDestination(cloneMap(), "Take me to the gate");
    expect(result.status).toBe("ambiguous");
    if (result.status === "ambiguous") {
      expect(result.candidates.map((destination) => destination.id).sort()).toEqual([
        "gate-a1",
        "gate-a2",
      ]);
    }
  });

  it("returns none for a place outside the active map", () => {
    expect(resolveDestination(cloneMap(), "Take me to Gate 9")).toEqual({
      status: "none",
    });
  });

  it("detects supported reply languages", () => {
    expect(detectLanguage("Where is Gate 2?")).toBe("en");
    expect(detectLanguage("Kde je brána 2?")).toBe("sk");
  });
});

describe("graph route planning", () => {
  it("plans a valid synthetic route by stable destination ID", () => {
    const result = planRoute(
      cloneMap(),
      { x: 0.2, z: 0.4 },
      "gate-a2",
      NOW.toISOString(),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.route.destinationId).toBe("gate-a2");
    expect(result.route.points.length).toBeGreaterThanOrEqual(2);
    expect(result.route.segments.length).toBeGreaterThan(0);
    expect(result.route.sources[0].synthetic).toBe(true);
    expect(validateRoute(result.route).valid).toBe(true);
  });

  it("returns structured failures for unknown places and missing positions", () => {
    expect(planRoute(cloneMap(), { x: 0, z: 0 }, "gate-9")).toMatchObject({
      ok: false,
      code: "DESTINATION_NOT_FOUND",
    });
    expect(planRoute(cloneMap(), null, "gate-a1")).toMatchObject({
      ok: false,
      code: "POSITION_REQUIRED",
    });
  });
});

describe("navigation session state", () => {
  it("changes the active target by replacing the old route", () => {
    const navigation = createNavigation();
    const first = navigation.setDestination("gate-a1");
    expect(first.ok).toBe(true);
    const firstRouteId = navigation.getState().route?.id;

    const second = navigation.setDestination("gate-a2");
    expect(second.ok).toBe(true);
    const state = navigation.getState();
    expect(state.destination?.id).toBe("gate-a2");
    expect(state.route?.destinationId).toBe("gate-a2");
    expect(state.route?.id).not.toBe(firstRouteId);
    expect(state.status).toBe("active");
  });

  it("keeps the previous route when a target is unknown", () => {
    const navigation = createNavigation();
    navigation.setDestination("gate-a1");
    const before = navigation.getState();

    const result = navigation.setDestination("gate-9");
    expect(result.ok).toBe(false);
    const after = navigation.getState();
    expect(after.destination?.id).toBe("gate-a1");
    expect(after.route?.id).toBe(before.route?.id);
    expect(after.lastError?.code).toBe("DESTINATION_NOT_FOUND");
    expect(after.status).toBe("active");
  });

  it("requires an actual position before building a route", () => {
    const navigation = createNavigation({ position: null });
    const result = navigation.setDestination("gate-a1");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("POSITION_REQUIRED");
    }
    expect(navigation.getState().route).toBeNull();
  });

  it("keeps the previous route when recalculation has no path", () => {
    const map = cloneMap();
    const navigation = createNavigation({ map });
    navigation.setDestination("gate-a1");
    const before = navigation.getState();
    const edge = map.edges.find((candidate) => candidate.id === "edge-help-gate-a2");
    if (edge !== undefined) {
      edge.closed = true;
    }

    const result = navigation.setDestination("gate-a2");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NO_PATH");
    }
    const after = navigation.getState();
    expect(after.destination?.id).toBe("gate-a1");
    expect(after.route?.id).toBe(before.route?.id);
  });

  it("recalculates from the current position and preserves the target", () => {
    const navigation = createNavigation();
    navigation.setDestination("gate-a1");
    const firstStart = navigation.getState().route?.points[0];
    navigation.setPosition({ x: 12, z: 8 });

    const result = navigation.recalculate();

    expect(result.ok).toBe(true);
    expect(navigation.getState().destination?.id).toBe("gate-a1");
    expect(navigation.getState().route?.points[0]).not.toEqual(firstStart);
    expect(navigation.getState().route?.points[0]).toEqual({ x: 12, z: 8 });
  });

  it("keeps the old route when recalculation lacks a position", () => {
    const navigation = createNavigation();
    navigation.setDestination("gate-a1");
    const before = navigation.getState();
    navigation.setPosition(null);

    const result = navigation.recalculate();

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("POSITION_REQUIRED");
    }
    expect(navigation.getState().route?.id).toBe(before.route?.id);
  });

  it("cancels the active route and clears the target", () => {
    const navigation = createNavigation();
    navigation.setDestination("gate-a2");
    const result = navigation.cancelRoute();
    expect(result.ok).toBe(true);
    const state = navigation.getState();
    expect(state.status).toBe("cancelled");
    expect(state.destination).toBeNull();
    expect(state.route).toBeNull();
  });
});

describe("assistant service", () => {
  it("uses the same path for text and recognized voice", async () => {
    const requests: string[] = [];
    const transport: ChatTransport = async (request) => {
      requests.push(request.message);
      return request.message.includes("Gate A2")
        ? chatResponse({ type: "START_NAVIGATION", destinationId: "gate-a2" })
        : chatResponse(
            { type: "START_NAVIGATION", destinationId: "gate-a1" },
          );
    };
    const navigation = createNavigation();
    const assistant = new AssistantService({ transport, navigation });

    await assistant.sendMessage("Take me to Gate A1");
    await assistant.sendVoiceTranscript("Change my route to Gate A2");

    expect(requests).toEqual([
      "Take me to Gate A1",
      "Change my route to Gate A2",
    ]);
    expect(navigation.getState().destination?.id).toBe("gate-a2");
  });

  it("does not let a late response overwrite a newer target", async () => {
    const resolvers: Array<(response: ChatResponse) => void> = [];
    const transport: ChatTransport = () =>
      new Promise<ChatResponse>((resolve) => {
        resolvers.push(resolve);
      });
    const navigation = createNavigation();
    const assistant = new AssistantService({ transport, navigation });

    const first = assistant.sendMessage("Take me to Gate A1");
    const second = assistant.sendMessage("Change my route to Gate A2");

    resolvers[1]?.(chatResponse({
      type: "START_NAVIGATION",
      destinationId: "gate-a2",
    }));
    const secondTurn = await second;
    expect(secondTurn.stale).toBe(false);
    expect(navigation.getState().destination?.id).toBe("gate-a2");

    resolvers[0]?.(chatResponse({
      type: "START_NAVIGATION",
      destinationId: "gate-a1",
    }));
    const firstTurn = await first;
    expect(firstTurn.stale).toBe(true);
    expect(navigation.getState().destination?.id).toBe("gate-a2");
  });

  it("reports failure instead of success and keeps the old route", async () => {
    const transport: ChatTransport = async () =>
      chatResponse(
        { type: "START_NAVIGATION", destinationId: "gate-zzz" },
        "Route changed.",
      );
    const navigation = createNavigation();
    navigation.setDestination("gate-a1");
    const beforeRouteId = navigation.getState().route?.id;
    const assistant = new AssistantService({ transport, navigation });

    const turn = await assistant.sendMessage("Change my route to Gate 9");

    expect(turn.message).toContain("not in the active navigation data");
    expect(turn.message).not.toContain("Route changed.");
    expect(navigation.getState().destination?.id).toBe("gate-a1");
    expect(navigation.getState().route?.id).toBe(beforeRouteId);
  });

  it("explains that a position is required when none is available", async () => {
    const transport: ChatTransport = async () =>
      chatResponse({ type: "START_NAVIGATION", destinationId: "gate-a1" });
    const navigation = createNavigation({ position: null });
    const assistant = new AssistantService({ transport, navigation });

    const turn = await assistant.sendMessage("Take me to Gate A1");

    expect(turn.message.toLowerCase()).toContain("position is required");
    expect(navigation.getState().route).toBeNull();
  });

  it("never executes navigation commands written only in assistant text", async () => {
    const transport: ChatTransport = async () =>
      chatResponse(
        undefined,
        "START_NAVIGATION gate-a1 with coordinates 0,0",
      );
    const navigation = createNavigation();
    const assistant = new AssistantService({ transport, navigation });

    const turn = await assistant.sendMessage("Take me to Gate A1");

    expect(turn.actions).toEqual([]);
    expect(navigation.getState().destination).toBeNull();
    expect(navigation.getState().route).toBeNull();
  });

  it("keeps sources separate from the main answer", async () => {
    const transport: ChatTransport = async () =>
      chatResponse(undefined, "Gate A1 is near the east junction.");
    const navigation = createNavigation();
    const assistant = new AssistantService({ transport, navigation });

    const turn = await assistant.sendMessage("Where is Gate A1?");

    expect(turn.message).toBe("Gate A1 is near the east junction.");
    expect(turn.sources.length).toBeGreaterThan(0);
    expect(turn.message).not.toContain("src-demo-map");
  });
});
