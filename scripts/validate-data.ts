import { join } from "node:path";
import { loadMapData } from "../src/server/data.ts";

// Run in CI and before deploy: `npm run validate`
try {
  const d = loadMapData(join(import.meta.dirname, "../data"));
  const ids = new Set<string>();
  for (const a of d.airports) {
    if (ids.has(a.icao)) throw new Error(`duplicate airport ${a.icao}`);
    ids.add(a.icao);
  }
  const fixIds = new Set<string>();
  for (const f of d.fixes) {
    if (fixIds.has(f.id)) throw new Error(`duplicate fix ${f.id}`);
    fixIds.add(f.id);
  }
  console.log(`OK: ${d.airports.length} airports, ${d.fixes.length} fixes, ${d.msas.areas.length} MSA areas`);
} catch (e) {
  console.error("INVALID DATA:", (e as Error).message);
  process.exit(1);
}
