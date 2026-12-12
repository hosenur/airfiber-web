# airfiber-web

Make and answer calls on a JioFiber or AirFiber voice line from a web browser. Run airfiber-web on a Linux host on the router's local network. The browser uses its microphone and speakers. You don't need an Android device or a separate phone server.

## What works

We tested outgoing calls, incoming calls, and two-way browser audio on a live AirFiber line. The browser opens the microphone when you place or answer a call and releases it when the call ends. The dialer keeps the most recent 100 calls. Docker Compose stores the history in the `call-history` volume.

## One call at a time

Parallel calling isn't supported. In our two-phone test, the first call dropped while the second was connecting. The second call ended with SIP `480 Temporarily Unavailable` before it could play its test audio. We did not verify simultaneous audio on both calls. The SIP helper now allows one call at a time.

The browser tab that places or answers a call controls it. Other tabs and devices show a full-screen message until the call ends or the owner leaves. If the call is still connected after the owner closes the tab, select **Join call audio** to resume it from another tab.

## Set up the web phone

On the Linux host, copy the example configuration:

```sh
cp .env.example .env
```

Set these values in `.env`:

| Variable | What to set |
| --- | --- |
| `ROUTER_HOST` | The Jio router's local address. |
| `PUBLIC_IP` | The Linux host's local address. The router uses it for call audio. |
| `DEVICE_NAME` | The name to use when requesting SIP credentials from the router. |
| `AUTO_ANSWER` | Keep this `false` to answer calls yourself. Set it to `true` to answer automatically, then click **Join call audio** in the browser to talk. |

Start the service:

```sh
docker compose up --build -d
docker compose ps
```

The container uses host networking and listens on port `8088`. It registers with the router at startup, even if no browser is open. When the line is ready, type a number and press **Enter** or select **Call**. For landlines, include the full area code, starting with `0` for domestic dialing. `/api/health` reports the registration state as `sipReady`.

The dialer has no login. Keep it on a trusted local network. Use HTTPS or localhost for microphone access. The router issues temporary SIP credentials. The server keeps them in memory and never sends them to the browser.

### Local HTTPS

Use an existing HTTPS reverse proxy or start the included Caddy service. Caddy listens on the address in `PUBLIC_IP` on port `8443`:

```sh
docker compose up -d caddy
docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt ./airfiber-root.crt
```

Install and trust `airfiber-root.crt` on each device that will use the dialer. Open `https://<PUBLIC_IP>:8443` and grant microphone access when prompted. Keep the `caddy-data` volume so devices don't have to trust a new certificate authority after a container replacement.

### If the line goes offline

The dialer shows the last registration error and when it will retry. PJSIP retries brief connection failures. If registration stays down, the app waits for the line to go idle and restarts the SIP helper with fresh router credentials. The pause between provisioning attempts starts at 5 seconds and can grow to 5 minutes. When the router refuses the connection on its provisioning port `8443`, the pause is capped at 30 seconds.

To see registration and retry events, run:

```sh
docker compose logs --timestamps webphone
```

## How it works

Nitro runs on Bun and serves the React dialer. A Node.js worker exchanges browser audio over WebRTC. The C++ helper uses PJSIP for call setup over TLS and handles the AMR audio used by the voice line. The server passes raw audio between the two processes.

## Develop locally

```sh
bun install --frozen-lockfile
bun run dev
```

You can work on the dialer without a Jio router. To place calls, you need the native SIP helper and a registered line. GitHub Actions runs the type checker and tests and builds the app and Docker image.

## License and attribution

airfiber-web uses the GPL-2.0-or-later license. The SIP implementation draws on the [jf-landline project](https://github.com/arnab8820/jf-landline) and an earlier local prototype. This repository does not include their source code. [PJSIP](https://www.pjsip.org/licensing.htm) is available under GPL-2.0-or-later or a commercial license. airfiber-web is not affiliated with Reliance Jio.
