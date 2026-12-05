import type { WebSocket } from "ws";
import type { Server, ServerMsg } from "../shared/protocol.ts";
import type { Cache } from "./cache.ts";
import type { PlanStore } from "./plans.ts";

export interface Client {
  ws: WebSocket;
  server: Server | null;
}

const MAX_BUFFERED = 1_000_000; // skip ticks for clients that can't keep up

/** Fan-out of cached upstream data to our own clients at 1 Hz. */
export class Fanout {
  readonly clients = new Set<Client>();
  private lastStatus = "";

  private cache: Cache;
  private plans: PlanStore;

  constructor(cache: Cache, plans: PlanStore) {
    this.cache = cache;
    this.plans = plans;
  }

  add(ws: WebSocket): Client {
    const c: Client = { ws, server: null };
    this.clients.add(c);
    ws.on("close", () => this.clients.delete(c));
    return c;
  }

  wantsEvent(): boolean {
    for (const c of this.clients) if (c.server === "event") return true;
    return false;
  }

  private send(c: Client, payload: string) {
    if (c.ws.readyState !== c.ws.OPEN) return;
    if (c.ws.bufferedAmount > MAX_BUFFERED) return;
    c.ws.send(payload);
  }

  sendTo(c: Client, msg: ServerMsg) {
    this.send(c, JSON.stringify(msg));
  }

  sendAll(msg: ServerMsg) {
    const p = JSON.stringify(msg);
    for (const c of this.clients) this.send(c, p);
  }

  /** Only clients subscribed to this server (main/event). */
  sendServer(server: Server, msg: ServerMsg) {
    const p = JSON.stringify(msg);
    for (const c of this.clients) if (c.server === server) this.send(c, p);
  }

  status(server: Server): ServerMsg {
    return { t: "STATUS", upstream: this.cache.upstream, stale: this.cache.isStale(server) };
  }

  snapshot(server: Server): ServerMsg {
    return {
      t: "SNAPSHOT",
      server,
      acft: this.cache.list(server),
      plans: this.plans.forServer(server),
      ctrl: this.cache.controllers,
      atis: [...this.cache.atis.values()],
      strips: this.plans.allStrips(),
    };
  }

  subscribe(c: Client, server: Server) {
    c.server = server;
    this.sendTo(c, this.snapshot(server));
    this.sendTo(c, this.status(server));
  }

  tick() {
    for (const server of ["main", "event"] as const) {
      let any = false;
      for (const c of this.clients) if (c.server === server) any = true;
      if (!any) continue;
      this.sendServer(server, { t: "TICK", s: this.cache.lastS[server] ?? new Date().toISOString(), acft: this.cache.list(server) });
    }
    // Status only when it changes (per server, since staleness is per server).
    const key = `${this.cache.upstream}|${this.cache.isStale("main")}|${this.cache.isStale("event")}`;
    if (key !== this.lastStatus) {
      this.lastStatus = key;
      for (const server of ["main", "event"] as const) this.sendServer(server, this.status(server));
    }
  }

  start(): NodeJS.Timeout {
    return setInterval(() => this.tick(), 1000);
  }
}
