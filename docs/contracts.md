# AeroLens Contracts v1

This document describes the proposed `1.0.0` contracts used by the issue #2
foundation. They are implementation inputs, not evidence that downstream XR,
calibration, routing, provider, or deployment features exist.

## Core Conventions

### Coordinate frame

- Units are metres.
- The map plane uses `x` and `z`; `y` is up.
- The frame is right-handed with `x` east/right, `y` up, and `z` south/back.
- Map and calibrated positions contain finite JSON numbers only. `NaN`,
  `Infinity`, and overflowed JSON numbers are rejected.
- A pose orientation is a right-handed quaternion `{x, y, z, w}` with unit
  length within `0.01`.
- A calibrated map position uses `frame: "map"` and `units: "meters"`. A
  position marked valid must have tracking state `tracked`.

Illustrative geometry is not measured. Only `geometryStatus: "measured"` may
be used after the physical mapping and calibration work has produced reviewed
data.

### Graph semantics

The canonical map schema checks structure. Both TypeScript and Python also run
semantic checks:

- Node, edge, destination, and source IDs must be unique within their arrays.
- Edge endpoints and destination `nodeId` values must reference known nodes.
- Self-loop edges are rejected.
- `lengthMeters` must be positive and agree with the endpoint `x/z` distance
  within `0.05` m.
- Distinct nodes at effectively the same `x/z` position are rejected as
  zero-length geometry.
- Open edges (`closed` absent or false) must weakly connect all nodes.

The connectivity check is intentionally weak connectivity over open edges.
It does not validate directed reachability, one-way access, or route viability;
directed reachability is deferred to issue #6. Closed edges are excluded from
that weak-connectivity check.

### Source provenance

Every response or map set that depends on data must carry source metadata with
an ID, type, label, retrieval time, update time, and synthetic flag.

- `type: "official"` requires a `url` and `synthetic: false`.
- `type: "synthetic"` requires `synthetic: true`.
- `type: "computed"` may be synthetic or non-synthetic depending on whether it
  derives from synthetic inputs.

Synthetic demo geometry and flight data must remain visibly labelled.

### Navigation actions

Only these discriminated actions are accepted:

```json
{ "type": "START_NAVIGATION", "destinationId": "gate-a1" }
```

```json
{ "type": "STOP_NAVIGATION" }
```

Both shapes forbid additional properties. In particular, actions cannot carry
LLM-generated coordinates, route points, or arbitrary routing hints. The client
must resolve and validate `destinationId` against the active map before acting.

## Schemas

Canonical schemas are Draft 2020-12 files under `shared/schemas/v1/`.

| Schema | Purpose |
| --- | --- |
| `source.schema.json` | Provenance, source URL, timestamps, and synthetic marker |
| `map.schema.json` | Versioned metric graph, nodes, edges, and destinations |
| `pose.schema.json` | XR pose position, orientation, tracking, and confidence |
| `calibrated-position.schema.json` | Map position and pose-validity metadata |
| `action.schema.json` | Strict start/stop navigation actions |
| `route.schema.json` | Deterministic route shape and lifecycle state |
| `chat-request.schema.json` | Assistant message, optional context, and optional calibrated position |
| `chat-response.schema.json` | Assistant text, validated actions, and sources |
| `error.schema.json` | Structured API failures |
| `destination-lookup.schema.json` | Known-destination lookup/no-match response |
| `flight-info.schema.json` | Demo flight response |
| `airport-info.schema.json` | Mock airport-information response |
| `health.schema.json` | API mode/service health |

TypeScript types live in `shared/src/types.ts`; validators live in
`shared/src/index.ts` and `shared/src/semantic-map.ts`. Python models and
validators live in `backend/app/models.py` and `backend/app/contracts.py`.

### Chat request

The chat request has this shape:

```json
{
  "contractVersion": "1.0.0",
  "message": "Where is my gate?",
  "context": {
    "conversationId": "demo-conversation",
    "demoFlightId": "DEMO-100"
  }
}
```

`context` and `calibratedPosition` are optional, but when present they must
satisfy their canonical schemas. `calibratedPosition` references the existing
calibrated-position schema rather than introducing a second position shape.
Explicit `context: null` is not equivalent to omitting `context`. For a
complete optional position example, see
[`shared/fixtures/v1/demo-calibrated-position.json`](../shared/fixtures/v1/demo-calibrated-position.json).

## API Endpoints

The development API is mounted under `/api/v1`.

| Method | Path | Success contract |
| --- | --- | --- |
| `GET` | `/health` | Health |
| `GET` | `/map` | Map |
| `GET` | `/destinations/lookup?query=...` | Destination lookup, including `no_match` |
| `GET` | `/flights/{flightId}` | Flight info for the seeded demo flight |
| `GET` | `/airport-information?query=...` | Synthetic mock airport information |
| `POST` | `/assistant/chat` | Chat response |

Known no-match and unknown flight cases are distinct from malformed requests.
Unknown destinations use lookup `status: "no_match"` with an empty result list.
Unknown flight IDs return HTTP 404 with `FLIGHT_NOT_FOUND`.

Structured failures use `error.schema.json` and one of these codes:
`INVALID_REQUEST`, `DESTINATION_NOT_FOUND`, `FLIGHT_NOT_FOUND`,
`MOCK_LIMITATION`, `CONTRACT_VALIDATION_FAILED`, or `INTERNAL_ERROR`.

### Raw request validation

`POST /assistant/chat` validates the actual incoming JSON payload against
`chat-request.schema.json` before Pydantic coercion or field removal. This is
deliberate acceptance-parity behavior:

- camelCase contract fields are required; snake_case aliases are rejected.
- explicit `null` optional objects are rejected where the schema requires an
  object when present.
- unexpected fields and arbitrary action coordinates are rejected.
- malformed JSON, non-finite constants, and overflowed numeric values return a
  structured `INVALID_REQUEST` response rather than a 500.

The API then constructs its Pydantic model from the already validated payload.
Pydantic `populate_by_name` is not enabled.

## Validation Ownership And Versioning

Contract stewardship is not yet assigned. This document does not record team
approval. Until a steward and review venue are confirmed, proposed schema
changes should be reviewed through the foundation issue #2 and the downstream
issue affected by the change.

Proposed version-change workflow:

1. Open an issue describing the producer, consumers, compatibility impact, and
   whether the change is additive, behavioral, or breaking.
2. Update the canonical schema, both independent validators, TypeScript/Python
   types, representative fixtures, and positive/negative tests in one change.
3. Keep an additive optional field in `1.0.0` only when every existing consumer
   can safely ignore it and no accepted payload changes meaning.
4. For a breaking or ambiguous behavior change, add a new versioned schema set
   and bump `schemaVersion`/`contractVersion`; do not silently mutate the old
   contract.
5. Record the migration path and remove an old version only after both client
   and backend consumers have moved.

No generated code is authoritative. The JSON Schema and direct TypeScript and
Python validation tests are the source of truth.
