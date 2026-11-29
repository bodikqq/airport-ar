# Free KSC Flight Provider Verification

Date: 2026-11-29

This note records the Step 0 checks run before implementing the live flight
tool. No provider API key was available in the environment or repository.

## Requests

| Candidate | Request | HTTP result | KSC coverage evidence | Key required |
| --- | --- | --- | --- | --- |
| MyAirports | `GET https://myairports.online/api/airports/KSC/arrivals` | `403` Cloudflare "Just a moment..." HTML challenge | Public KSC page exists at `/airport/KSC`, but the API response was not reachable | Not documented in an accessible developer page |
| MyAirports | `GET https://myairports.online/api/airports/LZKZ/arrivals` | `403` Cloudflare HTML challenge | No usable ICAO API response | Not documented |
| Aviationstack | `GET https://api.aviationstack.com/v1/flights?dep_iata=KSC` | `401` JSON `missing_access_key` | Global airport coverage, but KSC could not be confirmed without a key | Yes, `access_key` |
| Aviationstack | `GET https://api.aviationstack.com/v1/flights?dep_icao=LZKZ` | `401` JSON `missing_access_key` | KSC could not be confirmed without a key | Yes, `access_key` |
| AirLabs | `GET https://airlabs.co/api/v9/schedules?dep_iata=KSC` | `200` with JSON `{"error":{"message":"Missing api_key"}}` | No data returned, so KSC coverage was not confirmed | Yes, `api_key` |
| AirLabs | `GET https://airlabs.co/api/v9/schedules?dep_icao=LZKZ` | `200` with JSON `{"error":{"message":"Missing api_key"}}` | No data returned, so KSC coverage was not confirmed | Yes, `api_key` |

## Free-tier notes

- **MyAirports**: HTTPS is used by the public site. The `/developers` and
  `/terms` paths rendered the public home page rather than accessible API or
  terms documentation. No free-tier limit or API-key policy could be verified.
  Its public KSC page is not an API and was not scraped.
- **Aviationstack**: the published Free plan lists 100 requests per month,
  non-commercial use, real-time flights, full aviation data, and HTTPS
  encryption. Terms: <https://www.ideracorp.com/legal/APILayer#tabs-2>.
  KSC-specific coverage and gate/terminal availability still need a key-backed
  check.
- **AirLabs**: the schedules documentation lists a 50-row maximum for Free keys
  per airport query and supports `dep_iata`, `dep_icao`, `arr_iata`, and
  `arr_icao`. The pricing page is JavaScript-rendered, so the monthly quota was
  not verified from the page. Terms:
  <https://airlabs.co/terms-of-service>.

## Result

No candidate returned usable unauthenticated KSC timetable data. A free
Aviationstack key is the most plausible next provider to test because HTTPS is
included in the published Free plan, but its KSC coverage was not proven here.
Per the task rules, the implementation therefore stops at the provider-neutral
`HttpFlightBoardProvider` interface with a disabled default provider. It makes
no live flight network calls unless a future verified provider adapter is
explicitly wired in.

## Demo impact

- The assistant returns a contract-valid `unavailable` live-flight result and
  points the passenger to the airline or airport.
- `DEMO-100` remains synthetic and cannot answer a real-flight question.
- A future key-backed Aviationstack trial is limited to 100 requests per month
  and non-commercial use, so the 60-120 second cache is important for a demo.
