import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import sirv from "sirv";
import * as v from "valibot";
import { ClientMsg } from "../shared/protocol.ts";
import type { Plan, Server } from "../shared/protocol.ts";
import type { Aircraft, FlightPlan, Strip } from "../shared/schemas.ts";
import { distanceNM } from "../shared/units.ts";
import { Cache } from "./cache.ts";
import { PlanStore } from "./plans.ts";
import { Fanout, type Client } from "./fanout.ts";
import { Upstream } from "./upstream.ts";
import { loadMapData } from "./data.ts";

const ROOT = join(import.meta.dirname, "../..");
const PORT = Number(process.env.PORT ?? 3000);
const DATA_DIR = process.env.DATA_DIR ?? join(ROOT, "var"); // keep the DB outside the release dir in prod
const PLAN_TTL_MS = Number(process.env.PLAN_TTL_MIN ?? 10) * 60_000;
const { version: APP_VERSION } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
  version: string;
};

const cache = new Cache();
const plans = new PlanStore(DATA_DIR);
const fan = new Fanout(cache, plans);
const mapData = loadMapData(join(ROOT, "data"));
const mapJson = JSON.stringify(mapData);
console.log(`[data] ${mapData.airports.length} airports, ${mapData.fixes.length} fixes, ${mapData.msas.areas.length} MSA areas`);
console.log(`[db] ${plans.plans.size} plans, ${plans.strips.size} strips restored`);
// Restored plans carry timestamps from before the downtime; give them a fresh expiry window.
plans.markAllSeen();

/** An aircraft counts as arrived when it is on the ground this close to its arrival airport. */
const ARRIVED_RADIUS_NM = 4;
const normCode = (code: string | undefined) => (code ?? "").trim().toUpperCase();

/** The aircraft flying a plan: by callsign first, then by the pilot's Roblox name (as PlanStore.touch does). */
function aircraftFor(server: Server, key: string, plan: FlightPlan): Aircraft | undefined {
  const fleet = cache.acft[server];
  const direct = fleet.get(key);
  if (direct) return direct;
  const pilot = plan.robloxName.trim().toLowerCase();
  if (!pilot) return undefined;
  for (const [callsign, ac] of fleet) {
    if (plans.plans.has(callsign)) continue;
    if (ac.playerName.trim().toLowerCase() === pilot) return ac;
  }
  return undefined;
}

function hasArrived(old: Plan, strip: Strip): boolean {
  if (strip.status === "LANDED") return true;
  const airport = mapData.airports.find((a) => normCode(a.icao) === normCode(old.plan.arriving));
  const ac = aircraftFor(old.server, old.plan.realcallsign, old.plan);
  return !!airport && !!ac && ac.isOnGround === true && distanceNM(ac.position, airport) <= ARRIVED_RADIUS_NM;
}

/**
 * A new plan replaces the old one for the same callsign. If the old flight had already arrived, its
 * arrivals strip is finished with, so delete it instead of leaving its state to bleed into the next flight.
 */
function dropArrivedStrips(old: Plan) {
  for (const strip of plans.stripsFor(old.plan.realcallsign)) {
    if (strip.bay !== "arr" || normCode(strip.airport) !== normCode(old.plan.arriving)) continue;
    if (!hasArrived(old, strip)) continue;
    if (plans.deleteStrip(strip.realcallsign, strip.airport)) {
      fan.sendAll({ t: "STRIP_DEL", realcallsign: strip.realcallsign, airport: strip.airport });
    }
  }
}

const upstream = new Upstream(
  {
    acft(server, rec, s) {
      cache.setAcft(server, rec, s);
      plans.touch(server, rec);
    },
    plan(server, plan) {
      const previous = plans.plans.get(plan.realcallsign || plan.callsign);
      const earlier = plans.earlierPlansOf(server, plan);
      const rec = plans.upsertPlan(server, plan);
      fan.sendServer(server, { t: "PLAN", plan: rec });
      // After PLAN, so clients have already dropped the old arrival row and won't recreate its strip.
      if (previous) dropArrivedStrips(previous);
      // A pilot flies one aircraft, so filing under a new callsign retires the old aircraft's plan and strips.
      // PLAN_DEL first so clients drop the rows before the strips go.
      if (earlier.length) {
        const removedStrips = plans.removePlans(earlier);
        for (const realcallsign of earlier) fan.sendServer(server, { t: "PLAN_DEL", realcallsign });
        for (const strip of removedStrips) {
          fan.sendAll({ t: "STRIP_DEL", realcallsign: strip.realcallsign, airport: strip.airport });
        }
      }
    },
    controllers(list) {
      cache.controllers = list;
      fan.sendAll({ t: "CONTROLLERS", d: list });
    },
    atis(a) {
      cache.atis.set(a.airport, a);
      fan.sendAll({ t: "ATIS", d: a });
    },
    status(up) {
      cache.upstream = up ? "up" : "down";
      // Time spent offline must not count as time the aircraft were missing.
      if (up) plans.markAllSeen();
      for (const s of ["main", "event"] as const) fan.sendServer(s, fan.status(s));
    },
  },
  () => fan.wantsEvent(),
);

// ---------- HTTP ----------
const clientDir = join(ROOT, "dist/client");
const serveStatic = existsSync(clientDir) ? sirv(clientDir, { single: true, gzip: true }) : null;

const http = createServer((req, res) => {
  const path = (req.url ?? "/").split("?")[0];
  if (path === "/health") {
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        ok: true,
        upstream: cache.upstream,
        clients: fan.clients.size,
        plans: plans.plans.size,
        aircraft: { main: cache.acft.main.size, event: cache.acft.event.size },
      }),
    );
    return;
  }
  if (path === "/api/version") {
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "no-store");
    res.end(JSON.stringify({ version: APP_VERSION }));
    return;
  }
  if (path === "/api/map") {
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "no-cache");
    res.end(mapJson);
    return;
  }
  if (serveStatic) return serveStatic(req, res, () => void (res.statusCode = 404, res.end("Not found")));
  res.statusCode = 404;
  res.end("Client not built. Run `npm run build`, or use `npm run dev:client` (Vite) in development.");
});

// ---------- WebSocket (our clients) ----------
const wss = new WebSocketServer({ noServer: true, perMessageDeflate: true, maxPayload: 64 * 1024 });
const alive = new WeakMap<WebSocket, boolean>();

http.on("upgrade", (req, socket, head) => {
  if ((req.url ?? "").split("?")[0] !== "/ws") return void socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
});

wss.on("connection", (ws: WebSocket) => {
  const client: Client = fan.add(ws);
  alive.set(ws, true);
  ws.on("pong", () => alive.set(ws, true));
  ws.on("error", () => {});
  ws.on("message", (raw) => {
    let json: unknown;
    try {
      json = JSON.parse(raw.toString());
    } catch {
      return;
    }
    const r = v.safeParse(ClientMsg, json);
    if (!r.success) return;
    const m = r.output;
    switch (m.t) {
      case "SUB":
        fan.subscribe(client, m.server satisfies Server);
        break;
      case "PING":
        fan.sendTo(client, { t: "PONG" });
        break;
      case "STRIP":
        if (plans.plans.has(m.strip.realcallsign)) {
          const strip = plans.upsertStrip(m.strip);
          fan.sendAll({ t: "STRIPS", strips: [strip] });
        }
        break;
      case "STRIP_ENSURE": {
        const strip = plans.ensureAssr(m.realcallsign, m.airport, m.bay, m.position);
        if (strip) fan.sendAll({ t: "STRIPS", strips: [strip] });
        break;
      }
      case "STRIP_ORDER": {
        const changed = plans.reorder(m.airport, m.bay, m.order);
        if (changed.length) fan.sendAll({ t: "STRIPS", strips: changed });
        break;
      }
      case "PLAN_DELETE": {
        // Strip rows are built from plans, so removing a strip means removing the aircraft's plan and strips.
        const rec = plans.plans.get(m.realcallsign);
        if (!rec) break;
        const removedStrips = plans.removePlans([m.realcallsign]);
        fan.sendServer(rec.server, { t: "PLAN_DEL", realcallsign: m.realcallsign });
        for (const strip of removedStrips) {
          fan.sendAll({ t: "STRIP_DEL", realcallsign: strip.realcallsign, airport: strip.airport });
        }
        break;
      }
    }
  });
});

// Protocol-level ping to reap dead connections.
const reaper = setInterval(() => {
  for (const ws of wss.clients) {
    if (alive.get(ws) === false) {
      ws.terminate();
      continue;
    }
    alive.set(ws, false);
    ws.ping();
  }
}, 30_000);

// ---------- Timers ----------
const tickTimer = fan.start();
const flushTimer = setInterval(() => plans.flush(), 10_000);
// Only purge a server's plans while its aircraft feed is live. Plans are marked as seen from that feed,
// so during an outage (or before the first message after boot/reconnect) an absent aircraft proves nothing.
const feedIsFresh = (server: Server) =>
  cache.upstream === "up" && cache.lastAt[server] > 0 && !cache.isStale(server);
const purgeTimer = setInterval(() => {
  for (const callsign of plans.purge(PLAN_TTL_MS, feedIsFresh)) fan.sendAll({ t: "PLAN_DEL", realcallsign: callsign });
}, 60_000);

http.listen(PORT, () => {
  console.log(`[http] listening on :${PORT}`);
  upstream.start();
});

function shutdown() {
  console.log("[main] shutting down");
  clearInterval(tickTimer);
  clearInterval(flushTimer);
  clearInterval(purgeTimer);
  clearInterval(reaper);
  upstream.stop();
  wss.close();
  http.close();
  plans.close();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
