# airfiber-web

Make and receive calls on a JioFiber or AirFiber voice line—both from a **web browser dialer** and from **code via a Twilio-style LAN Voice & Media Streams API** (plug in ElevenLabs, OpenAI Realtime, Deepgram, Pipecat, or your own app).

## Architecture (3-Container Monorepo)

Because Jio's IMS line allows **one active call at a time**, a single SIP gateway owns the Jio router connection and enforces a unified call lock across both browser tabs and programmatic API calls:

1. **`sip-gateway`** (`apps/sip-gateway`, port `8087`, host network):
   - Provisions temporary SIP credentials from the Jio router (`:8443`), runs the patched C++ PJSIP 2.17 helper (`native/sip_bridge.cpp`) with 16 kHz wideband PCM, DTMF send/receive, and instant `clear_audio` barge-in.
   - Enforces the global single-call lock (`ownerKind: "browser" | "api"`).
2. **`web-dialer`** (`apps/web-dialer`, port `8088`):
   - React + Nitro browser softphone with WebRTC audio (`@roamhq/wrtc` in Node 22).
   - Locks with a full-screen overlay whenever another tab **or** an API call is using the line.
3. **`voice-api`** (`apps/voice-api`, port `8089`, slim Bun-only image):
   - Twilio-style REST API (`/v1/line`, `/v1/calls`, `/v1/calls/:id/{hangup,dtmf,update,recording}`), fail-fast `409 Line Busy` when any browser or API call is active, inbound webhooks (`INBOUND_WEBHOOK_URL`), JSON call actions (`stream`, `play`, `gather`, `dtmf`, `pause`, `ring_browser`, `transfer_browser`, `reject`, `hangup`), and bidirectional Twilio-compatible Media Stream WebSockets (`pcm_16000` and `mulaw_8000`).
   - Persists call logs in SQLite (`bun:sqlite`) and optional stereo WAV recordings.

Shared protocol types, phone validation, and PCM/µ-law/WAV codecs live in `packages/protocol`.

## Quick Start (Docker Compose)

```sh
cp .env.example .env
# Set ROUTER_HOST, PUBLIC_IP, DEVICE_NAME, GATEWAY_SECRET, and optional INBOUND_WEBHOOK_URL
docker compose up --build -d
docker compose ps
```

- Browser dialer: `http://<PUBLIC_IP>:8088` (or `https://<PUBLIC_IP>:8443` with `docker compose --profile https up -d caddy`)
- Transactional Voice API: `http://<PUBLIC_IP>:8089/v1/line`

## Voice API Overview (LAN)

Create a Voice API key in the dashboard at `http://<PUBLIC_IP>:8089/keys`, then set `VOICE_API_KEY` to that value.

### Check Line Status
```sh
curl http://127.0.0.1:8089/v1/line \
  -H "Authorization: Bearer $VOICE_API_KEY"
```

### Place an Outbound Call (Fail-Fast `409 Line Busy`)
```sh
curl -X POST http://127.0.0.1:8089/v1/calls \
  -H "Authorization: Bearer $VOICE_API_KEY" \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: order-42' \
  -d '{
    "to": "+919876543210",
    "statusCallbackUrl": "http://192.168.29.50:3000/status",
    "actions": [
      { "action": "stream", "url": "ws://192.168.29.50:3000/stream", "encoding": "pcm_16000" }
    ]
  }'
```
Returns `201 Created` when dialing, or `409 Conflict` (`{ "code": "LINE_BUSY", "ownerKind": "browser" | "api" }`) if a call is already active.

### Use the official Twilio SDK

`voice-api` also implements Twilio's `/2010-04-01/Accounts/:accountSid/Calls.json` REST endpoints, Basic Auth (`AccountSid:API_TOKEN`), **TwiML XML** (`<Connect><Stream>`, `<Play>`, `<Gather>`, `<Pause>`, `<Reject>`, `<Hangup>`), and Twilio's Media Streams WebSocket protocol (`mulaw_8000` default for `<Stream>`, or `encoding="pcm_16000"`).

For the Twilio-compatible Calls endpoint, point the stock SDK at the Voice API before your first call request. Use your **airfiber-web API key** as the auth token.

```ts
import twilio from 'twilio'

const client = twilio('AC_LOCAL', process.env.TWILIO_AUTH_TOKEN!)
client.api.baseUrl = process.env.VOICE_API_URL!
const call = await client.calls.create({
  to: process.env.TO_NUMBER!,
  from: process.env.FROM_NUMBER!,
  twiml: '<Response><Pause length="2"/><Hangup/></Response>',
})
```

Set `VOICE_API_URL` to your Voice API URL, `TWILIO_AUTH_TOKEN` to the Voice API key, and `FROM_NUMBER` and `TO_NUMBER` to your Jio line and a test number. The runnable examples pause for two seconds after answer, then hang up.

- [Node example](examples/twilio-node-client.ts): `bun install --frozen-lockfile`, then `bun run examples/twilio-node-client.ts`. Uses `twilio@6.4.0`.
- [Python example](examples/twilio_python_client.py): `python -m pip install twilio==9.14.0`, then `python examples/twilio_python_client.py`. Uses `client.api.base_url` for the same override.

### Handle Incoming Calls via Webhook
Set `INBOUND_WEBHOOK_URL=http://192.168.29.50:3000/inbound`. On incoming PSTN calls, `voice-api` POSTs `{ event: "call.incoming", callId, from, to, direction }` (or Twilio form-encoded `CallSid`/`From`/`To` when `INBOUND_WEBHOOK_FORMAT=twilio`) and automatically accepts **either** JSON actions **or** TwiML XML (`<Response><Connect><Stream .../></Connect></Response>`).

See [`examples/echo-stream-server.ts`](./examples/echo-stream-server.ts) for a minimal runnable webhook + bidirectional Media Stream server.

## Develop Locally

```sh
bun install --frozen-lockfile
bun run build
bun run typecheck
bun test
```

## License and Attribution

`airfiber-web` uses the GPL-2.0-or-later license. The SIP implementation draws on the [jf-landline project](https://github.com/arnab8820/jf-landline) and PJSIP (GPL-2.0-or-later). Not affiliated with Reliance Jio.
