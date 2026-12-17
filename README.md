# CoBrowse

**Real-time collaborative browsing.** One person hosts a room and drives a **shared remote browser**; everyone else watches the same page, scroll position and clicks live. Guests are view-only by design.

> CoBrowse is **not** URL sharing and **not** a screen share of your own Chrome. Each room gets its own headless Chromium running **on the server**. The host's mouse and keyboard are forwarded to that browser, and its pixels are streamed to every participant.


**Stack:** React · TypeScript · Vite · Tailwind · Socket.IO · Node · Express · Playwright (Chromium) · Chrome DevTools Protocol · Zod · Vitest

---

## Features

- **Rooms with invitation links or short codes**: create a room, share it, and join from any browser.
- **Host-driven shared browser**: the host navigates, clicks, scrolls and types; every guest sees the result in real time.
- **Strict host/guest roles**: roles are derived on the server from a secret token, and guests can never send input.
- **Live participant list**, connection status, reconnecting state and clean session ending.
- **Host reconnect grace period**: if the host drops, the room waits (default 2 minutes) and the host can resume with their token.
- **Works on sites that block iframes**: a server-side browser is unaffected by `X-Frame-Options` and CSP `frame-ancestors`.
- **Hardened against SSRF**: a layered network policy stops the shared browser from reaching internal or private resources (see [Security](#security)).

## Quick start

**Requirements:** Node.js 20+ (developed and tested on Windows 10)

```powershell
npm install
npm run install:browsers     # downloads Chromium for Playwright
npm run dev                  # server on :3001, client on http://localhost:5173
```

1. Open http://localhost:5173 and create a room.
2. Copy the invitation link.
3. Open it in a second window (incognito or InPrivate) to join as a guest.

### Commands

| Command | What it does |
|---|---|
| `npm run dev` | Server and client with hot reload |
| `npm test` | Unit tests |
| `npm run test:e2e` | Real-Chromium and full-stack tests (needs Chromium installed) |
| `npm run typecheck` | TypeScript checks for both packages |
| `npm run build` | Production build of server and client |
| `npm start` | Serves the built client and API on :3001 (run `build` first, set `NODE_ENV=production`) |

### Configuration

All options are documented in `.env.example`. Common ones:

- **Smoother streaming on a weaker machine:**
  ```powershell
  $env:VIEWPORT_WIDTH=960; $env:VIEWPORT_HEIGHT=540; $env:SCREENCAST_QUALITY=50; $env:SCREENCAST_MAX_FPS=15; npm run dev
  ```
- **Browse a site on your own machine** (blocked by default): set `ALLOWED_ADDRESSES=127.0.0.1` and open `http://127.0.0.1:PORT`. Development only.
- **Invite people on your LAN:** set `HOST=0.0.0.0` and add your origin (for example `http://192.168.1.20:5173`) to `CLIENT_ORIGINS`.

---

## Architecture

```mermaid
flowchart LR
  subgraph Browsers
    H[Host UI]
    G1[Guest UI]
    G2[Guest UI]
  end
  subgraph Server["Node server (single process)"]
    API[Express: create / lookup]
    IO[Socket.IO]
    CS[ControlService<br/>authz, rate limit, URL policy]
    RM[RoomManager<br/>rooms, tokens, expiry]
    BS[BrowserSession per room]
    NG[netguard + pinnedFetch]
  end
  subgraph Chromium["Headless Chromium (per room)"]
    PG[Page]
  end
  H -- "input:mouse / input:key / nav:*" --> IO
  G1 -- "room:join" --> IO
  G2 -- "room:join" --> IO
  IO --> CS --> RM --> BS
  BS -- "CDP Input.dispatch*" --> PG
  PG -- "CDP Page.screencastFrame (JPEG)" --> BS
  PG -- "every http(s) request" --> BS --> NG
  NG -- "validated, IP-pinned fetch" --> Web[(Internet)]
  BS -- frames, nav state --> RM -- "room channel broadcast" --> IO
  IO -- "frame + room:state" --> H & G1 & G2
```

### Why not iframes?

Many sites send `X-Frame-Options` or CSP `frame-ancestors`, and the same-origin policy stops the host's page from reading or scripting a cross-origin iframe, so scrolls and clicks cannot be mirrored reliably. A server-side browser has none of these constraints, and the host's actions become real input events whose result every guest sees.

### How the stream works

`BrowserSession` calls CDP `Page.startScreencast` (JPEG, default quality 60, 1280x720). Chromium sends a frame only when pixels change, and sends the next one only after `Page.screencastFrameAck`. The server **delays the ack** until the minimum frame interval (`SCREENCAST_MAX_FPS`, default 20) has elapsed. That single mechanism caps the frame rate and bounds memory, because Chromium never has more than a couple of frames in flight. Frames are broadcast with `volatile.emit`, so a slow client skips frames instead of buffering them. The newest frame is cached for late joiners, and the client draws only the most recent decoded frame.

### Input handling

The client sends coordinates **normalised to 0..1** and the server scales them to the real viewport, so the host's window size or zoom can never skew a click. Mouse and wheel use CDP `Input.dispatchMouseEvent`. Keys go through Playwright's keyboard with correct virtual-key codes; non-ASCII characters are inserted as text, and keys outside an allow-list are dropped. Under load, mouse moves are coalesced to the latest one and scroll deltas are summed, so no backlog of stale input builds up. Clicks are never dropped.

### Socket.IO events

| Event | Who | Notes |
|---|---|---|
| `room:join {room, name, hostToken?}` | anyone | The role is **derived by the server** from the token, never sent by the client. |
| `input:mouse`, `input:key` | host only | Lossy and rate-limited. |
| `nav:goto`, `nav:back`, `nav:forward`, `nav:reload` | host only | `nav:goto` passes the URL policy. The server acknowledges once navigation starts; progress arrives through the stream and state. |
| `room:end` | host only | Ends the room for everyone. |
| `room:state`, `frame`, `room:ended`, `room:replaced` | server to room | State holds names and navigation only, never credentials. |

### Room lifecycle

A new room is `host-away` until the creator's socket joins with the host token, then `active`. If the host disconnects, the room goes `host-away` for `HOST_GRACE_MS` (default 2 minutes) and the host can return with the token; a second tab takes over and the first is displaced. Rooms end when the host ends them, the host does not return, they sit idle, they exceed their maximum age, the browser crashes, or the server shuts down. Ending a room closes its browser and disconnects everyone. Ended ids are remembered for 10 minutes so late joiners see "session ended".

---

## Security

### Authorization

Room ids are 128-bit random. Host tokens are 256-bit random, returned once to the creator, stored server-side only as a SHA-256 hash, compared in constant time, kept in `sessionStorage` (never in a URL), and never broadcast. Every host-only event goes through `ControlService`, which checks the **socket id** against the room's current host. Short join codes (about 39 bits) are protected by rate limiting.

### Socket.IO and HTTP hardening

- Every payload is parsed by a `.strict()` Zod schema (unknown keys, wrong types, NaN/Infinity and out-of-range values are rejected).
- Inbound messages are capped at 16 KB; sockets join a room channel only after a successful `room:join`.
- Per-socket token-bucket rate limits, with repeated violations disconnecting the socket.
- The handshake `Origin` must be in `CLIENT_ORIGINS`.
- Helmet with a strict CSP, a 1 KB JSON body limit, origin checks and per-IP rate limits on room creation and lookup, generic error messages, and a logger that redacts sensitive keys.

### SSRF defense (layered)

The threat: a host trying to make the server's browser reach internal resources (cloud metadata, localhost services, the LAN), or a malicious website attempting the same through redirects, subresources or DNS rebinding.

1. **Destination policy** (`netguard.ts`): http/https only; no credentials in URLs; port allow-list; hostname deny-list (`localhost`, `*.local`, `*.internal`, metadata names); and **every resolved IP** must be globally routable. Private, loopback, link-local, CGNAT, multicast and reserved IPv4 ranges are blocked. IPv6 is allow-list based and IPv4-mapped addresses are unwrapped. If *any* DNS answer is blocked, the request is refused. Numeric obfuscations like `2130706433` or `0x7f.1` are normalised before checking.
2. **Every request is intercepted** and performed by the *server*, not by Chromium. Chromium receives bytes through `route.fulfill`, so it never opens a socket for page content.
3. **DNS-rebinding defense:** the hostname is resolved once and the socket is opened to **that validated IP** through a custom `lookup`. TLS still verifies the certificate for the hostname, and there is no second lookup to flip.
4. **Redirects:** Chromium does not route the follow-up of a fulfilled 3xx back through the interceptor, so the server never hands it a raw redirect. Subresource redirects are followed server-side with every hop re-validated and cookies dropped on cross-origin hops. Navigation redirects become a tiny page that calls `location.replace(target)`, which is a fresh, validated navigation.
5. **Backstop:** Chromium runs with `--proxy-server` pointing at a dead port and loopback *not* exempt, so anything that bypasses interception fails, even `ws://127.0.0.1`. WebSockets are closed explicitly, and WebRTC and QUIC are disabled.
6. **Other controls:** downloads refused, permissions denied, service workers blocked, dialogs dismissed, popups folded into the single shared tab, response size and time caps, no remote-debugging port (Playwright uses a pipe), and the Chromium sandbox enabled unless `CHROMIUM_NO_SANDBOX=true`.

### Deployment note

An application-level egress filter cannot stop a *public* host that proxies to something internal, and hostname resolution trusts the server's DNS resolver. Before deploying anywhere shared, add OS-level isolation (a network namespace or firewall rules denying the process access to RFC1918 and metadata ranges).

---

## Testing

| Area | Coverage |
|---|---|
| SSRF guard, pinned fetch, tokens, rate limiter, key allow-list, room manager, host-only control service | 132 unit tests |
| Real Chromium: screencast, click/wheel/keyboard input, navigation, Back/Forward, popups, cookies, gzip, download refusal, and blocking of redirects, subresources, `fetch()` and WebSockets to internal targets | 18 end-to-end tests |
| Client input and validation logic (coordinate mapping, key mapping, name and room-code parsing) | 9 tests |
| Socket.IO payload schemas and full-stack socket flow (create, join, guest rejection, host reconnect, end session, browser teardown) | 14 full-stack end-to-end tests (payload schema tests are part of the unit suite) |
| Manual | Host and guest in separate browser sessions (normal + InPrivate) navigating a heavy real-world site, guest view-only enforcement, participant list |

All 173 automated tests pass (132 server unit, 9 client, 18 real-Chromium, 14 full-stack). Run them with `npm test` and `npm run test:e2e`.

## Design trade-offs and limitations

CoBrowse streams JPEG frames, which keeps the architecture simple and works on any site, at the cost of some limits:

- **Streaming:** fixed resolution, visible compression, around 20 fps at best, and bandwidth that scales with guest count. Heavy pages can feel choppy on CPU-only machines because Chromium renders in software.
- **Resources:** each room runs its own Chromium (default cap: 5 rooms). Playwright disables Chromium's HTTP cache while interception is active, so revisited pages refetch assets.
- **Not supported:** audio, meaningful video playback, WebSocket-based sites (blocked on purpose), file uploads/downloads, IME input, host clipboard forwarding, and touch scroll gestures (touch maps to clicks).
- **Bot detection:** sites that block headless or datacenter traffic will block the shared browser too.
- **State:** in-memory, single-process, so no horizontal scaling or persistence.

## Roadmap

- Per-room network namespaces or a filtering egress proxy
- WebRTC video transport in place of JPEG over WebSocket
- Server-side cache for static assets
- Adaptive quality per client
- Redis-backed room registry with sticky routing
- Playwright UI test suite for the React app
- Metrics: frame rate, queue depth, per-room CPU

## Project layout

```
cobrowse/
  client/            React + Vite + Tailwind UI
  server/
    src/security/    netguard (SSRF), pinnedFetch, tokens, rateLimiter
    src/browser/     BrowserSession (Playwright + CDP), key allow-list
    src/rooms/       RoomManager, ControlService
    src/socket/      Zod schemas, Socket.IO handlers
    src/http/        Express app
    test/            unit tests; test/e2e: real-Chromium and full-stack
  .env.example
```

## License

MIT. See [LICENSE](LICENSE).