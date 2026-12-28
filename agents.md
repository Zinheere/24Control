# 24control: Recommended Stack

The goal is **one repo, one package.json, one process, one SQLite file**. Nothing here needs a monorepo, a framework server, an ORM, or a state library.

## Stack at a glance

| Layer | Choice | Why |
|---|---|---|
| Runtime | Node 24 LTS (or Node 22.18+), TypeScript | Runs `.ts` files directly (type stripping), so there's no server build step. Use erasable syntax only (no `enum`). |
| HTTP + static | `node:http` + `sirv` | No web framework needed. You only serve the built client, `/health`, `/api/version`, and `/api/map`. |
| WebSockets | `ws` | Used for the upstream connection to 24data and for your own clients. |
| Validation | `valibot` (or `zod`) | Validates upstream messages and the JSON data files. The API is v0, so validate defensively. |
| Persistence | `better-sqlite3` (WAL mode) | One file, synchronous API, no daemon. Handles flight plans and strip state. |
| Client build | Vite + TypeScript | |
| Scope renderer | PixiJS v8 | Aircraft, map geometry, trails. |
| UI shell | Svelte 5 | Compiles to almost no runtime, which suits floating windows, strips, and panels. |
| Windows | Hand-written Svelte component (~100 lines) | Pointer-event drag/resize, z-order, minimize. A window library isn't worth the weight. |

## Layout

```
24control/
├─ package.json
├─ data/
│  ├─ airports.json              all airports, bounds, frequencies, topDowns
│  ├─ fixes.json                 VOR/fix/NDB points
│  └─ msas.json                  minimum sector altitude polygons and labels
├─ scripts/
│  └─ validate-data.ts           runs before deploy / in CI
├─ src/
│  ├─ shared/                    callsigns.ts, protocol.ts, schemas.ts, units.ts
│  ├─ server/
│  │  ├─ main.ts                 http + ws + wiring
│  │  ├─ upstream.ts             24data client, reconnect, adapter
│  │  ├─ cache.ts                aircraft, controllers, ATIS
│  │  ├─ data.ts                 loads and validates data/*.json
│  │  ├─ plans.ts                flight plan + strip store (SQLite)
│  │  └─ fanout.ts               1 Hz broadcast
│  └─ client/
│     ├─ scope/Scope.ts          Pixi: layers, BitmapFont, SVG outline, input
│     ├─ windows/                Window, StripBay, InfoPanel, TimerPanel, RunwayPanel
│     ├─ world-map.svg           island landmass/outline source (filled outer shapes)
│     ├─ airports/               optional ground diagrams
│     └─ store.svelte.ts         one small Svelte 5 reactive store
└─ var/ (gitignored, or outside the repo)
   └─ 24control.db
```

## Persistence across deploys

Keep the DB **outside the release directory**, for example `/var/lib/24control/24control.db`, set via a `DATA_DIR` env var. A `git pull` or redeploy never touches it.

```sql
CREATE TABLE flight_plans (
  realcallsign TEXT PRIMARY KEY,
  server       TEXT NOT NULL,        -- 'main' | 'event'
  plan         TEXT NOT NULL,        -- raw JSON from FLIGHT_PLAN
  received_at  INTEGER NOT NULL,
  last_seen_at INTEGER               -- updated while the aircraft is in ACFT_DATA
);
CREATE TABLE strips (
  realcallsign TEXT, airport TEXT, bay TEXT, position INTEGER, note TEXT,
  runway TEXT NOT NULL DEFAULT '', sid_star TEXT NOT NULL DEFAULT '',
  cleared_fl TEXT NOT NULL DEFAULT '', assr TEXT NOT NULL DEFAULT '',
  ifr_cleared INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT '',
  edits TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (realcallsign, airport)
);
```

- Write plans immediately on receipt, and load them into memory on boot.
- Purge plans whose aircraft has been missing for ~N minutes. This is a timer, not a cron.
- Plans only arrive live over WebSocket, so downtime means missed plans. Keep restarts short and the upstream reconnect fast.
- Strip state is optional to share. Keep **window layouts and filters in localStorage**, and keep only strip state that should sync between controllers on the server.

## The scope: PixiJS design

**Coordinates.** Use stud coordinates throughout, with a single `world` container that handles pan and zoom. Since −y is already north, no flipping is needed.

**Scene layers (bottom to top):**

1. `mapGeometry` (world-scaled): runways, taxiways, boundaries, range rings
2. `fixLayer` (world-positioned, screen-sized): fix symbols and names
3. `trailLayer`
4. `aircraftLayer`: target sprites
5. `labelLayer` (screen-space): datablocks and leader lines
6. `toolLayer`: measure tool, selection

**Crisp text at any zoom.** Don't scale text with the world. Keep text objects in a screen-space layer, and each frame set each label's position to `world.toGlobal(point)` with a fixed font size. Use Pixi's dynamic **BitmapText** for fixes and datablocks: it's the fastest option for hundreds of labels, and with `resolution = Math.max(2, devicePixelRatio)` it stays sharp. Always await `document.fonts.load('500 13px "JetBrains Mono Variable"', ...)` before `BitmapFont.install()` so mobile browsers don't rasterize the atlas with a fallback serif font, and use `"JetBrains Mono Variable"` (matching `@fontsource-variable/jetbrains-mono`). Cull labels for off-screen objects, and apply declutter by zoom level.

**Crisp lines at any zoom.** Draw geometry with `Graphics` using `pixelLine: true` for hairlines like range rings and boundaries. For island outlines, `Scope.ts` clones `<path>` and `<polygon>` shapes from `src/client/world-map.svg` (skipping `<defs>`/`<style>`, stripping `class`/`style`, setting `fill="none"` and `vector-effect="non-scaling-stroke"`).

**World map SVG conventions.** `src/client/world-map.svg` is loaded at runtime both as a tinted PixiJS fill sprite (replacing `fill: #1c1c1c` with `#ffffff` so theme tinting works) and as the SVG outline overlay. Keep each island as a single closed outer `<path>` or `<polygon>` with no inner hole subpaths or zero-area artifact specks. Outline thickness is adjustable from `0.1` to `1.0` px.

```json
{
  "icao": "IRFD",
  "name": "Rockford",
  "origin": { "x": -12000, "y": -8500 },
  "elevationFt": 1000,
  "runways": [
    { "id": "07L/25R", "a": [x, y], "b": [x, y], "widthStuds": 40, "heading": 70 }
  ],
  "taxiways": [{ "name": "A", "path": [[x, y], [x, y]] }],
  "aprons": [{ "polygon": [[x, y]] }],
  "frequencies": { "TWR": "...", "GND": "..." }
}
```

```json
[{ "id": "WIKKI", "x": -4200, "y": -18000, "type": "vor|fix|ndb" }]
```

## Fast, smooth aircraft movement

Data arrives at about 1 Hz, so smoothness is a client job:

- Keep per-aircraft `prev` and `curr` snapshots and **render about 1 s in the past**, interpolating position and heading. This is the smoothest approach and never overshoots.
- If a frame is late, dead-reckon from `groundSpeed` and `heading`. Convert with `studs/s = groundSpeed_gameKt × 0.5442765`, using the game-knot constant, since the field is in game knots.
- Rotate heading along the shortest arc (wrap at 360).
- Use one shared texture with plain `Sprite`s. A few hundred aircraft is trivial for Pixi, and `ParticleContainer` isn't needed unless you profile a problem.
- Keep trails as a small ring buffer per aircraft (about 20 points), drawn in one `Graphics` that's only rebuilt when new data lands, not every frame.
- Drive rendering from Pixi's ticker and data from socket events, with no shared mutation mid-frame.

## Client–server protocol

Keep it simple: JSON, one message per second.

```ts
type ServerMsg =
  | { t: "SNAPSHOT"; server: "main"|"event"; acft: Aircraft[]; plans: Plan[]; ctrl: Position[]; atis: ATIS[] }
  | { t: "TICK"; s: string; acft: Aircraft[] }          // callsign inside each item
  | { t: "PLAN"; plan: Plan }
  | { t: "CONTROLLERS"; d: Position[] }
  | { t: "ATIS"; d: ATIS }
  | { t: "STATUS"; upstream: "up"|"down"; stale: boolean };
```

- Start with full `TICK` frames. At roughly 100–200 aircraft they're small, and `permessage-deflate` shrinks them well. Only move to deltas if you measure a need.
- Each client sends `{ t: "SUB", server }` once to choose main or event. The server holds both caches, and only runs the event upstream stream if someone subscribes.
- Send a `STATUS` message when upstream drops so the UI shows a banner instead of silently freezing.

## Floating windows

Windows are plain DOM overlaid on the Pixi canvas, so they never fight the renderer for pointer events (set `pointer-events: none` on the overlay root and `auto` on windows).

- **Window.svelte**: title bar drag, edge resize, close/minimize, z-order on focus, position and size saved to localStorage, optional dynamic `title` prop (used for live counts).
- **UI scale**: `.overlay` uses `style:zoom={uiScale}` and `--ui-scale={uiScale}` (`0.7`–`1.6`, committed on slider release via `uiScaleDraft`). Divide viewport dimensions (`100vw`, `vh`, `window.innerWidth/Height`) and pointer coordinates by `uiScale` / `store.uiScale` in window dragging, resizing, context menus, and default positioning.
- **Control bar toggles**: toolbar window buttons (`DEP`/`ARR`/`ENR`, `Runways`, `Info`, `Stations`, `Timer`, `Settings`) toggle their window open/closed (closing if open and visible, restoring if minimized).
- **Online stations window**: fixed-width (`280px`, non-resizable) floating window starting top-right on load and session start, showing merged `Position` formatted as `AIRPORT_CODE` (e.g. `IOCC_CTR`), `Freq`, and `Username`.
- **Runways window**: non-resizable and sized tightly to its content (`max-content` width/height, `max-height: calc(70vh / var(--ui-scale, 1))` with scrolling for multi-airport CTR lists).
- **Strip bays**: local airport windows show Departures and Arrivals only. CTR windows merge each bay across all airports in the selected centre's `topDowns` and also show Enroute (aircraft within 60 NM of a top-down airport whose plan touches none of the merged airports; each aircraft is listed once). Classification comes from the plan: `departing === icao` is a departure and `arriving === icao` is an arrival.
- Strips are drag-sortable (native pointer events or a tiny sortable helper), with click-to-select that highlights the target on the scope, and vice versa.

## Upstream connection

- One `ws` connection to `wss://24data.ptfs.app/wss` with no `Origin` header, and `ws` doesn't send one by default.
- Reconnect with exponential backoff and jitter (1 s up to 30 s). While down, fall back to REST for `/controllers` and `/atis` at the documented intervals, and `/acft-data` every 3 s. Remember the 100 requests per 10 s global limit.
- Put all schema knowledge in `upstream.ts` so a breaking API change touches one file.

## Cloudflare Tunnel notes

Your server serves the built client and the WebSocket on a **single port**, so the tunnel needs just one ingress rule. Cloudflare closes idle WebSockets after roughly 100 s, but the 1 Hz tick keeps them active. Add a lightweight client `ping` every ~30 s so quiet sessions survive and dead ones get detected. Use a relative `wss://${location.host}/ws` URL on the client so dev and prod need no config.

## Dependencies

Runtime: `ws`, `sirv`, `better-sqlite3`, `valibot`, `@fontsource-variable/jetbrains-mono`
Client: `pixi.js`, `svelte`
Dev: `vite`, `@sveltejs/vite-plugin-svelte`, `typescript`, `@types/better-sqlite3`, `@types/node`, `@types/ws`

## Build order

1. `upstream.ts` + cache + broadcast, then a bare Pixi canvas with interpolated dots
2. JSON loading, vector airports and fixes, BitmapText labels, pan and zoom
3. SQLite plan store, Window component, strip bays
4. SVG → JSON extractor, filters, measure tool, chart viewer
5. Validate-data script in CI, reconnect tests

# 24data API: Developer Guide

**Base URL:** `https://24data.ptfs.app`
**WebSocket:** `wss://24data.ptfs.app/wss`
**Stability:** Version 0 (SemVer), provided as-is. Expect breaking changes.

---

## 1. Architecture Rules

**Server-side only.** The API's `Allow-Origin` header blocks browser cross-origin requests, so your backend must talk to 24data, never your frontend.

Typical flow:

```
24data API/WSS → Your server (cache) → Your clients (SSE / WSS / polling)
```

Your server should cache and fan out data, not act as a pass-through proxy. A pure proxy will hit rate limits once you have more than ~3 clients.

**Global limit:** 100 requests per 10 seconds across all `ptfs.app` domains.

---

## 2. REST Endpoints

| Route | Returns | Rate limit | Recommended poll |
|---|---|---|---|
| `GET /acft-data` | `AircraftData`, main server | 75/min | every 3s (20/min) |
| `GET /acft-data/event` | `AircraftData`, event server | Shared with `/acft-data` | every 3s |
| `GET /controllers` | `Position[]` | 45/min | every 6s (10/min) |
| `GET /is-controller/<discordId>` | `boolean` | 30/min | Don't poll; call on demand |
| `GET /atis` | `ATIS[]` | 45/min | every 6s (10/min) |

**Notes**
- Polling both aircraft routes at the recommended rate uses 40 of the shared 75 requests/min.
- `/atis` can return **503** if the ATC 24 Bot is offline and 24data has restarted. Handle it with retry/backoff.
- `/is-controller` is meant for verification (e.g. linking a Discord account), not continuous checking.

---

## 3. WebSocket (Preferred for Live Data)

Connect to `wss://24data.ptfs.app/wss`.

**Requirements**
- Max **3 connections** per client (you only need 1).
- The `Origin` header must be **unset or empty**, so browsers cannot connect; use a server.

**Message format**
```json
{
  "t": "EVENT_TYPE",
  "d": { },
  "s": "2025-12-23T02:47:37.067Z"
}
```
- `t`: event type
- `d`: payload (object or array)
- `s`: ISO 8601 timestamp, only sent with `ACFT_DATA` and `EVENT_ACFT_DATA`

**Event types**

| `t` | Payload | Frequency |
|---|---|---|
| `ACFT_DATA` | `AircraftData`, main server | ~1/sec |
| `EVENT_ACFT_DATA` | `AircraftData`, event server | ~1/sec |
| `FLIGHT_PLAN` | `FlightPlan`, main server | On submission |
| `EVENT_FLIGHT_PLAN` | `FlightPlan`, event server | On submission |
| `CONTROLLERS` | `Position[]` | On change |
| `ATIS` | `ATIS` for one airport | On update |

> Flight plans are **only available via WebSocket**, not REST.

**Minimal Node.js example**
```js
import WebSocket from "ws";

const ws = new WebSocket("wss://24data.ptfs.app/wss"); // no Origin header

ws.on("message", (raw) => {
  const { t, d, s } = JSON.parse(raw);
  switch (t) {
    case "ACFT_DATA":   /* update aircraft cache */ break;
    case "CONTROLLERS": /* update positions */      break;
    case "ATIS":        /* update one airport */    break;
    case "FLIGHT_PLAN": /* store/display plan */    break;
  }
});

ws.on("close", () => setTimeout(reconnect, 5000)); // reconnect with backoff
```

---

## 4. Data Types

### AircraftData
An object keyed by **callsign**.

```json
{
  "Shamrock-1337": {
    "heading": 290,
    "playerName": "PTC_Helper",
    "altitude": 3069,
    "aircraftType": "Airbus A380",
    "position": { "x": -10906, "y": -23349 },
    "speed": 299,
    "wind": "357/15",
    "isOnGround": false,
    "groundSpeed": 208.66,
    "isEmergencyOccuring": false
  }
}
```

| Field | Meaning |
|---|---|
| `heading` | Degrees; 360 = North |
| `playerName` | Roblox username of the pilot |
| `altitude` | Feet (1 stud = 1.8372 ft) |
| `aircraftType` | Aircraft type string |
| `position.x / y` | Studs from origin. **-y = North, -x = West** |
| `speed` | Game knots (airspeed) |
| `groundSpeed` | Game knots; includes altitude slowdown |
| `wind` | `"direction/speed"` in knots |
| `isOnGround` | Taxiing mode. **Optional; absent for helicopters** |
| `isEmergencyOccuring` | Emergency flag (note the spelling) |

### FlightPlan (WebSocket only)
```json
{
  "robloxName": "PTC_Helper",
  "callsign": "Shamrock-1337",
  "realcallsign": "Shamrock-1337",
  "aircraft": "A330",
  "flightrules": "IFR",
  "departing": "IMLR",
  "arriving": "IGRV",
  "route": "N/A",
  "flightlevel": "040"
}
```
- `callsign` is user-set; `realcallsign` should be the in-game callsign.
- `route` is `"N/A"` when unspecified.
- `flightlevel` is a string (e.g. `"040"`).

### Position[]
```json
{
  "holder": "AutumnHTDG",
  "heldSince": 1769281179031,
  "claimable": false,
  "airport": "IRFD",
  "position": "TWR",
  "queue": ["Orange12345", "TreelonsMusk"]
}
```
- `position` is `GND`, `TWR`, or `CTR` (CTR only for Area Control Centres).
- Unclaimed: `holder` and `heldSince` are `null`, `claimable` is `true`.
- `heldSince` is in ms since the Unix epoch.
- `queue[0]` is first in line.

### ATIS
```json
{
  "airport": "ISAU",
  "letter": "T",
  "content": "ISAU ATIS INFO T TIME 1922Z\n...",
  "lines": ["ISAU ATIS INFO T TIME 1922Z", "..."],
  "editor": "PTC_Helper"
}
```
- `lines` is just `content` split on `\n`.
- `editor` can be `null` if the bot can't determine who updated it.

---

## 5. Unit Conversions

The game uses non-realistic scaling, so convert carefully.

| Conversion | Value |
|---|---|
| Altitude | 1 stud = **1.8372 ft** |
| Distance | **3307.14286 studs = 1 NM** |
| Real knots from game knots | `real_kt = game_kt × 0.592172785` |
| Game knots → studs/sec (in-game) | 1 kt = 0.5442765 studs/s |
| Real knots → studs/sec | 1 kt = 0.918650795 studs/s |

**Key points**
- `speed` and `groundSpeed` are **game knots**, not real nautical miles per hour.
- Aircraft are slowed linearly above 2,000 ft. This shows in `groundSpeed` but **not** in `speed`.
- For ETA or distance calculations, convert to real knots first.

**Helper functions**
```js
const studsToNM  = (s) => s / 3307.14286;
const gameKtToKt = (k) => k * 0.592172785;
const distanceNM = (a, b) =>
  Math.hypot(a.x - b.x, a.y - b.y) / 3307.14286;
```

---

## 6. Best Practices Checklist

- ✅ Prefer **one WebSocket connection** over polling for aircraft data.
- ✅ Cache on your server and broadcast to clients (SSE, WSS, or cached polling).
- ✅ Leave the `Origin` header empty on WebSocket connections.
- ✅ Auto-reconnect on disconnect, with backoff.
- ✅ Handle `503` on `/atis` gracefully.
- ✅ Treat `isOnGround` as optional.
- ✅ Use `s` for data freshness checks on aircraft events.
- ✅ Respect the shared limit when polling both aircraft routes.
- ❌ Don't call the API from browser code.
- ❌ Don't poll `/is-controller`.
- ❌ Don't build a transparent proxy for your clients.
- ❌ Don't assume schema stability; validate fields defensively.

## DEV NOTES
- Increment version every prompt in `package.json` (and `package-lock.json` if present; this repo currently uses `bun.lock`).