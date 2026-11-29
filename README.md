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
credentials. Never expose provider credentials through `VITE_*` variables; the
Vite dev server only reads `AEROLENS_API_PROXY_TARGET` at build/serve time and
none of these values reach the browser bundle.

No `.env` file is required. `AEROLENS_MODE=mock` is the zero-credential
default: the API answers from the deterministic mock assistant and never calls
an LLM.

### Live mode

To call a real LLM, create a local `.env` (never committed) at the repository
root and set:

| Variable | Purpose |
| --- | --- |
| `AEROLENS_MODE=live` | Switches the backend to the live provider. |
| `AEROLENS_LLM_PROVIDER` | `perun` (default), `openai`, or `openai-compatible`. |
| `AEROLENS_LLM_BASE_URL` | OpenAI-compatible base URL, e.g. `https://api.telit-hackathon2026.com/v1`. |
| `AEROLENS_LLM_MODEL` | Model name, e.g. `deepseek-v4.1-flash`. |
| `AEROLENS_LLM_API_KEY` | Provider key. Falls back to `PERUN_API_KEY` when unset. |
| `AEROLENS_LLM_TIMEOUT_SECONDS` | Per-request provider timeout, default `20`. |
| `AEROLENS_CORS_ORIGINS` | Comma-separated extra CORS origins. Empty adds no CORS middleware; the Vite dev proxy keeps browser calls same-origin. |

Restart Uvicorn after changing `.env`. Verify with
`GET /api/v1/health`, whose `mode` field must read `live`. A missing key makes
live chat fail with a structured `503`; the deterministic mock path is
untouched.

POSIX shell:

```sh
AEROLENS_MODE=live \
AEROLENS_LLM_PROVIDER=perun \
AEROLENS_LLM_BASE_URL=https://api.telit-hackathon2026.com/v1 \
AEROLENS_LLM_MODEL=deepseek-v4.1-flash \
AEROLENS_LLM_API_KEY=... \
npm run dev:api
```

PowerShell:

```powershell
$env:AEROLENS_MODE = "live"
$env:AEROLENS_LLM_PROVIDER = "perun"
$env:AEROLENS_LLM_BASE_URL = "https://api.telit-hackathon2026.com/v1"
$env:AEROLENS_LLM_MODEL = "deepseek-v4.1-flash"
$env:AEROLENS_LLM_API_KEY = "..."
npm run dev:api
```

### Live flight data

The `get_airport_flights` tool has a provider-neutral HTTP adapter and a
60-120 second in-memory cache, but no live provider is enabled. The free
MyAirports, Aviationstack, and AirLabs checks did not produce usable KSC data
without a key; KSC coverage could not be confirmed. See
[flight-provider-verification.md](docs/flight-provider-verification.md) for the
request evidence, free-tier notes, and terms links.

These backend-only placeholders are reserved for a future verified adapter and
never reach the browser bundle:

| Variable | Purpose |
| --- | --- |
| `AEROLENS_FLIGHTS_PROVIDER` | Provider id for a future verified adapter. Unset or unknown keeps live flight data disabled. |
| `AEROLENS_FLIGHTS_API_KEY` | Provider key; never expose it through `VITE_*`. |
| `AEROLENS_FLIGHTS_BASE_URL` | Provider base URL for a future verified adapter. |

A configured provider value does not turn on network calls until a verified
adapter is wired in. Without one, the assistant returns an `unavailable`
contract result and points to the airline or airport.

### User-provided documents

User-document indexing is disabled by default. It is a separate, session-level
layer and never changes the curated corpus, its registry, or the shipped index.

| Variable | Purpose |
| --- | --- |
| `AEROLENS_ALLOW_USER_DOCS` | Set to `1` to enable the add/delete endpoints and load the user layer. Default `0`. |
| `AEROLENS_ADMIN_TOKEN` | Optional. When set, write endpoints require `X-AeroLens-Admin-Token: <token>` or `Authorization: Bearer <token>`. Browser callers must be given this header by the deployment; the dialog never stores it. |
| `AEROLENS_USER_SOURCES_DIR` | Optional storage override. Default `backend/data/user_sources/`, which is git-ignored. |

The browser reads `.txt`/`.md` files with `FileReader` or accepts pasted text.
The API accepts JSON only: `POST /api/v1/sources/user-documents` with
`{title, publisher?, url?, language?, text}` and
`DELETE /api/v1/sources/user-documents/{id}`. Limits are 300,000 characters per
document, 20 documents, and a 160-character title. A URL is stored as a label
only and is never fetched. User hits are marked `userProvided: true` and
`verified: false`; curated sources win near-duplicate conflicts and the conflict
is disclosed. When the server disables the feature, the dialog hides the add
form and explains why.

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
npm ci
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
at `/?runtime=1`. See the [Quest room scanning instructions](docs/floor-survey.md).

The xr-spike HTTPS dev server (`npm run dev` in `xr-spike`) proxies same-origin
`/api` to FastAPI, mirroring `web/vite.config.ts`. The target comes from
`AEROLENS_API_PROXY_TARGET` (loaded from the repository-root env, default
`http://127.0.0.1:8000`) and stays in the server config only. This lets a Quest
headset or any HTTPS browser on the LAN exercise API/chat calls from an HTTPS
origin instead of a blocked plain-HTTP request. Start FastAPI first, then open
the printed HTTPS Network URL and request `/api/v1/health`.

Integration with the foundation web client remains separate.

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

Approved source whitelist (available in both `mock` and `live` mode):

```powershell
Invoke-RestMethod http://127.0.0.1:8000/api/v1/sources/whitelist
```

It returns only registry entries with `approved_for_facts: true`, plus the
unfiltered registry counts so excluded and partial/unavailable sources remain
visible, the live-provider descriptor, and the user-document settings/list. The
web page has a **Source whitelist** button beside the chat input; its native
dialog shows verified and user-added sources, filters both sections, and shows
an error instead of a fixture when the API is unreachable.

User-document add/delete (available only with `AEROLENS_ALLOW_USER_DOCS=1`):

```powershell
$body = @{
  title = "My airport notes"
  text = "The observation deck is on the upper level."
} | ConvertTo-Json

Invoke-RestMethod `
  -Method Post `
  -Uri http://127.0.0.1:8000/api/v1/sources/user-documents `
  -ContentType "application/json" `
  -Body $body

Invoke-RestMethod `
  -Method Delete `
  -Uri http://127.0.0.1:8000/api/v1/sources/user-documents/user-abc123def456
```

Mock chat (PowerShell):

```powershell
$body = @{
  contractVersion = "1.0.0"
  message = "Where is Gate A1?"
  context = @{ conversationId = "demo-web-0001" }
} | ConvertTo-Json -Depth 4

Invoke-RestMethod `
  -Method Post `
  -Uri http://127.0.0.1:8000/api/v1/assistant/chat `
  -ContentType "application/json" `
  -Body $body
```

The same request in `curl` (works for both `mock` and `live` modes):

```sh
curl -s http://127.0.0.1:8000/api/v1/assistant/chat \
  -H 'Content-Type: application/json' \
  -d '{
    "contractVersion": "1.0.0",
    "message": "And what gate does the next flight leave from?",
    "context": { "conversationId": "demo-web-0001" }
  }'
```

`context.conversationId` must match `^[a-z0-9][a-z0-9._-]{1,63}$` and is
optional. Reuse one id across turns so a live provider keeps prior turns; the
web client generates a fresh `web-…` id per page load. In live mode the
response `mode` is `live`; the mock assistant ignores the id but still accepts
it.

The mock assistant is intentionally small and deterministic. It distinguishes
information questions (`Where is Gate A1?`) from explicit navigation commands
(`Take me to Gate A1`, `Change my route to Gate A2`, `Zmeň mi trasu na bránu 2`),
resolves EN/SK destination aliases, reports ambiguity, and handles
`STOP_NAVIGATION` plus the seeded `DEMO-100` flight. An explicitly unknown
`demoFlightId` returns no action and an unknown outcome for gate/status
questions. It does not call an LLM, start a route, or invent coordinates.

The web page now uses the platform-neutral `shared/src/core/` modules to keep
session navigation state, validate structured actions, replace an active route,
and ignore stale responses. It still uses a labelled synthetic calibrated
position; real headset tracking and XR rendering are not connected. See
[docs/navigation-core-manual-testing.md](docs/navigation-core-manual-testing.md).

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
  map validation, development fixtures, and the DOM-free assistant,
  navigation, route-planning, and voice-input core.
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
