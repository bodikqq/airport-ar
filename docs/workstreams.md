# Workstreams And Pending Decisions

The boundaries below keep foundation work usable while downstream work remains
independent. Owners are intentionally unassigned. Nothing in this file records
team approval, hardware validation, provider selection, or deployment readiness.

## Module Boundaries

| Area | Current deliverable | Downstream owner/status |
| --- | --- | --- |
| Foundation | Shared contracts, web/API skeleton, fixtures, docs, checks | Issue #2; review pending |
| Quest runtime and passthrough | IWSDK 1.1.0 spike, bounded startup loader, HTTPS bundled demo; 161 runtime/survey/anchor/location/boot tests | Issue #3: basic Quest smoke test user-reported; full validation and foundation integration pending |
| Floor survey and map | Named Quest room scans at `/`, native Space Setup geometry, and anchor-based restore | Issue #4: software implemented; real measured map, device test and independent physical review pending; see [protocol](floor-survey.md) |
| Calibration | Persistent anchor restore, map-relative transform, explicit manual A/B fallback and pose-validity gate in spike | Issue #5: device drift/restore evidence, independent C verification and full navigation integration pending |
| Graph routing | Shared DOM-free Dijkstra planner over the `NavigationMap`; demo graph only, measured graph pending | Unassigned; issue #6 pending for directed/one-way semantics and reviewed geometry |
| Navigation lifecycle and progress | Session state, set/replace/cancel/recalculate, failure preservation, stale-response guard in `shared/src/core/` | Unassigned; issue #7 device progress/arrival behavior pending |
| XR route rendering | No implementation | Unassigned; issue #8 pending |
| Simulated data and provenance | Synthetic fixtures and source metadata only | Unassigned; issue #9 pending |
| FastAPI and provider spike | Mock API scaffold, approved-source whitelist, and optional user-document add/delete endpoints | Unassigned; issue #10 pending |
| Grounded AI assistant and tools | Curated RAG, optional user-document layer, and a provider-neutral live-flight tool; live provider disabled | Unassigned; issue #11 pending |
| UI and action integration | Non-XR request/response flow, source dialog, and optional user-document form | Unassigned; issue #12 pending |
| Full physical integration, demo, and HTTPS | Local development proxy guidance only | Unassigned; issue #13 pending |
| Voice | DOM-free start/stop/cancel capture and transcription adapter plus backend EN/SK STT; XR microphone permission still device-unverified | Unassigned; issue #14 pending |
| ETA and rerouting | No implementation | Unassigned; issue #15 pending |
| Flight context | Seeded synthetic DEMO-100 plus disabled live-flight interface | Unassigned; issue #16 pending |
| Full non-XR UI | Košice-themed assistant, demo map, source dialog, and optional user-document flow | Unassigned; issue #17 review pending |

The future XR adapter must consume the same validated `NavigationAction` shape
as the standard web page. XR pose, calibration, routing, and rendering stay
outside the assistant and do not emit free-form route coordinates.

## Pending Decisions

| Decision | Tracking issue | Status |
| --- | --- | --- |
| Confirm IWSDK/WebXR runtime pin and Quest browser behavior | #3 | IWSDK 1.1.0 pinned; basic Quest AR/passthrough/marker test user-reported; exact Browser/OS versions and remaining checks pending |
| Confirm secure-context and LAN/headset access path | #3 and #13 | Local HTTPS LAN launch user-reported for xr-spike; deployment remains pending |
| Capture floor survey data and select safe waypoints using guided walking on Quest | #4 | The demo uses Quest Space Setup. The reviewed navigation graph and its independent physical verification remain separate. |
| Validate anchor relocalization and manual A/B calibration/checkpoint tolerance | #5 | Native WebXR implementation and 0.25 m demo threshold exist; physical restore/drift and C validation pending |
| Implement graph routing and confirm directed reachability and one-way edge semantics | #6 | Demo-map shortest path exists in the shared core; directed reachability and measured graph pending |
| Implement navigation lifecycle, progress, and arrival behavior | #7 | Set/replace/cancel/recalculate and failure preservation implemented; live progress and arrival pending |
| Implement XR route rendering | #8 | Pending; no XR rendering exists |
| Confirm synthetic data/provenance boundaries and replacement criteria | #9 | Pending; fixtures remain synthetic |
| Verify FastAPI deployment and provider integration path | #10 | Source whitelist and optional user-document endpoints implemented; live flight provider disabled pending verification |
| Choose LLM model/provider and verify grounded assistant/tool support | #11 | Curated RAG, user-document overlay, and tool path implemented; live flight provider remains disabled |
| Integrate validated actions into the user interface | #12 | Non-XR request/response, source dialog, and optional user-document flow implemented; review pending |
| Confirm physical integration, demo, hosting, TLS, and same-origin `/api` proxy | #13 | Pending; no hardware or headset-ready URL claimed |
| Choose STT/TTS provider and verify microphone permissions in XR | #14 | Local EN/SK STT and web voice input exist; XR permission, TTS, and device verification pending |
| Implement ETA calculation and rerouting | #15 | Pending; no implementation |
| Integrate live or supplied flight context | #16 | Provider-neutral interface and unavailable fallback implemented; no free KSC provider verified, so live data is disabled |
| Complete the full non-XR UI | #17 | Košice-themed assistant page, source dialog, and optional user-document form implemented; review and device-independent visual checks pending |

## Flight Provider Verification

The free MyAirports, Aviationstack, and AirLabs checks did not return usable
KSC timetable data without an API key. The evidence and free-tier notes are in
[flight-provider-verification.md](flight-provider-verification.md). No provider
is selected and `get_airport_flights` remains disabled by default; callers get a
contract-valid `unavailable` result instead of an invented status.

## Dependency Shape

- The shared schema and TypeScript/Python validators can be developed without a
  provider key or live airport service.
- The mock web page and API can run without XR hardware.
- XR work may begin after issue #3 confirms the runtime and secure-context
  approach, while consuming the v1 action and calibrated-position contracts.
- Floor surveying and map creation (#4) and calibration (#5) can begin
  independently, but must not relabel illustrative fixture geometry as
  measured. The preferred survey approach is guided walking with waypoint
  marking on Quest; that workflow is implemented in the spike, with physical
  validation and reviewed geometry still pending.
- Provider work can begin independently, but credentials remain backend-only
  and must not enter the browser bundle or repository.

## Handoff Checklist

1. Confirm a contract steward and review venue; record the decision in the
   tracker rather than inferring approval here.
2. Install from the coordinator-owned lockfiles and run both required checks.
3. Exchange measured and synthetic source metadata without conflating them.
4. Validate all client-generated or assistant-generated actions before use.
5. Confirm HTTPS, same-origin proxying, and device access under #3/#13 before
   publishing an endpoint for headset testing.
6. Keep issue-specific implementation changes separate and report unrun or
   hardware-dependent verification explicitly.
