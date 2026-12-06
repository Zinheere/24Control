import * as v from "valibot";
import type { AircraftItem, Airport, AirportBounds, ATIS, Bay, FlightPlan, Fix, MsaFile, Position, Strip } from "./schemas.ts";
import { Bay as BayS, Strip as StripS } from "./schemas.ts";

export type Server = "main" | "event";

/** A stored flight plan plus bookkeeping. */
export interface Plan {
  server: Server;
  receivedAt: number;
  lastSeenAt: number | null;
  plan: FlightPlan;
}

export type ServerMsg =
  | {
      t: "SNAPSHOT";
      server: Server;
      acft: AircraftItem[];
      plans: Plan[];
      ctrl: Position[];
      atis: ATIS[];
      strips: Strip[];
    }
  | { t: "TICK"; s: string; acft: AircraftItem[] }
  | { t: "PLAN"; plan: Plan }
  | { t: "PLAN_DEL"; realcallsign: string }
  | { t: "CONTROLLERS"; d: Position[] }
  | { t: "ATIS"; d: ATIS }
  | { t: "STRIPS"; strips: Strip[] }
  | { t: "STRIP_DEL"; realcallsign: string; airport: string }
  | { t: "STATUS"; upstream: "up" | "down"; stale: boolean }
  | { t: "PONG" };

export interface MapData {
  bounds: AirportBounds;
  airports: Airport[];
  fixes: Fix[];
  msas: MsaFile;
}

// Client -> server (validated on the server).
export const ClientMsg = v.variant("t", [
  v.object({ t: v.literal("SUB"), server: v.picklist(["main", "event"]) }),
  v.object({ t: v.literal("PING") }),
  v.object({ t: v.literal("STRIP"), strip: StripS }),
  v.object({
    t: v.literal("STRIP_ENSURE"),
    realcallsign: v.pipe(v.string(), v.maxLength(64)),
    airport: v.pipe(v.string(), v.maxLength(8)),
    bay: BayS,
    position: v.pipe(v.number(), v.integer()),
  }),
  v.object({
    t: v.literal("STRIP_ORDER"),
    airport: v.pipe(v.string(), v.maxLength(8)),
    bay: BayS,
    order: v.pipe(v.array(v.pipe(v.string(), v.maxLength(64))), v.maxLength(500)),
  }),
  v.object({ t: v.literal("PLAN_DELETE"), realcallsign: v.pipe(v.string(), v.maxLength(64)) }),
]);
export type ClientMsgT = v.InferOutput<typeof ClientMsg>;

export type { Bay };
