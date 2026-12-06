import * as v from "valibot";

// ---------- Upstream (24data) ----------
// The API is v0: every field is validated defensively and defaulted where sensible.

export const Aircraft = v.object({
  heading: v.optional(v.number(), 0),
  playerName: v.optional(v.string(), ""),
  altitude: v.optional(v.number(), 0),
  aircraftType: v.optional(v.string(), ""),
  position: v.object({ x: v.number(), y: v.number() }),
  speed: v.optional(v.number(), 0),
  wind: v.optional(v.string(), ""),
  isOnGround: v.optional(v.boolean()), // absent for helicopters
  groundSpeed: v.optional(v.number(), 0),
  isEmergencyOccuring: v.optional(v.boolean(), false), // sic
});
export type Aircraft = v.InferOutput<typeof Aircraft>;
export type AircraftItem = Aircraft & { callsign: string };

const str = v.optional(v.string(), "");

export const FlightPlan = v.object({
  robloxName: str,
  callsign: str,
  realcallsign: str,
  aircraft: str,
  flightrules: str,
  departing: str,
  arriving: str,
  route: v.optional(v.string(), "N/A"),
  flightlevel: str,
});
export type FlightPlan = v.InferOutput<typeof FlightPlan>;

export const Position = v.object({
  holder: v.nullable(v.string()),
  heldSince: v.nullable(v.number()),
  claimable: v.boolean(),
  airport: v.string(),
  position: v.string(), // GND | TWR | CTR
  queue: v.optional(v.array(v.string()), []),
});
export type Position = v.InferOutput<typeof Position>;

export const ATIS = v.object({
  airport: v.string(),
  letter: v.optional(v.string(), ""),
  content: v.optional(v.string(), ""),
  lines: v.optional(v.array(v.string()), []),
  editor: v.optional(v.nullable(v.string()), null),
});
export type ATIS = v.InferOutput<typeof ATIS>;

// ---------- Strips ----------
export const Bay = v.picklist(["dep", "arr", "enr"]);
export type Bay = v.InferOutput<typeof Bay>;

/** Per-strip display overrides for flight-plan fields. The plan itself is never changed. */
export const StripEdits = v.object({
  callsign: v.optional(v.pipe(v.string(), v.maxLength(32))),
  aircraft: v.optional(v.pipe(v.string(), v.maxLength(16))),
  departing: v.optional(v.pipe(v.string(), v.maxLength(8))),
  arriving: v.optional(v.pipe(v.string(), v.maxLength(8))),
  flightlevel: v.optional(v.pipe(v.string(), v.maxLength(8))),
  route: v.optional(v.pipe(v.string(), v.maxLength(256))),
});
export type StripEdits = v.InferOutput<typeof StripEdits>;

export const Strip = v.object({
  realcallsign: v.pipe(v.string(), v.maxLength(64)),
  airport: v.pipe(v.string(), v.maxLength(8)),
  bay: Bay,
  position: v.pipe(v.number(), v.integer()),
  note: v.pipe(v.string(), v.maxLength(200)),
  runway: v.optional(v.pipe(v.string(), v.maxLength(16))),
  sidStar: v.optional(v.pipe(v.string(), v.maxLength(64))),
  clearedFl: v.optional(v.pipe(v.string(), v.maxLength(8))),
  assr: v.optional(v.pipe(v.string(), v.maxLength(8))),
  ifrCleared: v.optional(v.boolean()),
  /** Controller-set status. Blank values display the static default for the strip's bay. */
  status: v.optional(v.pipe(v.string(), v.maxLength(24))),
  edits: v.optional(StripEdits),
});
export type Strip = v.InferOutput<typeof Strip>;

// ---------- Static map data (data/*.json) ----------
export const AirportEntry = v.object({
  name: v.string(),
  iata: v.string(),
  x: v.number(),
  y: v.number(),
  runways: v.array(v.string()),
  stations: v.record(v.string(), v.string()),
  ctrControllers: v.optional(v.array(v.string()), []),
  topDowns: v.optional(v.array(v.string()), []),
});
export type Airport = v.InferOutput<typeof AirportEntry> & { icao: string };

export const AirportBounds = v.object({
  xMin: v.number(),
  xMax: v.number(),
  yMin: v.number(),
  yMax: v.number(),
});
export type AirportBounds = v.InferOutput<typeof AirportBounds>;

export const AirportDirectory = v.object({
  _help: v.optional(v.string()),
  bounds: AirportBounds,
  airports: v.record(v.string(), AirportEntry),
});

export const Fix = v.object({
  id: v.string(),
  x: v.number(),
  y: v.number(),
  type: v.picklist(["vor", "fix", "ndb"]),
});
export type Fix = v.InferOutput<typeof Fix>;

const MsaPoint = v.object({ x: v.number(), y: v.number() });
export const MsaArea = v.object({
  msa: v.number(),
  polygon: v.pipe(v.array(MsaPoint), v.minLength(3)),
});
export const MsaLabel = v.object({
  text: v.string(),
  position: MsaPoint,
});
export const MsaFile = v.object({
  areas: v.array(MsaArea),
  labels: v.array(MsaLabel),
});
export type MsaArea = v.InferOutput<typeof MsaArea>;
export type MsaLabel = v.InferOutput<typeof MsaLabel>;
export type MsaFile = v.InferOutput<typeof MsaFile>;

export const AirportFile = AirportDirectory;
export const FixFile = v.array(Fix);
