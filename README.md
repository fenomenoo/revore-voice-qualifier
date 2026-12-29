# Revore Voice Qualifier

A Twilio Conversation Relay voice agent that answers calls for a Nigerian
solar installer, qualifies the lead (budget, property, load, timeline)
**before any quote**, books a site visit, and hands the installer a scored
lead summary.

Built for the Twilio Voice AI Hackathon (Track 1: Voice AI Agent).
This repo is the hello-world scaffold: real server, real Conversation Relay
protocol, rule-based qualification brain, full local mock call. No LLM key,
Twilio account or phone number needed to run it locally.

> Every missed call is a customer who called your competitor next.
> Revore answers, qualifies, books.

## Why

Solar installers in Nigeria lose jobs in the chat and on the phone: slow
replies, quotes sent before anyone knows the load or the budget, site
visits never confirmed. This agent fixes the first five minutes of that
leak. It never quotes a price on the call, because the right system
depends on load and roof. It qualifies, then books.

## How it works

```
Caller -> Twilio number -> POST /twiml
                              |
                              v
                    <Connect><ConversationRelay url="wss://host/relay">
                              |
              setup / prompt / interrupt / dtmf   (JSON over WebSocket)
                              v
                    Qualifier state machine
                    slots: property, area, ownership, load,
                           budget band, timeline, name, visit slot
                              |
                    text tokens back -> Twilio speaks them
                              |
                    end + handoffData (booking ref, score, slots)
                              v
                    GET /leads  installer summary
```

Conversation Relay handles speech-to-text, text-to-speech, turn taking and
barge-in. This server only exchanges JSON text messages; it never touches
audio.

### Qualification rules

- Slots fill in any order; the agent asks for the first missing one.
- Price questions get a scripted refusal plus a budget question. No quote,
  no savings guarantee, ever, on the call.
- The agent discloses it is an AI and that the call may be recorded.
- Visit is offered (tomorrow 10:00 or 14:00), read back, and only booked
  after the caller confirms. Booking reference is generated on confirm.
- Lead score 0-100: budget 30, timeline 25, ownership 15, load clarity 15,
  service area 15. Hot >= 70, warm >= 45, cold below. Renters without
  landlord permission, out-of-area and under-budget leads are flagged, not
  dropped.

The rule extractor in `src/qualifier.ts` is deliberately swappable: an LLM
extractor can fill the same `LeadSlots` shape later without changing the
flow, scoring or guardrails.

## Run locally (no credentials, no charges)

Requires Node 20+.

```bash
npm install
npm test        # unit tests: parsing, extraction, flow, scoring, TwiML
npm run mock    # full scripted call over a real local WebSocket
npm start       # server on http://localhost:8080
```

Then:

```bash
curl localhost:8080/health
curl localhost:8080/twiml    # TwiML Twilio would receive
curl localhost:8080/leads    # installer dashboard (HTML)
curl "localhost:8080/leads?demo=1"  # labelled demo leads for screenshots
curl localhost:8080/api/leads       # JSON leads + judge triggers
curl localhost:8080/judge           # judge call trigger form
```

`npm run mock` boots the server on an ephemeral port, plays a scripted
Lekki homeowner through qualification (including a "how much?" the agent
refuses), books tomorrow 10:00, and prints the installer lead summary.

## Configuration

Copy `.env.example` to `.env`. Everything has a local default; no secrets
are required for the mock or tests.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8080` | HTTP + WebSocket port |
| `PUBLIC_BASE_URL` | derived from Host | Public base URL used to build the `wss://` relay URL in TwiML |
| `INSTALLER_NAME` | `SunPeak Solar` | Fictional demo installer in the greeting |
| `AGENT_NAME` | `Ada` | Agent persona name |
| `RELAY_LANGUAGE` | `en-US` | Conversation Relay language |
| `RELAY_VOICE` / `TTS_PROVIDER` / `TRANSCRIPTION_PROVIDER` | unset | Optional Relay voice/STT overrides |

Twilio credentials (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`,
`TWILIO_PHONE_NUMBER`) are **not** used by this scaffold and must never be
committed. When wiring a real number, keep them in your host's secret
store.

## Wiring a real number later (not done here)

1. Deploy this server somewhere with a public `wss://` URL (TLS required).
2. Set `PUBLIC_BASE_URL=https://your-host` on the deployment.
3. In Twilio Console, set the number's Voice webhook to
   `https://your-host/twiml` (HTTP POST).
4. Call the number. Twilio fetches TwiML, opens the relay WebSocket, speaks
   the welcome greeting, and sends each caller utterance as a `prompt`.
5. Validate `X-Twilio-Signature` on the webhook before going public.

Note: Conversation Relay is not available on a bare Twilio trial; the
hackathon promo credit / upgraded account is the intended path. Nothing in
this scaffold spends money.

## Project layout

```
src/types.ts      LeadSlots, score types, service areas
src/qualifier.ts  slot extraction, flow, guardrails, scoring, summary
src/extractor.ts  SlotExtractor interface, optional LLM + rule fallback
src/dashboard.ts  lead dashboard, demo leads, judge trigger page
src/twiml.ts      <Connect><ConversationRelay> TwiML builder
src/server.ts     HTTP endpoints + /relay WebSocket protocol
src/mock.ts       scripted end-to-end mock call
submission/       demo script, Devpost draft, screenshots plan, checklist
test/             node:test unit tests
```

## Dashboard and judge trigger

`GET /` and `GET /leads` render the installer dashboard: lead cards, score
badge, budget, load, timeline, visit, flags, transcript and next action, with
hot/warm/cold filters. `GET /leads?demo=1` shows labelled fictional demo
leads for screenshots when no real call has landed yet. `GET /api/leads`
returns JSON.

`GET /judge` is the outbound trigger form for hackathon judges.
`POST /judge/call` validates international phone format and consent, applies
a honeypot and hourly rate limit, then records the request. Default
`JUDGE_CALL_MODE=mock` means no Twilio API call and no charge. Live calling
stays an owner gate after number, credit and consent checks.

## LLM extraction

Rules always run first. If `LLM_API_KEY`, `LLM_ENDPOINT` and `LLM_MODEL` are
set in the host secret store, an OpenAI-compatible model fills slot gaps as
JSON. Output is whitelist-sanitized into `LeadSlots`; timeout, HTTP error or
bad JSON falls back to rules. No key means pure rules and zero spend.

## Roadmap

- Persistent lead store
- SMS/WhatsApp lead summary and visit reminder
- Live outbound judge call after credit and consent test
- Nigerian English / light Pidgin understanding examples

## License

MIT. See [LICENSE](LICENSE).

## Deploy (public test)

WebSocket host required: Vercel serverless cannot hold the Conversation
Relay socket, so use Render free web service (supports WebSockets) via
the included `render.yaml`, or any Docker host via the `Dockerfile`.
Set `PUBLIC_BASE_URL=https://your-host` and, once a real Twilio number is
wired, `TWILIO_AUTH_TOKEN` in the host secret store: `/twiml` then
validates `X-Twilio-Signature` (HMAC-SHA1) and rejects bad signatures
with 403. With no token set it runs in open public-test mode.
Verify after deploy: `GET /health`, `POST /twiml`, `GET /leads`.
