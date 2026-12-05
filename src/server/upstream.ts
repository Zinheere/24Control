import WebSocket from "ws";
import * as v from "valibot";
import { Aircraft, ATIS, FlightPlan, Position } from "../shared/schemas.ts";
import type { Aircraft as AircraftT, ATIS as ATIST, FlightPlan as FlightPlanT, Position as PositionT } from "../shared/schemas.ts";
import type { Server } from "../shared/protocol.ts";

// All 24data schema knowledge lives in this file. A breaking API change should only touch here.

const BASE = "https://24data.ptfs.app";
const WSS = "wss://24data.ptfs.app/wss";

export interface UpstreamHandlers {
  acft(server: Server, rec: Map<string, AircraftT>, s: string | null): void;
  plan(server: Server, plan: FlightPlanT): void;
  controllers(list: PositionT[]): void;
  atis(a: ATIST): void;
  status(up: boolean): void;
}

const Envelope = v.object({ t: v.string(), d: v.unknown(), s: v.optional(v.string()) });

function parseAircraftMap(d: unknown): Map<string, AircraftT> {
  const out = new Map<string, AircraftT>();
  if (!d || typeof d !== "object" || Array.isArray(d)) return out;
  for (const [callsign, raw] of Object.entries(d)) {
    const r = v.safeParse(Aircraft, raw);
    if (r.success) out.set(callsign, r.output);
  }
  return out;
}

function parseList<T extends v.GenericSchema>(schema: T, d: unknown): v.InferOutput<T>[] {
  if (!Array.isArray(d)) return [];
  const out: v.InferOutput<T>[] = [];
  for (const item of d) {
    const r = v.safeParse(schema, item);
    if (r.success) out.push(r.output);
  }
  return out;
}

async function getJson(path: string): Promise<unknown> {
  const res = await fetch(BASE + path, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`);
  return res.json();
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Upstream {
  private ws: WebSocket | null = null;
  private attempt = 0;
  private lastMsgAt = 0;
  private fallback: NodeJS.Timeout[] = [];
  private watchdog: NodeJS.Timeout | null = null;
  private stopped = false;

  private h: UpstreamHandlers;
  private wantsEvent: () => boolean;

  constructor(h: UpstreamHandlers, wantsEvent: () => boolean) {
    this.h = h;
    this.wantsEvent = wantsEvent;
  }

  start() {
    this.connect();
    // If the socket is "open" but silent for too long, drop it and reconnect.
    this.watchdog = setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN && Date.now() - this.lastMsgAt > 20_000) {
        console.warn("[upstream] silent for 20s, reconnecting");
        this.ws.terminate();
      }
    }, 5000);
  }

  stop() {
    this.stopped = true;
    if (this.watchdog) clearInterval(this.watchdog);
    this.stopFallback();
    this.ws?.close();
  }

  private connect() {
    // `ws` sends no Origin header by default, which 24data requires.
    const ws = new WebSocket(WSS);
    this.ws = ws;
    ws.on("open", () => {
      console.log("[upstream] connected");
      this.attempt = 0;
      this.lastMsgAt = Date.now();
      this.stopFallback();
      this.h.status(true);
      void this.bootstrap();
    });
    ws.on("message", (raw) => {
      this.lastMsgAt = Date.now();
      this.onMessage(raw.toString());
    });
    ws.on("error", (e) => console.warn("[upstream] error:", e.message));
    ws.on("close", () => {
      if (this.stopped) return;
      this.h.status(false);
      this.startFallback();
      const base = Math.min(30_000, 1000 * 2 ** this.attempt++);
      const delay = base / 2 + Math.random() * (base / 2); // jitter
      console.warn(`[upstream] closed, reconnecting in ${Math.round(delay)}ms`);
      setTimeout(() => this.connect(), delay);
    });
  }

  private onMessage(text: string) {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return;
    }
    const env = v.safeParse(Envelope, json);
    if (!env.success) return;
    const { t, d, s } = env.output;
    switch (t) {
      case "ACFT_DATA":
        this.h.acft("main", parseAircraftMap(d), s ?? null);
        break;
      case "EVENT_ACFT_DATA":
        if (this.wantsEvent()) this.h.acft("event", parseAircraftMap(d), s ?? null);
        break;
      case "FLIGHT_PLAN":
      case "EVENT_FLIGHT_PLAN": {
        const r = v.safeParse(FlightPlan, d);
        if (r.success && (r.output.realcallsign || r.output.callsign)) {
          this.h.plan(t === "FLIGHT_PLAN" ? "main" : "event", r.output);
        }
        break;
      }
      case "CONTROLLERS":
        this.h.controllers(parseList(Position, d));
        break;
      case "ATIS": {
        const r = v.safeParse(ATIS, d);
        if (r.success) this.h.atis(r.output);
        break;
      }
    }
  }

  // WebSocket only pushes controllers/ATIS *on change*, so fetch the current state once per connection.
  private async bootstrap() {
    await Promise.all([
      this.retry("/controllers", (d) => this.h.controllers(parseList(Position, d))),
      this.retry("/atis", (d) => parseList(ATIS, d).forEach((a) => this.h.atis(a))),
    ]);
  }

  /** Retry with backoff; /atis returns 503 when the ATC 24 bot is offline. */
  private async retry(path: string, apply: (d: unknown) => void, tries = 5) {
    for (let i = 0; i < tries && !this.stopped; i++) {
      try {
        apply(await getJson(path));
        return;
      } catch (e) {
        console.warn(`[upstream] ${(e as Error).message} (attempt ${i + 1}/${tries})`);
        await sleep(2000 * 2 ** i);
      }
    }
  }

  // REST fallback while the socket is down. Intervals follow the documented recommendations.
  private startFallback() {
    if (this.fallback.length) return;
    console.warn("[upstream] starting REST fallback");
    const safe = (fn: () => Promise<void>) => () => void fn().catch((e) => console.warn("[fallback]", (e as Error).message));
    this.fallback.push(
      setInterval(
        safe(async () => {
          this.h.acft("main", parseAircraftMap(await getJson("/acft-data")), new Date().toISOString());
          if (this.wantsEvent()) {
            this.h.acft("event", parseAircraftMap(await getJson("/acft-data/event")), new Date().toISOString());
          }
        }),
        3000,
      ),
      setInterval(
        safe(async () => this.h.controllers(parseList(Position, await getJson("/controllers")))),
        6000,
      ),
      setInterval(
        safe(async () => parseList(ATIS, await getJson("/atis")).forEach((a) => this.h.atis(a))),
        6000,
      ),
    );
  }

  private stopFallback() {
    for (const t of this.fallback) clearInterval(t);
    this.fallback = [];
  }
}
