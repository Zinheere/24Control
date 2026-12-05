import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as v from "valibot";
import { AirportDirectory, FixFile } from "../shared/schemas.ts";
import type { MapData } from "../shared/protocol.ts";

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`${file}: ${(e as Error).message}`);
  }
}

/** Loads and validates data/airports.json and data/fixes.json. Throws with the file name on bad data. */
export function loadMapData(dataDir: string): MapData {
  const airportFile = join(dataDir, "airports.json");
  const ar = v.safeParse(AirportDirectory, readJson(airportFile));
  if (!ar.success) {
    const issue = ar.issues[0];
    throw new Error(`${airportFile}: ${issue.message} at ${issue.path?.map((p) => p.key).join(".") ?? "(root)"}`);
  }
  const airports = Object.entries(ar.output.airports).map(([icao, airport]) => ({ icao, ...airport }));

  const fixFile = join(dataDir, "fixes.json");
  const fr = v.safeParse(FixFile, readJson(fixFile));
  if (!fr.success) {
    const issue = fr.issues[0];
    throw new Error(`${fixFile}: ${issue.message} at ${issue.path?.map((p) => p.key).join(".") ?? "(root)"}`);
  }
  return { bounds: ar.output.bounds, airports, fixes: fr.output };
}
