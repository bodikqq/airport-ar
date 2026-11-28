# AeroLens — Project Context

> Working title. Challenge #6: **Ask the Airport** — TELIT Hackathon.
> This document is the shared source of project context for developers and AI coding agents. Update TBD fields and decisions as the team progresses. Proposed choices are not implemented features.

## 1. Project overview

AeroLens is a web-based AI airport assistant with mixed-reality indoor navigation. A passenger can ask questions about flights, airport services and travel procedures, or request directions to a gate, pharmacy, restroom or another destination. The application resolves the destination and displays a spatial route over the physical environment.

The hackathon prototype will run on Meta Quest 3 using Meta Immersive Web SDK (IWSDK). Quest 3 is the development and demonstration device, not necessarily the final consumer hardware. The long-term goal is to support lightweight AR glasses and ordinary mobile browsers.

The physical demo environment is **one relatively large floor of a real, non-airport building**. Selected rooms and locations will represent airport services. The navigation must work in the actual physical space; airport-specific locations and flight events may be simulated and must be labelled accordingly.

## 2. Problem and value proposition

Passengers in unfamiliar airports often need to interpret signs, search multiple information sources and find services while under time pressure. AeroLens combines contextual assistance and indoor wayfinding in one interface, reducing the need to repeatedly consult maps and search for information.

The differentiator is the integration of a working spatial navigation system with an AI assistant that can initiate navigation and answer questions using grounded data. AR airport navigation is not a new concept; the project should not claim to be the first such product.

## 3. Project configuration

| Field | Value / status |
| --- | --- |
| Project name | AeroLens (working title; confirm) |
| Challenge | #6 — Ask the Airport |
| Team members | TBD |
| Repository | TBD |
| Hackathon time budget | 24 hours |
| Primary device | Meta Quest 3 |
| XR framework | Meta Immersive Web SDK (IWSDK) |
| Demo building / floor | TBD — one real, non-airport floor |
| Floor dimensions | TBD |
| Destination count | Proposed: 3–5 minimum |
| Calibration | Proposed: two-point manual calibration |
| Unity / Meta XR SDK | Optional native fallback only, if needed |
| Backend | Proposed: Python + FastAPI |
| LLM provider / model | TBD — hackathon API if suitable |
| Speech-to-text | TBD |
| Text-to-speech | TBD |
| Flight data | Proposed: labelled synthetic dataset; real API optional |
| Official information sources | TBD |
| Hosting / HTTPS | TBD |
| Target demo duration | Proposed: 3 minutes |

## 4. MVP scope

### P0 — Must have

- [ ] Launch a mixed-reality web experience on Quest 3 with passthrough.
- [ ] Create a metric navigation graph of the demo floor with at least three destinations.
- [ ] Align the headset's local tracking coordinates with the floor map.
- [ ] Calculate a valid route from the user's current position to a destination.
- [ ] Render world-aligned AR arrows or path markers on the physical floor.
- [ ] Track movement, update route progress and detect arrival.
- [ ] Provide an AI assistant for passenger questions and destination requests.
- [ ] Let the AI trigger navigation through validated tool calls.
- [ ] Support reliable source attribution and explicit uncertainty / simulated-data labels.
- [ ] Provide a manual destination picker and a way to stop or reset navigation.

### P1 — Should have

- [ ] Push-to-talk voice input and spoken responses (with text fallback).
- [ ] Distance and approximate walking time.
- [ ] Off-route detection and automatic rerouting.
- [ ] Passenger flight context and a simulated gate change.
- [ ] Responsive mobile web interface with 2D floor map and assistant.
- [ ] Desktop debug view with current position, destination and route.

### P2 — Stretch goals

- [ ] Android camera AR on supported ARCore/WebXR devices (test IWSDK compatibility).
- [ ] QR-based localization or recalibration, if supported by the selected runtime.
- [ ] Accessible-route preferences, multilingual assistance and proactive notifications.
- [ ] Sign recognition / translation.

### Out of scope for the hackathon

- Universal localization in arbitrary airports without prior mapping.
- Multi-floor routing, dynamic obstacle avoidance and crowd navigation.
- Full native iOS AR, production-grade flight integrations or full airport digital twins.
- Simultaneous implementation of independent Unity and web XR clients unless a verified blocker requires it.

## 5. Technology stack and platform strategy

| Component | Proposed technology |
| --- | --- |
| XR client | Meta IWSDK, WebXR, Three.js |
| Web client | TypeScript, Vite; standard responsive UI as needed |
| Backend | FastAPI / Python (confirm) |
| AI | LLM with structured tool calling |
| Voice | Browser microphone + chosen STT/TTS provider |
| Navigation | Dijkstra or A* on a weighted graph |
| Map | Metric JSON graph, optionally paired with a 2D floor plan |
| Data | JSON initially; SQLite if necessary |
| Transport | HTTPS REST; WebSocket/SSE only if needed |
| Development | Mac/Chrome, IWSDK emulator (IWER), physical Quest testing |

Use a web-first architecture. IWSDK and Unity are separate runtimes; Unity/Meta native SDK APIs do not automatically become available inside WebXR. Only introduce a native Unity application if a required feature is demonstrably blocked on the web and the team agrees to the trade-off.

| Platform | Intended support |
| --- | --- |
| Meta Quest 3 / Meta Browser | P0: immersive MR navigation and AI |
| Mac / Chrome | Development, emulator, map, AI, debug; no physical webcam-based WebXR AR tracking |
| iPhone / Safari or Chrome | P1: standard web map and assistant; do not rely on immersive WebXR AR |
| Android / Chrome | P1: standard web UI; P2: immersive AR if compatible |

The standard web experience does not automatically know indoor position. Use a manually selected starting location or a separate verified localization mechanism. Detect immersive AR support at runtime and retain a non-XR fallback. Verify permissions, browser/runtime support and HTTPS on the actual devices early.

## 6. Architecture

```mermaid
flowchart TD
    XR[IWSDK / WebXR client] --> Nav[Navigation engine]
    Web[Standard web UI] --> Nav
    XR --> API[Backend API]
    Web --> API
    Nav --> Map[Floor graph]
    API --> Agent[AI assistant]
    API --> Data[Airport data service]
    Agent --> Data
    Agent --> Command[Validated navigation command]
    Command --> XR
    Command --> Web
    Data --> Sources[Flight data / official sources]
```

Keep headset pose processing, coordinate transformations, rendering and route progress local to the client. A simple shared TypeScript navigation module is a suitable default; the backend may expose map data and destination search. If the team places routing on the backend, define a clear interface and avoid network calls per XR frame.

### Module responsibilities

- **XR client:** passthrough, world pose, calibration UI, floor markers, route progress, voice controls and spatial UI.
- **Navigation engine:** coordinate alignment, position snapping, route calculation, off-route detection, arrival and route state.
- **AI assistant:** conversational context, grounded Q&A, destination resolution and structured actions.
- **Airport data service:** flight records, POIs, service descriptions, source metadata, timestamps and simulated updates.
- **Standard web UI:** responsive map, chat, manual location selection and debug interface.

## 7. Indoor navigation design

### 7.1 Mapping the floor

Measure or obtain the floor plan. Define a metric coordinate system, walkable corridors, intersections and destination entrances. Represent them as graph nodes and edges. Do not route directly through walls or restricted areas. A full 3D scan is not needed for this MVP.

Example map (illustrative, not measured):

```json
{
  "floorId": "demo-floor-1",
  "units": "meters",
  "nodes": [
    { "id": "entrance", "x": 0, "z": 0 },
    { "id": "junction", "x": 0, "z": -10 },
    { "id": "gate_a1_node", "x": 8, "z": -10 },
    { "id": "pharmacy_node", "x": -5, "z": -10 }
  ],
  "edges": [
    { "from": "entrance", "to": "junction", "bidirectional": true },
    { "from": "junction", "to": "gate_a1_node", "bidirectional": true },
    { "from": "junction", "to": "pharmacy_node", "bidirectional": true }
  ],
  "destinations": [
    { "id": "gate_a1", "name": "Gate A1", "category": "gate", "nodeId": "gate_a1_node" },
    { "id": "pharmacy", "name": "Pharmacy", "category": "pharmacy", "nodeId": "pharmacy_node" }
  ]
}
```

Compute edge weights from measured distance, with optional accessibility or closure constraints. Store destination aliases for natural-language search. Use actual safe doorway/arrival locations rather than room centers behind walls.

### 7.2 Localization and calibration

Quest provides local six-degree-of-freedom tracking, not absolute coordinates in the building's floor plan. The essential task is mapping XR coordinates to floor-map coordinates.

Proposed MVP: two-point calibration.

1. Mark two measured points A and B on the real floor, sufficiently far apart to establish a reliable heading.
2. In XR, select the same physical points with a controller raycast or another verified input method.
3. Solve the planar rigid transform (yaw rotation + translation) from the map coordinate frame to the XR reference frame. Establish floor height using a supported floor reference or manual calibration.
4. Apply this transform to all map positions when rendering; invert it to obtain the user's map position from the headset pose.
5. Test against a third known point and reject or redo calibration if the mismatch is excessive.

Use meters in both frames; do not assume arbitrary scene units or coordinate conventions. Recalibrate on tracking loss, reference-space reset or excessive observed drift. A manual start position plus known heading is the simpler fallback. QR localization is optional and must not be a dependency for P0.

### 7.3 Route lifecycle

1. Obtain the current valid headset pose and convert it to map coordinates.
2. Project the user's location onto a valid nearby walkable graph segment (avoid snapping through walls).
3. Resolve the requested destination to a known destination ID.
4. Calculate the shortest allowed path.
5. Transform route points into XR world coordinates and render directional markers slightly above the floor.
6. Track progress; remove passed markers and render upcoming turns.
7. If the user leaves the route, reroute when confidence and distance thresholds permit.
8. Stop navigation on arrival, cancellation or invalid tracking. Show a recalibration prompt if location is unreliable.

The AI must never invent coordinates or calculate a route using free-form text. Routing is deterministic and validated against the floor graph.

## 8. AI assistant

The assistant should support both informational and action-oriented requests, e.g.:

- "Where is my gate?"
- "Take me to the nearest pharmacy."
- "How far is the restroom?"
- "Has my flight been delayed?"
- "What should I do if my flight is cancelled?"

Proposed tool contracts (names and final schemas to be agreed):

| Tool | Purpose |
| --- | --- |
| `get_flight_info(flight_id)` | Return current known flight status, gate, provenance and freshness |
| `find_destination(query)` | Resolve a place or service to known destination IDs |
| `find_nearest_service(category, position)` | Find the nearest reachable service on the graph |
| `start_navigation(destination_id)` | Emit a validated navigation action for the client |
| `stop_navigation()` | Cancel active navigation |
| `estimate_travel_time(destination_id, position)` | Estimate time using route length and explicit assumptions |
| `get_airport_information(query)` | Return source-grounded airport or passenger guidance |

The backend should return a structured assistant response with optional actions. Example contract:

```json
{
  "message": "Your demo flight departs from Gate A1. Follow the arrows.",
  "actions": [
    { "type": "START_NAVIGATION", "destinationId": "gate_a1" }
  ],
  "sources": [
    { "type": "synthetic", "label": "Demo flight dataset" }
  ]
}
```

The client validates destination IDs and action types before executing them. Ask for clarification if multiple destinations match. Avoid stating navigation has started until the client actually accepts the action. Missing or stale data must be reported honestly; never invent flight status, gate assignments, opening hours or passenger rights.

### Voice

Prefer push-to-talk initially: microphone -> STT -> agent/tool calls -> text response -> TTS. Test recording and audio playback inside an active Quest XR session. If voice fails, text input and manual POI selection must still work.

## 9. Data and trustworthiness

The challenge explicitly requires reliable sources and transparent treatment of missing or outdated information.

| Dataset | Plan | Status |
| --- | --- | --- |
| Demo floor geometry | Measured physical floor | TBD |
| Demo POIs | Real mapped locations with fictional airport labels | TBD |
| Flight records / gate updates | Synthetic, visibly labelled | Proposed |
| Airport services and guidance | Official airport sources or clearly labelled demo records | TBD |
| Passenger rights | Official regulator / EU sources, applicable jurisdiction specified | TBD |

Keep physical geometry separate from fictional airport data. Use source URLs, last-updated/retrieved timestamps, and a synthetic-data indicator where appropriate. Do not present a simulated gate change as a live airport event.

## 10. Team workstreams

| Workstream | Owner | Deliverable |
| --- | --- | --- |
| XR / rendering | TBD | Quest experience, tracking, arrows and interaction |
| Mapping / navigation | TBD | Measured graph, calibration transform, routing and progress |
| AI / voice | TBD | Agent, structured actions, microphone and TTS |
| Data / backend / web UI | TBD | APIs, sources, demo dataset, fallback/debug UI |

These are responsibilities, not an assumption that the team necessarily has four members. Agree on shared map and action schemas before parallel development.

### Suggested 24-hour schedule

| Elapsed time | Milestone |
| --- | --- |
| 0–2 h | Technical spike: Quest passthrough, world-stable marker, corridor tracking, microphone; agree map and API contracts |
| 2–8 h | Parallel development: mapping, calibration, route rendering, backend and AI tools |
| 8–14 h | Integrate a complete question-to-navigation flow |
| 14–19 h | Test full floor, drift, turns, rerouting and assistant grounding; add voice/fallbacks |
| 19–22 h | UI polish, demo scenario and reliability testing |
| 22–24 h | Rehearse pitch, prepare backup recording and fix blockers |

Schedule is indicative, not a verified estimate. Prioritize a working physical route over stretch features.

## 11. Acceptance criteria and testing

Proposed targets; record measured results rather than claiming success in advance.

- Quest displays spatial arrows that stay aligned when the user turns and moves.
- User can calibrate the floor and navigate to at least three destinations through multiple turns without crossing walls.
- The assistant answers a question using known data and initiates a valid route from a natural-language request.
- The system refuses or clarifies an unknown destination and marks unknown/stale data appropriately.
- Navigation can be cancelled, recalibrated and restarted.
- If implemented, a simulated gate change updates the destination and route correctly.
- Target calibration time: 30 seconds; target observed alignment error: <= 0.5 m at measured checkpoints; validate across the intended demo area before claiming either.
- Target route calculation: under 500 ms; target AI response: around 5 seconds where feasible; measure under actual test conditions.
- Demo conducted in a clear, controlled area with a spotter. No reliance on the application for collision avoidance or safety-critical navigation.

### Test matrix

| Test | Result |
| --- | --- |
| Quest launch / HTTPS / passthrough | TBD |
| Stable marker after turning and walking | TBD |
| Calibration at start and independent checkpoint | TBD |
| Route to each configured destination | TBD |
| Incorrect route / off-route recovery | TBD |
| AI navigation action and invalid destination | TBD |
| Source attribution and missing data | TBD |
| Microphone and spoken response in XR | TBD |
| Standard web fallback on Mac and phone | TBD |
| Full rehearsal across intended floor | TBD |

## 12. Demo flow

1. Introduce the real building floor as a simulated airport terminal.
2. Start the calibrated mixed-reality experience on Quest 3 and show the passenger's demo flight context.
3. Ask the assistant: "Where is my gate?" The AI resolves the gate and activates a real spatial route.
4. Walk through a corridor and at least one turn, showing that the arrows remain anchored to the environment.
5. Ask for a pharmacy or another POI and demonstrate the new route.
6. If ready, trigger a labelled simulated gate change and show rerouting.
7. Show a source-backed answer to a passenger question and/or an honest response when information is unavailable.

For the audience, provide a mirrored headset view or recording and optionally a standard web map. Have a backup recording, but distinguish it from the live demo.

## 13. Open decisions / questions

- [ ] Confirm project name, team members and repository.
- [ ] Choose and measure the demo floor; confirm safe walking boundaries and permission to use it.
- [ ] Select physical points representing gates and airport services.
- [ ] Confirm calibration approach after physical headset testing.
- [ ] Confirm whether Unity is required at all.
- [ ] Choose LLM API/model and verify access, structured outputs and tool support.
- [ ] Choose STT/TTS and verify microphone permissions on the actual device.
- [ ] Confirm backend language, deployment and HTTPS setup.
- [ ] Identify official airport information sources and prepare a synthetic flight dataset.
- [ ] Decide whether standard mobile web mode and gate-change notifications fit the remaining time.
- [ ] Agree acceptance criteria and final demo script.

## 14. Development references

- Meta Immersive Web SDK: https://iwsdk.dev/
- IWSDK repository: https://github.com/meta/immersive-web-sdk
- WebXR samples: https://immersive-web.github.io/webxr-samples/
- WebXR Device API: https://www.w3.org/TR/webxr/
- Three.js: https://threejs.org/docs/

## 15. Instructions for AI coding agents

- Treat this document as project context, not proof that features already exist. Inspect the repository and current implementation before making changes.
- Preserve the web-first MVP and avoid adding Unity, native apps or extra infrastructure without an explicit decision.
- Keep geometry, navigation algorithms, AI, data and UI modular. Use shared typed contracts across components.
- Never let the LLM produce arbitrary route coordinates; validate all actions and destinations.
- Keep simulated airport records clearly labelled and do not hardcode secrets or API keys in the frontend or repository.
- Provide deterministic tests for coordinate transforms, route calculation and destination/action validation. Verify physical XR behavior on the actual headset; emulator success alone is not sufficient.
- Prioritize minimal, working end-to-end functionality over feature count. Report limitations and unverified behavior explicitly.

**Core development priority:** physical tracking -> calibrated navigation -> AI actions -> voice -> UI polish -> optional platform extensions.
