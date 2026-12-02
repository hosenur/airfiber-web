# airfiber-web

airfiber-web is a browser phone for a JioFiber or AirFiber voice line. It runs beside the router on a Linux host and presents calling controls in a browser. Outgoing calling has been validated on a live line; full browser audio remains in testing.

## How it works

- Vite builds the React client, TanStack Router handles routes, and Intent UI supplies interface components.
- Nitro 3 serves the client and API with Bun. TypeScript handles router provisioning, call state, authentication, and WebRTC signaling. A Node.js worker runs the native WebRTC module because its libuv calls are not supported by Bun.
- A native PJSIP helper handles SIP over TLS and AMR audio. The helper exchanges JSON and PCM audio with the Bun process. There is no Python or Android runtime.

The router issues temporary SIP credentials. airfiber-web keeps them in memory and does not return them to the browser. Run the service on a LAN or trusted private network; browser microphone access also requires HTTPS or localhost.

## Configuration

Copy `.env.example` to `.env` and set:

| Variable | Purpose |
| --- | --- |
| `ROUTER_HOST` | Local address of the Jio router |
| `PUBLIC_IP` | LAN address of the Linux host for SIP media |
| `DEVICE_NAME` | Virtual device name used for router provisioning |
| `WEB_USER`, `WEB_PASSWORD` | Basic authentication for the phone API |
| `AUTO_ANSWER` | Set to `true` only if incoming calls should answer automatically |

`.env` is ignored by Git. Enter a test destination through the browser dialer; do not store personal numbers or router credentials in source files.

## Run

The Docker build compiles the native PJSIP helper and uses Nitro's Bun preset. On a Linux host connected to the router:

```sh
docker compose up --build -d
docker compose ps
```

The service uses host networking so SIP and RTP can reach the router. It listens on port `8088`. `/api/health` reports `sipReady` when the SIP line is registered. Open the page over HTTPS through a trusted reverse proxy to use the browser microphone.

For frontend development:

```sh
bun install --frozen-lockfile
bun run dev
```

`bun run typecheck`, `bun run test`, and `bun run build` also run in GitHub Actions. A development server without the native helper and router can render the UI but cannot place calls.

## License and attribution

airfiber-web is licensed under GPL-2.0-or-later. Protocol behavior was learned from the [jf-landline project](https://github.com/arnab8820/jf-landline) and an earlier local prototype; neither project's source is bundled here. The Docker build compiles [PJSIP](https://www.pjsip.org/licensing.htm), which is available under GPL-2.0-or-later or a commercial license. airfiber-web is not affiliated with Reliance Jio.
