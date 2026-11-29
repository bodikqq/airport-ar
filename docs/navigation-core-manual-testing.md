# Navigation Core Manual Testing

This is a short manual check for the platform-neutral assistant/navigation
core and the web integration. The map, the calibrated position, and the route
are synthetic demo data. None of this is a physically verified terminal route.

## Prerequisites

```powershell
npm run dev:api
npm run dev:web
```

Open `http://127.0.0.1:5173`. The page reports the API mode and shows a
labelled demo position. It does not have real headset tracking.

## Route change by text

1. Send `Take me to Gate A1`.
   Expected: a short confirmation, `Route state` shows `active`, target
   `Gate A1`, and one route with a distance and segment count.
2. Send `Change my route to Gate A2`.
   Expected: the target changes to `Gate A2`. The old route is replaced, not
   added next to the new one.
3. Send `Where is Gate A2?`.
   Expected: an informational answer with no navigation action and no route
   change.
4. Send `Stop navigation`.
   Expected: the route and target are cleared and the state reads `cancelled`.

## Route change by voice

Use the microphone button for the same commands:

- `Take me to Gate A2`
- `Change my route to Gate A1`
- `Zmeň mi trasu na bránu 2` (Slovak)
- `Stop navigation`

Expected: the recognized transcript goes through exactly the same
`AssistantService.sendMessage` path as typed text. The visible reply and route
state must match the text test.

## Failure and ambiguity checks

1. Send `Change my route to Gate 9`.
   Expected: the destination is reported as unknown in the demo data; the
   previous route stays active.
2. Send `Take me to the gate`.
   Expected: one clarification question listing Gate A1 and Gate A2; no action.
3. Stop the API, reload the page, and send a navigation command.
   Expected: the bundled fixture fallback is labelled; no real route is
   claimed.
4. The route planner failure path is covered by automated tests: closing
   `edge-help-gate-a2` makes Gate A2 unreachable while the old Gate A1 route is
   preserved.

## Automated checks

```powershell
npm run typecheck
npm run test
.venv\Scripts\python.exe -m pytest backend\tests -q
```

The shared-core tests cover EN/SK resolution, ambiguity, unknown targets,
missing position, no-path handling, old-route preservation, cancellation,
stale-response protection, and text/voice parity. Backend tests cover intent
versus information questions, EN/SK route-change commands, and concise mock
answers with provenance.
