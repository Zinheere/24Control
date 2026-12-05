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

Drag to pan, wheel to zoom, click a target to select. Double-click a strip to centre on its aircraft.
Strip bays and the Info window are floating windows (drag, resize, minimise); layouts persist in localStorage.
Strip order and notes sync to every controller through the server.
