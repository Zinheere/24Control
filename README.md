# 24control

Live ATC scope for PTFS, fed by the [24data API](https://24data.ptfs.app).
One repo, one process, one SQLite file.

## Run

```bash
npm install
npm run validate        # check data/*.json

# development (two terminals)
npm run dev:server      # http + ws on :3000 (node --watch)
npm run dev:client      # Vite on :5173, proxies /ws and /api to :3000

# production
npm run build
npm start               # serves dist/client + /ws on one port (:3000)
```

Open http://localhost:5173 (dev) or http://localhost:3000 (prod).

## Environment

| Var | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP + WebSocket port |
| `DATA_DIR` | `./var` | Where `24control.db` lives. Point outside the release dir in prod, e.g. `/var/lib/24control` |
| `PLAN_TTL_MIN` | `10` | Purge a flight plan this long after its aircraft was last seen |

## Notes

- `better-sqlite3` is a native module. npm blocks its install script until approved: `npm install-scripts approve better-sqlite3`.
- Server code runs directly as TypeScript (Node type stripping): erasable syntax only, so no `enum`, namespaces or constructor parameter properties.
- `data/airports/IRFD.json` and `data/fixes.json` contain **placeholder geometry**. Replace with real stud coordinates (absolute, -y = north).

## Scope controls

On open, the centered setup screen lets you choose an airport and station before starting, or continue as an observer.
The client uses the main server; strip controls appear only after choosing a station, with Enroute available only to CTR positions.
Drag to pan, wheel to zoom, click a target to select. Click the ⌖ button on a strip to centre on its aircraft; double-click the callsign (like any other field) to edit it. A callsign edit only changes how that strip displays it and syncs between controllers.
Right-click an aircraft tag to toggle its full flight plan details. Right-click and hold elsewhere on the scope, then drag, to draw a measuring line: the distance sits at the middle and the heading from each end towards the other is shown beside that end. Pressing or releasing on an aircraft snaps that end to it, and it follows the aircraft while you hold. Releasing removes the line.
Settings opens as a resizable window with the existing display controls and a full color palette for the scope, interface, and status colors. Theme colors save locally, and Reset defaults restores the original palette; island-outline thickness remains adjustable from 0.5px to 2px.
Strip bays and the Info window are floating windows (drag, resize, minimise); layouts persist in localStorage.
Double-left-click an aircraft tag on the scope to reset its dragged position.
Strip bays show one flight per table row with callsign, aircraft, status, dep/arr, runway, SID/STAR, cleared/cruise FL, route, ASSR, and IFR-cleared columns. Status is controller-set rather than inferred from live aircraft data: departures default to PARKED and arrivals to INBOUND. Missing ASSR codes are automatically assigned as unique octal squawks and synced between controllers. Active emergencies display 7700, then return to the assigned code when the emergency clears. Optional runway autofill reads explicit runway mentions from ATIS and can be toggled in Settings; manually assigned runways take precedence.
The floating timer opens below Online stations when you start and can be reopened from the toolbar. It supports 15-, 30-, and 60-second presets, custom durations in seconds, pause/resume, and reset.

## Aircraft callsigns

Scope labels use a flight-plan callsign when one is available, otherwise they use the live in-game callsign. Common three-letter airline/operator codes followed by a flight number are rendered using their spoken name (for example, `AAL123` becomes `American 123`); the shared code-to-name data and `spokenCallsign` formatter are in [src/shared/callsigns.ts](src/shared/callsigns.ts). Add or update entries in `SPOKEN_CALLSIGNS` to support more operators. Unknown coded callsigns keep the supplied flight-plan name when present, or fall back to the in-game callsign.

The in-game callsign remains the internal aircraft key for selection, markers, trails, and flight-plan lookup; only the displayed scope label is formatted.

The app displays its version from `package.json` and checks `/api/version` once a minute. When the deployed version changes, a reload notice appears so controllers can refresh when convenient.
