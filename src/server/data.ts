import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as v from "valibot";
import { Airport, FixFile } from "../shared/schemas.ts";
import type { MapData } from "../shared/protocol.ts";

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`${file}: ${(e as Error).message}`);
  }
}

/** Loads and validates data/airports/*.json and data/fixes.json. Throws with the file name on bad data. */
export function loadMapData(dataDir: string): MapData {
  const airports = readdirSync(join(dataDir, "airports"))
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      const file = join(dataDir, "airports", f);
      const r = v.safeParse(Airport, readJson(file));
      if (!r.success) {
        const issue = r.issues[0];
        throw new Error(`${file}: ${issue.message} at ${issue.path?.map((p) => p.key).join(".") ?? "(root)"}`);
      }
      return r.output;
    });
  const fixFile = join(dataDir, "fixes.json");
  const fr = v.safeParse(FixFile, readJson(fixFile));
  if (!fr.success) {
    const issue = fr.issues[0];
    throw new Error(`${fixFile}: ${issue.message} at ${issue.path?.map((p) => p.key).join(".") ?? "(root)"}`);
  }
  return { airports, fixes: fr.output };
}
