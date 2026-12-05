import type { Aircraft, AircraftItem, ATIS, Position } from "../shared/schemas.ts";
import type { Server } from "../shared/protocol.ts";

const AIRCRAFT_STALE_AFTER_MS = 30_000;

/** In-memory cache of live upstream data. */
export class Cache {
  readonly acft: Record<Server, Map<string, Aircraft>> = { main: new Map(), event: new Map() };
  readonly lastS: Record<Server, string | null> = { main: null, event: null };
  readonly lastAt: Record<Server, number> = { main: 0, event: 0 };
  controllers: Position[] = [];
  readonly atis = new Map<string, ATIS>();
  upstream: "up" | "down" = "down";

  setAcft(server: Server, rec: Map<string, Aircraft>, s: string | null) {
    this.acft[server] = rec;
    this.lastS[server] = s;
    this.lastAt[server] = Date.now();
  }

  list(server: Server): AircraftItem[] {
    const out: AircraftItem[] = [];
    for (const [callsign, a] of this.acft[server]) out.push({ callsign, ...a });
    return out;
  }

  /** Mark stale only after aircraft data has arrived and then stopped refreshing. */
  isStale(server: Server, now = Date.now()): boolean {
    return this.upstream === "up" && this.lastAt[server] > 0 && now - this.lastAt[server] > AIRCRAFT_STALE_AFTER_MS;
  }
}
