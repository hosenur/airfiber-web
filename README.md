# Jio web phone

A browser phone for a JioFiber or AirFiber voice line, running on a Linux host beside the router. This repository is a Node.js rebuild of an earlier Python prototype. It is under development and cannot place calls yet.

## Architecture

- Vite builds the React client. TanStack Router owns client routes. Intent UI supplies accessible components.
- Nitro 3 serves the client and HTTP API in one Node.js process.
- A native PJSIP bridge will handle SIP over TLS, AMR media, and Jio-specific headers. Node.js will own provisioning, call state, WebRTC signaling, and the browser audio bridge.

The app runs on the LAN or a trusted private network. It fetches temporary SIP credentials from the router and must never write them to disk or return them to the browser.

## Source notes

Protocol behavior was learned from the [jf-landline project](https://github.com/arnab8820/jf-landline) and the earlier local web phone. No Android application or source from jf-landline is bundled here. PJSIP is [GPL-2.0-or-later or commercially licensed](https://www.pjsip.org/licensing.htm); the distribution license for this project will be settled before a public release.

## Development plan

1. Establish the Node.js, Nitro, Vite, React, Router, and Intent UI foundation.
2. Port router provisioning and test it without logging credentials.
3. Add the native SIP bridge and validate registration, outgoing calls, and incoming calls on a Jio line.
4. Connect browser audio, add playback, and run end-to-end call checks.

Commits follow those boundaries so each step can be reviewed independently.

## Run the current scaffold

```sh
bun install --frozen-lockfile
bun run dev
```

The Docker build uses Nitro's `bun` preset. `docker compose up --build` runs the container on the host network, which the SIP bridge will need to reach the local Jio router. The current health route returns `sipReady: false` until calling support is implemented.
