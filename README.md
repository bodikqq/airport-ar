# AeroLens

AeroLens is a web-first airport assistant foundation for the TELIT Hackathon
"Ask the Airport" challenge. The repository includes the issue #2 web/API
foundation, shared contracts and mock assistant, plus a standalone Quest runtime,
guided floor survey and persistent-anchor relocalization. Physical survey and
anchor accuracy validation remain pending.

The fixture map is synthetic and illustrative. It is not a measured floor plan
and must not be used for physical navigation.

## Prerequisites

- Node.js 24.x
- npm 11.x
- Python 3.11

The package and Python dependency versions are exact pins. Dependency lockfiles
are produced by the coordinating dependency workflow and must not be
hand-edited. Install from the generated `backend/requirements.lock.txt`
snapshot. `backend/requirements.txt` and `backend/requirements-dev.txt` remain
the direct dependency inputs for future maintenance; update those inputs and
regenerate the lock rather than editing the lock by hand.

## Install

From the repository root:

```powershell
npm ci
python -m venv .venv
.venv\Scripts\python.exe -m pip install -r backend\requirements.lock.txt
```

Normal POSIX shell:

```sh
npm ci
python3 -m venv .venv
.venv/bin/python -m pip install -r backend/requirements.lock.txt
```

Copy `.env.example` to a local `.env` only when you need to change local
settings. The example contains empty backend-only placeholders, not usable
credentials. Never expose provider credentials through `VITE_*` variables.
No `.env` file is required for the default mock mode.

## Run

Use two terminals from the repository root.

Terminal 1, FastAPI:

```powershell
npm run dev:api
```

Terminal 2, Vite:

```powershell
npm run dev:web
```

Open `http://127.0.0.1:5173`. Vite proxies same-origin `/api` requests to
`http://127.0.0.1:8000` by default.

`npm run dev:api` uses the project `.venv` Python directly and reports an
actionable install error when the virtual environment is missing. Extra
arguments are forwarded to Uvicorn, for example
`npm run dev:api -- --port 8007`.

Plain HTTP localhost is suitable only for desktop local development.
`localhost` is a browser secure-context exception, but a Quest headset does not
gain that exception by opening a plain HTTP LAN address. Headset access needs a
verified HTTPS path from the #3 Quest runtime/passthrough work and an HTTPS
deployment with a same-origin reverse proxy to `/api` from #13. No ready-made
tunnel or headset URL is claimed here.

## Quest 3 Runtime Spike

The isolated [xr-spike](xr-spike/README.md) pins IWSDK 1.1.0 and provides an
HTTPS scene with a floor marker, pose/session adapter, recovery UI, and microphone
permission check. It has its own package and lockfile:

```sh
cd xr-spike
npm ci
npm run demo
```

Open the printed HTTPS Network URL in Meta Quest Browser. Basic AR entry,
passthrough, marker visibility, and stability during head turns were confirmed
by the user on 2026-11-28. Exact device versions, diagnostic values, measured
drift, and the remaining device checks are tracked in
[docs/quest3-runtime-validation.md](docs/quest3-runtime-validation.md).
The room demo at `https://<LAN_IP>:8081/` captures geometry from Quest Space Setup
and saves named locations with persistent anchors. Select an existing location
and enter AR to restore its saved geometry. Runtime diagnostics are available
at `/?runtime=1`. Run root `npm ci` before installing the spike. See the
[Quest room scanning instructions](docs/floor-survey.md).

## Checks

JavaScript and public-build checks:

```powershell
npm run check
```

That command runs shared/web TypeScript checks, Vitest, the Vite build, and the
public-output scanner. The scanner fails if `web/dist` is missing or contains
specific private configuration or credential markers. It does not use the
network.

For the isolated Quest spike, run `npm --prefix xr-spike run check`.

Backend tests:

```powershell
.venv\Scripts\python.exe -m pytest backend/tests -q
```

The tests use the canonical JSON Schemas directly in both TypeScript and Python.
No external service or provider key is required.

## Mock API

Health:

```powershell
Invoke-RestMethod http://127.0.0.1:8000/api/v1/health
```

Mock chat:

```powershell
$body = @{
  contractVersion = "1.0.0"
  message = "Where is Gate A1?"
} | ConvertTo-Json

Invoke-RestMethod `
  -Method Post `
  -Uri http://127.0.0.1:8000/api/v1/assistant/chat `
  -ContentType "application/json" `
  -Body $body
```

The assistant is intentionally small and deterministic. It resolves demo
destination aliases, `STOP_NAVIGATION`, and the seeded `DEMO-100` flight when no
conflicting flight context is supplied. An explicitly unknown `demoFlightId`
returns no action and an unknown outcome for gate/status questions. It does not
call an LLM, start a route, or invent coordinates.

When the local API is unreachable, including when Vite's proxy returns a
non-JSON 502/503/504 gateway response, the web page marks itself offline and
uses bundled map/chat fixtures for contract development. The chat fallback says
plainly that it is a static fixture rather than an answer to the submitted
message. Once the API returns a structured non-network error, that error is
shown instead of being replaced by a fixture.

## Boundaries

- `web/`: real non-XR page, same-origin API client, and a runtime-neutral
  adapter interface. No XR implementation or fake tracking.
- `shared/`: canonical Draft 2020-12 schemas, TypeScript contracts, semantic
  map validation, and development fixtures.
- `backend/`: FastAPI endpoints, independent Python contract validation, and a
  deterministic mock assistant.
- `docs/`: contract ownership/version workflow and pending workstream
  decisions.
- `scripts/`: local public-build inspection.

Keep pose processing, calibration transforms, routing, and rendering local to
the future client. The assistant may emit only validated navigation actions,
never route coordinates.

## Contracts And Decisions

See [docs/contracts.md](docs/contracts.md) for schemas, endpoints, coordinate
conventions, validation behavior, and the version-change workflow.

See [docs/workstreams.md](docs/workstreams.md) for module boundaries and pending
decisions. Open choices remain assigned to their validation issues; this
repository does not claim that providers, measured geometry, device runtime, or
hosting have been approved.

The original project context remains in
[project_details.md](project_details.md).

## Handoff

Before parallel implementation starts:

1. Confirm the contract steward and the issue where contract proposals are
   reviewed.
2. Run a clean dependency install and both test suites from the pinned inputs.
3. Confirm the #3 IWSDK/runtime and secure-context behavior on the target
   Quest.
4. Replace illustrative geometry only after the #4 floor survey/map and #5
   calibration work has measured, reviewed data. The preferred mapping approach
   is the implemented guided walking mode with waypoint marking on Quest;
   physical device validation and a measured map are pending. An annotated SVG
   is generated from captured points; a hand-drawn map is not required.
5. Confirm #13 deployment and HTTPS reverse-proxy details before advertising a
   headset URL.
