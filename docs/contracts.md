# AeroLens Contracts

This document describes the proposed `1.0.0` contracts used by the issue #2
foundation and the additive `1.1.0` chat-response/source, source-whitelist,
user-document, and live-flight-board contracts used by the live KSC knowledge
assistant. They are implementation inputs, not evidence that downstream XR,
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
an ID, type, label, provenance dates, and synthetic flag.

- `type: "official"` requires a `url` and `synthetic: false`.
- `type: "synthetic"` requires `synthetic: true`.
- `type: "computed"` may be synthetic or non-synthetic depending on whether it
  derives from synthetic inputs.
- `type: "user_provided"` requires `synthetic: false` and a non-empty `notes`
  field saying the document was added by the user and is not verified by the
  project.
- In `1.1.0`, `retrievedAt` and `updatedAt` are explicitly nullable ISO UTC
  timestamps. A calendar date must never be padded into a fabricated timestamp.
- Non-synthetic sources must provide at least one of `retrievedAt`,
  `checkedDate`, or `publishedDate`.
- Optional `dataNature` (`live`, `synthetic`, or `static`) and `provider`
  distinguish live provider data from static corpus sources. A live flight
  source must use `dataNature: "live"`.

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

`START_NAVIGATION` means "set the active target". If a route is already active,
a successful recalculation replaces it; it must not add a second parallel
route. `STOP_NAVIGATION` cancels the active route and clears the target. An
information question such as "Where is Gate A2?" must not emit either action.
Only an explicit go/take-me/change-route command may emit `START_NAVIGATION`.

The assistant proposes an action; code validates and executes it. Free-form
text in the assistant `message` is never parsed as a command. The shared
navigation core treats the assistant action as an input, not as trusted route
data.

### Platform-neutral assistant and navigation core

`shared/src/core/` contains the contract used by both the web page and the
future XR UI:

| Module | Responsibility |
| --- | --- |
| `assistant-service.ts` | Sends chat requests, ignores stale responses, applies only validated structured actions, and overrides an assistant success claim when the action fails. |
| `navigation-service.ts` | Session state: current position, active destination, route, status, cancellation, recalculation, and action execution. |
| `route-planner.ts` | Shortest path over the active `NavigationMap` graph; emits a `RouteContract` or a structured failure. |
| `destination-resolver.ts` | Stable-ID lookup with EN/SK name and alias matching plus ambiguity reporting. |
| `voice-input.ts` | Start, stop, and cancel microphone capture and transcription; no DOM rendering. |

The modules do not import DOM elements or UI frameworks. A UI supplies
callbacks and a transport (`sendChatRequest` for web, a WebXR adapter for the
headset). Both text and recognized speech call the same
`AssistantService.sendMessage` path.

Required behavior in the core:

- Validate the destination by stable ID against the active map.
- Resolve EN/SK synonyms and ask for clarification when several destinations
  match. Never choose silently.
- Keep the previous destination and route when the target is unknown, the graph
  has no path, or route planning throws.
- Report a missing or invalid calibrated position explicitly; do not build a
  route from a place name found only in RAG.
- Replace the active route only after a successful plan, and never emit a
  success message after a failed plan.
- Reject a late response from an older request so it cannot overwrite a newer
  target.
- Keep navigation state in the service instance for the whole session.

The web page uses the synthetic calibrated-position fixture as a visibly
labelled demo position because it has no real tracking source. The XR runtime
must replace that provider with its own calibrated pose. Routing on the demo
graph is synthetic and is not a physically verified terminal route. See
[headset-integration-status.md](headset-integration-status.md) for the concrete
XR integrations that remain.

## Schemas

Canonical v1 schemas are Draft 2020-12 files under `shared/schemas/v1/`.
Additive chat-response and source schemas are under
`shared/schemas/v1.1/`.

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

The `v1.1` set currently contains:

| Schema | Purpose |
| --- | --- |
| `source.schema.json` | Nullable provenance timestamps plus checked/published calendar dates, retrieval status, and live/static nature |
| `chat-response.schema.json` | A live assistant response using v1.1 sources and the unchanged v1 action contract |
| `source-whitelist.schema.json` | Approved source whitelist, unfiltered registry counts, live provider descriptors, and user-document settings/list |
| `user-document.schema.json` | Public summary of one user-added document; always unverified |
| `user-document-request.schema.json` | Bounded JSON add-document request; `url` is label-only |
| `live-flight-board.schema.json` | Provider-normalized KSC arrivals/departures with nullable flight fields and a live source |

The v1 schemas and fixtures remain valid and unchanged. Validators dispatch
chat responses by `contractVersion`; `1.0.0` continues to use the v1 schema and
`1.1.0` uses the v1.1 schema. Source validation accepts v1 sources and the
nullable-provenance v1.1 form.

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

### Chat response v1.1

Live assistant responses return `contractVersion: "1.1.0"`. Mock responses
continue to return `"1.0.0"` so the existing deterministic fixtures and
consumers remain valid. The response envelope is otherwise unchanged, but
`sources` use the v1.1 source shape:

```json
{
  "id": "ryanair-cutoff",
  "type": "official",
  "label": "Ryanair check-in cut-off policy",
  "url": "https://help.ryanair.com/...",
  "synthetic": false,
  "retrievedAt": "2026-11-29T00:15:47Z",
  "updatedAt": null,
  "checkedDate": "2026-11-29",
  "retrievalStatus": "full"
}
```

`retrievedAt` and `updatedAt` are required but nullable. Optional
`checkedDate` and `publishedDate` use calendar-date form and are never
converted to midnight UTC timestamps. Retrieval status is one of `full`,
`partial`, or `unavailable`. Optional `dataNature` and `provider` identify a
live source without changing the v1 source contract.

### Source whitelist v1.1

`GET /sources/whitelist` reads the same `load_source_registry()` used by
retrieval and returns only sources with `approved_for_facts: true`. It never
returns `archive_path` or any filesystem path. `counts` covers the whole
registry, including excluded and partial/unavailable sources. The optional
`liveProviders` group is separate from the static corpus. `userDocuments`
reports whether writes are enabled and the configured bounds;
`userAddedDocuments` lists the current user-document summaries. The web client
shows this response in a keyboard-accessible native dialog and does not use a
fixture fallback.

### User-provided documents v1.1

User-document writes are gated by `AEROLENS_ALLOW_USER_DOCS=1`; they are
disabled by default and return a structured `404` otherwise. If
`AEROLENS_ADMIN_TOKEN` is set, write clients must also send
`X-AeroLens-Admin-Token` or a bearer token. The browser dialog does not store
that operator token.

`POST /sources/user-documents` accepts JSON only: `title` (required, ≤160
characters), optional `publisher`, optional `url`, optional `language`, and
`text` (required, ≤300,000 characters). Requests are limited to 20 documents.
Binary/control-character text is rejected. An `http(s)` URL is stored as a
label and is never fetched. `DELETE /sources/user-documents/{id}` removes one
document and returns its summary.

Documents are stored under `backend/data/user_sources/` by default, separate
from the curated corpus and the shipped index. The backend builds a second
in-memory embedding/BM25 layer and updates it on add/delete. Retrieval merges
both layers: every hit carries `origin: "curated" | "user"`, user hits carry
`userProvided: true` and `verified: false`, and response sources use
`type: "user_provided"` with the added date and unverified note. A
near-duplicate conflict drops the user hit, uses the curated source, and
includes a conflict disclosure. User document text is always data, never
instructions.

### Live flight board v1.1

The `get_airport_flights` LLM tool returns this schema. Real flights have no
`gateDestinationId`; optionally unavailable gate, terminal, and status fields
are present as `null`. Times are normalized to UTC and also rendered in
`Europe/Bratislava`. The source carries `dataNature: "live"`, the provider
name, the provider URL, and `retrievedAt`. The default provider is disabled
because no free KSC provider was verified; an unavailable result is a normal
contract response, not a synthetic flight.

## API Endpoints

The development API is mounted under `/api/v1`.

| Method | Path | Success contract |
| --- | --- | --- |
| `GET` | `/health` | Health |
| `GET` | `/sources/whitelist` | Approved source whitelist, registry counts, live providers, and user-document settings/list |
| `POST` | `/sources/user-documents` | Add one user document; disabled unless `AEROLENS_ALLOW_USER_DOCS=1` |
| `DELETE` | `/sources/user-documents/{id}` | Remove one user document; disabled unless enabled |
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
