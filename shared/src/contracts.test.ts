import { describe, expect, it } from "vitest";

import calibratedPositionFixture from "../fixtures/v1/demo-calibrated-position.json";
import chatResponseFixture from "../fixtures/v1/demo-chat-response.json";
import destinationLookupFixture from "../fixtures/v1/demo-destination-lookup.json";
import flightFixture from "../fixtures/v1/demo-flight.json";
import mapFixture from "../fixtures/v1/demo-map.json";
import poseFixture from "../fixtures/v1/demo-pose.json";
import routeFixture from "../fixtures/v1/demo-route.json";
import {
  validateAction,
  validateCalibratedPosition,
  validateChatRequest,
  validateChatResponse,
  validateDestinationLookup,
  validateFlightInfo,
  validateHealth,
  validateMap,
  validatePose,
  validateRoute,
  validateSource,
  validateSourceV11,
} from "./index.js";
import type { CalibratedMapPosition, NavigationMap } from "./types.js";

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function cloneMap(): NavigationMap {
  return clone(mapFixture) as unknown as NavigationMap;
}

function cloneCalibratedPosition(): CalibratedMapPosition {
  return clone(calibratedPositionFixture) as unknown as CalibratedMapPosition;
}

describe("canonical fixtures", () => {
  it("accepts the connected illustrative map with five destinations", () => {
    const result = validateMap(mapFixture);

    expect(result.valid).toBe(true);
    expect(result.value?.destinations).toHaveLength(5);
    expect(result.value?.geometryStatus).toBe("illustrative");
    expect(result.value?.sources[0].synthetic).toBe(true);
  });

  it("accepts route, pose, and calibrated-position fixtures", () => {
    expect(validateRoute(routeFixture).valid).toBe(true);
    expect(validatePose(poseFixture).valid).toBe(true);
    expect(validateCalibratedPosition(calibratedPositionFixture).valid).toBe(true);
  });

  it("accepts representative API response fixtures", () => {
    expect(validateChatResponse(chatResponseFixture).valid).toBe(true);
    expect(validateDestinationLookup(destinationLookupFixture).valid).toBe(true);
    expect(validateFlightInfo(flightFixture).valid).toBe(true);
  });
});

describe("navigation actions", () => {
  it("accepts only the two discriminated action shapes", () => {
    expect(
      validateAction({ type: "START_NAVIGATION", destinationId: "gate-a1" }).valid,
    ).toBe(true);
    expect(validateAction({ type: "STOP_NAVIGATION" }).valid).toBe(true);
  });

  it("rejects an unknown action type", () => {
    expect(validateAction({ type: "SET_COORDINATES", x: 1, z: 2 }).valid).toBe(false);
  });

  it("rejects a start action without a destination ID", () => {
    expect(validateAction({ type: "START_NAVIGATION" }).valid).toBe(false);
  });

  it("rejects arbitrary route coordinates on an action", () => {
    const result = validateAction({
      type: "START_NAVIGATION",
      destinationId: "gate-a1",
      coordinates: [{ x: 1, z: 2 }],
    });

    expect(result.valid).toBe(false);
  });
});

describe("source provenance", () => {
  const syntheticSource = mapFixture.sources[0];
  const officialSource = {
    ...syntheticSource,
    id: "src-official-guide",
    type: "official" as const,
    synthetic: false,
    url: "https://example.test/airport-guide",
  };

  it("accepts an official source with a URL and non-synthetic marker", () => {
    expect(validateSource(officialSource).valid).toBe(true);
  });

  it("rejects an official source without a URL", () => {
    const { url: _url, ...missingUrl } = officialSource;
    expect(validateSource(missingUrl).valid).toBe(false);
  });

  it("rejects contradictory source type and synthetic flags", () => {
    expect(
      validateSource({ ...officialSource, synthetic: true }).valid,
    ).toBe(false);
    expect(
      validateSource({ ...syntheticSource, synthetic: false }).valid,
    ).toBe(false);
  });
});

describe("source provenance v1.1", () => {
  const source = {
    id: "ryanair-cutoff",
    type: "official" as const,
    label: "Ryanair check-in and bag-drop cut-off",
    url: "https://example.test/ryanair-cutoff",
    synthetic: false,
    retrievedAt: null,
    updatedAt: null,
    checkedDate: "2026-11-29",
    publishedDate: "2026-11-10",
    retrievalStatus: "partial" as const,
    notes: "Calendar dates remain calendar dates.",
  };

  it("accepts nullable timestamps and calendar dates", () => {
    expect(validateSourceV11(source).valid).toBe(true);
    expect(validateSource(source).valid).toBe(true);
    expect(
      validateSourceV11({
        ...source,
        retrievedAt: "2026-11-29T10:11:12Z",
      }).valid,
    ).toBe(true);
  });

  it("requires provenance for non-synthetic sources", () => {
    const {
      checkedDate: _checkedDate,
      publishedDate: _publishedDate,
      ...candidate
    } = source;
    expect(validateSourceV11(candidate).valid).toBe(false);
  });

  it("rejects date-only updatedAt and fabricated timestamp padding", () => {
    expect(
      validateSourceV11({ ...source, updatedAt: "2026-11-29" }).valid,
    ).toBe(false);
  });

  it("rejects invalid retrieval status and missing official URL", () => {
    expect(
      validateSourceV11({ ...source, retrievalStatus: "complete" }).valid,
    ).toBe(false);
    const { url: _url, ...missingUrl } = source;
    expect(validateSourceV11(missingUrl).valid).toBe(false);
  });
});

describe("chat response v1.1", () => {
  it("accepts a live response with v1.1 sources", () => {
    const result = validateChatResponse({
      id: "chat-live-rag",
      contractVersion: "1.1.0",
      mode: "live",
      message: "Check the operating carrier before applying a bag limit.",
      actions: [],
      sources: [
        {
          id: "ryanair-cutoff",
          type: "official",
          label: "Ryanair check-in and bag-drop cut-off",
          url: "https://example.test/ryanair-cutoff",
          synthetic: false,
          retrievedAt: null,
          updatedAt: null,
          checkedDate: "2026-11-29",
          retrievalStatus: "partial",
        },
      ],
      createdAt: "2026-11-29T10:11:12Z",
    });

    expect(result.valid).toBe(true);
    expect(result.value?.contractVersion).toBe("1.1.0");
  });

  it("rejects a v1.1 response containing invalid source provenance", () => {
    const result = validateChatResponse({
      id: "chat-live-rag",
      contractVersion: "1.1.0",
      mode: "live",
      message: "Airport guidance.",
      actions: [],
      sources: [
        {
          id: "official-without-date",
          type: "official",
          label: "Official source",
          url: "https://example.test/source",
          synthetic: false,
          retrievedAt: null,
          updatedAt: null,
        },
      ],
      createdAt: "2026-11-29T10:11:12Z",
    });

    expect(result.valid).toBe(false);
  });
});

describe("chat request calibrated position", () => {
  it("accepts an optional calibrated map position", () => {
    const result = validateChatRequest({
      contractVersion: "1.0.0",
      message: "Take me to Gate A1",
      calibratedPosition: calibratedPositionFixture,
    });

    expect(result.valid).toBe(true);
  });

  it("rejects an invalid calibrated map position", () => {
    const candidate = cloneCalibratedPosition();
    candidate.calibratedAt = "not-a-timestamp";
    expect(
      validateChatRequest({
        contractVersion: "1.0.0",
        message: "Take me to Gate A1",
        calibratedPosition: candidate,
      }).valid,
    ).toBe(false);
  });

  it("rejects a position marked valid while tracking is not tracked", () => {
    for (const trackingState of ["limited", "lost", "uninitialized"] as const) {
      const candidate = cloneCalibratedPosition();
      candidate.validity.trackingState = trackingState;
      candidate.validity.reasons = [];
      expect(
        validateChatRequest({
          contractVersion: "1.0.0",
          message: "Take me to Gate A1",
          calibratedPosition: candidate,
        }).valid,
      ).toBe(false);
    }
  });

  it("accepts an invalid position with a reason", () => {
    const candidate = cloneCalibratedPosition();
    candidate.validity.valid = false;
    candidate.validity.trackingState = "limited";
    candidate.validity.reasons = ["Tracking is limited."];
    expect(
      validateChatRequest({
        contractVersion: "1.0.0",
        message: "Take me to Gate A1",
        calibratedPosition: candidate,
      }).valid,
    ).toBe(true);
  });
});

describe("map semantic validation", () => {
  it("rejects duplicate IDs", () => {
    const candidate = cloneMap();
    candidate.nodes.push(clone(candidate.nodes[0]));
    const result = validateMap(candidate);

    expect(result.valid).toBe(false);
    expect(result.issues.some((issue) => issue.code === "DUPLICATE_ID")).toBe(true);
  });

  it("rejects dangling edge and destination references", () => {
    const candidate = cloneMap();
    candidate.edges[0].to = "missing-node";
    candidate.destinations[0].nodeId = "missing-destination-node";
    const result = validateMap(candidate);

    expect(result.valid).toBe(false);
    expect(
      result.issues.some((issue) => issue.code === "DANGLING_EDGE_REFERENCE"),
    ).toBe(true);
    expect(
      result.issues.some((issue) => issue.code === "DANGLING_DESTINATION_REFERENCE"),
    ).toBe(true);
  });

  it("rejects non-finite coordinates", () => {
    const candidate = cloneMap();
    candidate.nodes[0].x = Number.NaN;
    expect(validateMap(candidate).valid).toBe(false);
  });

  it("rejects a map without provenance", () => {
    const candidate = cloneMap();
    candidate.sources = [];
    expect(validateMap(candidate).valid).toBe(false);
  });

  it("rejects disconnected open graph edges", () => {
    const candidate = cloneMap();
    candidate.edges[0].closed = true;
    const result = validateMap(candidate);

    expect(result.valid).toBe(false);
    expect(result.issues.some((issue) => issue.code === "DISCONNECTED_GRAPH")).toBe(
      true,
    );
  });

  it("rejects distinct nodes at the same geometric position", () => {
    const candidate = cloneMap();
    const pharmacy = candidate.nodes.find((node) => node.id === "pharmacy-node");
    const main = candidate.nodes.find((node) => node.id === "main-junction");
    if (pharmacy === undefined || main === undefined) {
      throw new Error("Expected demo nodes are missing.");
    }
    pharmacy.x = main.x;
    pharmacy.z = main.z;
    const result = validateMap(candidate);

    expect(result.valid).toBe(false);
    expect(
      result.issues.some((issue) => issue.code === "ZERO_LENGTH_GEOMETRY"),
    ).toBe(true);
  });

  it("rejects metric lengths that disagree with endpoint geometry", () => {
    const candidate = cloneMap();
    candidate.edges[3].lengthMeters += 1;
    const result = validateMap(candidate);

    expect(result.valid).toBe(false);
    expect(
      result.issues.some((issue) => issue.code === "EDGE_LENGTH_MISMATCH"),
    ).toBe(true);
  });
});

describe("health response", () => {
  function healthWithMode(mode: string) {
    return {
      contractVersion: "1.0.0",
      status: "ok",
      mode,
      service: "aerolens-api",
    };
  }

  it("accepts mock and live modes and rejects unknown modes", () => {
    expect(validateHealth(healthWithMode("mock")).valid).toBe(true);
    expect(validateHealth(healthWithMode("live")).valid).toBe(true);
    expect(validateHealth(healthWithMode("unknown")).valid).toBe(false);
  });
});
