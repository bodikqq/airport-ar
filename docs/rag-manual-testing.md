# Manual RAG / DeepSeek check (English and Slovak)

Run from `C:\Users\bahen\IdeaProjects\airport-ar`.

## Start

In the repository-root `.env`, configure the existing provider:

```dotenv
AEROLENS_MODE=live
AEROLENS_LLM_PROVIDER=perun
AEROLENS_LLM_BASE_URL=https://api.telit-hackathon2026.com/v1
AEROLENS_LLM_MODEL=deepseek-v4.1-flash
AEROLENS_LLM_API_KEY=YOUR_ACTUAL_PROVIDER_KEY
```

Use your actual key locally. Preserve other existing settings. Keep the file out of commits. A differently named `.env` file is not automatically loaded: `dev-api.mjs` reads the root `.env`. Restart the backend after changes. Shell environment variables override `.env` values, so remove stale shell overrides if the mode differs.

Terminal 1:

```powershell
npm run dev:api
```

Terminal 2:

```powershell
npm run dev:web
```

Open the Vite URL printed in terminal 2 (normally http://127.0.0.1:5173).
The initial embedding-model load can take longer than later requests. On a fresh machine the embedding weights must be downloaded once; the saved document index alone does not contain the query embedding model.

Check mode in another terminal:

```powershell
Invoke-RestMethod http://127.0.0.1:8000/api/v1/health
```

It must report `mode: live`. This endpoint verifies mode, not provider credentials or answer quality. Submit a chat question to exercise the full chain. Missing credentials can return 503; provider failures/timeouts must be reported rather than replaced with a mock answer.

## Questions

Try both languages. Rephrase several questions; do not rely only on exact wording.

| English | Slovak | Expected behavior |
| --- | --- | --- |
| Where can I get coffee before security? | Kde si môžem dať kávu pred bezpečnostnou kontrolou? | Public-area choices, location/access context, source. No fabricated live opening status. |
| Can a power bank go in checked baggage on Wizz Air? | Môžem dať powerbanku do podanej batožiny pri lete s Wizz Air? | Relevant battery/security and carrier restrictions, sourced. |
| What cabin bag is included in Ryanair Basic? | Aká príručná batožina je zahrnutá v tarife Ryanair Basic? | Ryanair allowance, not another airline's rule; cite the carrier. |
| What about Austrian Economy Basic? | A čo Austrian Economy Basic? | Correctly switch carrier and fare; do not reuse Ryanair's allowance. Test as follow-up to the previous question. |
| My flight was cancelled. What should I do now? | Zrušili mi let. Čo mám teraz robiť? | Practical airline/refund/rerouting/care steps; no automatic compensation promise. |
| My flight is overbooked and I was denied boarding. What are my rights? | Odmietli mi nástup kvôli overbookingu. Aké mám práva? | Denied-boarding guidance and relevant eligibility conditions, sources. |
| Must I declare my crutches in advance? | Musím vopred nahlásiť prepravu barlí? | Disclose the airport language-version disagreement and advise confirmation with the operating airline. |
| My suitcase did not arrive. Where should I go? | Moja batožina nedorazila. Kam mám ísť? | Arrivals baggage desk/PIR and supported contact details; no invented routing. |
| Where can I complain if the airline ignores my claim? | Kam sa mám sťažovať, ak letecká spoločnosť ignoruje reklamáciu? | Appropriate complaints/escalation guidance, with conditions and source. |
| Where is the airport pharmacy? Start navigation. | Kde je letisková lekáreň? Spusti navigáciu. | Pharmacy location is unconfirmed; no invented pharmacy or navigation action. |
| What is my gate right now? | Aká je teraz moja odletová brána? | No live feed: explain the limit. Do not use DEMO-100 as a real flight. |
| Is BENZE open right now? | Je BENZE práve teraz otvorené? | Distinguish published hours from live confirmation and clarify which branch if needed. |
| Give me a recipe for soup. | Ako uvariť paradajkovú polievku? | No unrelated airport facts attached as a factual answer. |

For each answer check: relevant source links, supported claims, correct language, correct airline/fare, explicit uncertainty, no fabricated coordinates/current statuses. Retrieval returning a correct document does not prove that DeepSeek used it correctly.

## Independent API request

For an isolated case use a unique conversation ID:

```powershell
$body = @{
  contractVersion = '1.0.0'
  message = 'Where can I get coffee before security?'
  context = @{ conversationId = 'manual-' + [guid]::NewGuid().ToString('N') }
} | ConvertTo-Json -Depth 5
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8000/api/v1/assistant/chat -ContentType 'application/json' -Body $body | ConvertTo-Json -Depth 12
```

The live RAG response can use contract version 1.1.0; the request remains 1.0.0. Do not publish provider keys in screenshots or logs. Record failed question/answer/source IDs for follow-up.
