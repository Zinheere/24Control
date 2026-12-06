import Database from "better-sqlite3";
import { randomInt } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Plan, Server } from "../shared/protocol.ts";
import type { Aircraft, Bay, FlightPlan, Strip } from "../shared/schemas.ts";
import { StripEdits } from "../shared/schemas.ts";
import * as v from "valibot";

export const stripKey = (callsign: string, airport: string) => `${callsign}|${airport}`;

const SQUAWK_MIN = 0o1001;
const SQUAWK_LIMIT = 0o7000;
const RESERVED_SQUAWKS = new Set([0o1200, 0o2000]);

/** Parse the stored edits JSON, dropping anything that no longer validates. */
function parseEdits(raw: string): StripEdits {
  try {
    const parsed = v.safeParse(StripEdits, JSON.parse(raw));
    return parsed.success ? parsed.output : {};
  } catch {
    return {};
  }
}

/** Flight plan + strip store. SQLite is the source of truth on disk; memory is the working copy. */
export class PlanStore {
  private db: Database.Database;
  readonly plans = new Map<string, Plan>();
  readonly strips = new Map<string, Strip>();
  private dirtySeen = new Set<string>();

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.db = new Database(join(dataDir, "24control.db"));
    this.db.pragma("journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS flight_plans (
        realcallsign TEXT PRIMARY KEY,
        server       TEXT NOT NULL,
        plan         TEXT NOT NULL,
        received_at  INTEGER NOT NULL,
        last_seen_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS strips (
        realcallsign TEXT, airport TEXT, bay TEXT, position INTEGER, note TEXT,
        PRIMARY KEY (realcallsign, airport)
      );
    `);
    const stripColumns = new Set(
      (this.db.pragma("table_info(strips)") as { name: string }[]).map((column) => column.name),
    );
    const addedColumns = {
      runway: "TEXT NOT NULL DEFAULT ''",
      sid_star: "TEXT NOT NULL DEFAULT ''",
      cleared_fl: "TEXT NOT NULL DEFAULT ''",
      assr: "TEXT NOT NULL DEFAULT ''",
      ifr_cleared: "INTEGER NOT NULL DEFAULT 0",
      status: "TEXT NOT NULL DEFAULT ''",
      edits: "TEXT NOT NULL DEFAULT '{}'",
    };
    for (const [name, definition] of Object.entries(addedColumns)) {
      if (!stripColumns.has(name)) this.db.exec(`ALTER TABLE strips ADD COLUMN ${name} ${definition}`);
    }
    this.load();
  }

  private load() {
    type PlanRow = { realcallsign: string; server: Server; plan: string; received_at: number; last_seen_at: number | null };
    for (const r of this.db.prepare("SELECT * FROM flight_plans").all() as PlanRow[]) {
      try {
        this.plans.set(r.realcallsign, {
          server: r.server,
          receivedAt: r.received_at,
          lastSeenAt: r.last_seen_at,
          plan: JSON.parse(r.plan) as FlightPlan,
        });
      } catch {
        /* skip corrupt row */
      }
    }
    type StripRow = {
      realcallsign: string;
      airport: string;
      bay: Bay;
      position: number;
      note: string;
      runway: string;
      sid_star: string;
      cleared_fl: string;
      assr: string;
      ifr_cleared: number;
      status: string;
      edits: string;
    };
    for (const row of this.db.prepare("SELECT * FROM strips").all() as StripRow[]) {
      const strip: Strip = {
        realcallsign: row.realcallsign,
        airport: row.airport,
        bay: row.bay,
        position: row.position,
        note: row.note,
        runway: row.runway,
        sidStar: row.sid_star,
        clearedFl: row.cleared_fl,
        assr: row.assr,
        ifrCleared: row.ifr_cleared !== 0,
        status: row.status,
        edits: parseEdits(row.edits),
      };
      this.strips.set(stripKey(strip.realcallsign, strip.airport), strip);
    }
  }

  /** Write immediately on receipt. A newer plan for the same callsign replaces the old one. */
  upsertPlan(server: Server, plan: FlightPlan): Plan {
    const key = plan.realcallsign || plan.callsign;
    const rec: Plan = { server, receivedAt: Date.now(), lastSeenAt: null, plan: { ...plan, realcallsign: key } };
    this.plans.set(key, rec);
    this.db
      .prepare(
        `INSERT INTO flight_plans (realcallsign, server, plan, received_at, last_seen_at)
         VALUES (?, ?, ?, ?, NULL)
         ON CONFLICT(realcallsign) DO UPDATE SET
           server = excluded.server, plan = excluded.plan,
           received_at = excluded.received_at, last_seen_at = NULL`,
      )
      .run(key, server, JSON.stringify(rec.plan), rec.receivedAt);
    return rec;
  }

  /**
   * Mark plans whose aircraft appear in the latest ACFT_DATA. Flushed to disk by flush().
   * A plan matches by in-game callsign first. A plan filed under a different callsign falls back to
   * the newest such plan from the same Roblox user, mirroring the client's planFor() so both agree.
   */
  touch(server: Server, aircraft: Map<string, Aircraft>) {
    const now = Date.now();
    const mark = (key: string, p: Plan) => {
      p.lastSeenAt = now;
      this.dirtySeen.add(key);
    };

    const pilots = new Set<string>();
    for (const ac of aircraft.values()) {
      const name = ac.playerName.trim().toLowerCase();
      if (name) pilots.add(name);
    }

    // For each pilot currently flying, the newest plan that doesn't match any aircraft by callsign.
    const byPilot = new Map<string, [string, Plan]>();
    for (const [key, p] of this.plans) {
      if (p.server !== server) continue;
      if (aircraft.has(key)) {
        mark(key, p);
        continue;
      }
      const pilot = p.plan.robloxName.trim().toLowerCase();
      if (!pilot || !pilots.has(pilot)) continue;
      const best = byPilot.get(pilot);
      if (!best || p.receivedAt > best[1].receivedAt) byPilot.set(pilot, [key, p]);
    }
    for (const [key, p] of byPilot.values()) mark(key, p);
  }

  flush() {
    if (!this.dirtySeen.size) return;
    const upd = this.db.prepare("UPDATE flight_plans SET last_seen_at = ? WHERE realcallsign = ?");
    const tx = this.db.transaction((keys: string[]) => {
      for (const k of keys) upd.run(this.plans.get(k)?.lastSeenAt ?? null, k);
    });
    tx([...this.dirtySeen]);
    this.dirtySeen.clear();
  }

  /**
   * Restart every plan's expiry clock. Used at boot and when upstream reconnects, so time spent
   * offline is not counted as time the aircraft was missing.
   */
  markAllSeen() {
    const now = Date.now();
    for (const [k, p] of this.plans) {
      p.lastSeenAt = now;
      this.dirtySeen.add(k);
    }
  }

  /**
   * Remove plans whose aircraft has been missing for longer than maxAgeMs. Returns removed callsigns.
   * canPurge(server) lets the caller hold plans back while that server's aircraft feed is down or stale,
   * since a plan can't be marked as seen without live data.
   */
  purge(maxAgeMs: number, canPurge: (server: Server) => boolean = () => true): string[] {
    const cutoff = Date.now() - maxAgeMs;
    const removed: string[] = [];
    for (const [k, p] of this.plans) {
      if (!canPurge(p.server)) continue;
      if ((p.lastSeenAt ?? p.receivedAt) < cutoff) removed.push(k);
    }
    this.removePlans(removed);
    return removed;
  }

  /** Delete plans and all their strips from memory and disk. Returns the strips that were removed. */
  removePlans(keys: string[]): Strip[] {
    const removedStrips: Strip[] = [];
    if (!keys.length) return removedStrips;
    const delPlan = this.db.prepare("DELETE FROM flight_plans WHERE realcallsign = ?");
    const delStrips = this.db.prepare("DELETE FROM strips WHERE realcallsign = ?");
    this.db.transaction(() => {
      for (const k of keys) {
        delPlan.run(k);
        delStrips.run(k);
        this.plans.delete(k);
        this.dirtySeen.delete(k);
        for (const [sk, strip] of [...this.strips]) {
          if (!sk.startsWith(k + "|")) continue;
          this.strips.delete(sk);
          removedStrips.push(strip);
        }
      }
    })();
    return removedStrips;
  }

  /** Keys of this pilot's other plans on the server, matched by Roblox username. */
  earlierPlansOf(server: Server, plan: FlightPlan): string[] {
    const pilot = plan.robloxName.trim().toLowerCase();
    if (!pilot) return [];
    const key = plan.realcallsign || plan.callsign;
    const earlier: string[] = [];
    for (const [k, p] of this.plans) {
      if (k === key || p.server !== server) continue;
      if (p.plan.robloxName.trim().toLowerCase() === pilot) earlier.push(k);
    }
    return earlier;
  }

  forServer(server: Server): Plan[] {
    return [...this.plans.values()].filter((p) => p.server === server);
  }

  allStrips(): Strip[] {
    return [...this.strips.values()];
  }

  stripsFor(realcallsign: string): Strip[] {
    return [...this.strips.values()].filter((strip) => strip.realcallsign === realcallsign);
  }

  /** Remove one strip from memory and disk. Returns false if there was no such strip. */
  deleteStrip(realcallsign: string, airport: string): boolean {
    if (!this.strips.delete(stripKey(realcallsign, airport))) return false;
    this.db.prepare("DELETE FROM strips WHERE realcallsign = ? AND airport = ?").run(realcallsign, airport);
    return true;
  }

  upsertStrip(s: Strip): Strip {
    const key = stripKey(s.realcallsign, s.airport);
    const previous = this.strips.get(key);
    const strip = {
      ...s,
      runway: s.runway ?? previous?.runway ?? "",
      sidStar: s.sidStar ?? previous?.sidStar ?? "",
      clearedFl: s.clearedFl ?? previous?.clearedFl ?? "",
      assr: s.assr?.trim() || previous?.assr || this.allocateAssr(),
      ifrCleared: s.ifrCleared ?? previous?.ifrCleared ?? false,
      status: s.status ?? previous?.status ?? "",
      edits: s.edits ?? previous?.edits ?? {},
    };
    this.strips.set(key, strip);
    this.db
      .prepare(
        `INSERT INTO strips (realcallsign, airport, bay, position, note, runway, sid_star, cleared_fl, assr, ifr_cleared, status, edits)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(realcallsign, airport) DO UPDATE SET
           bay = excluded.bay, position = excluded.position, note = excluded.note,
           runway = excluded.runway, sid_star = excluded.sid_star, cleared_fl = excluded.cleared_fl,
           assr = excluded.assr, ifr_cleared = excluded.ifr_cleared,
           status = excluded.status, edits = excluded.edits`,
      )
      .run(
        strip.realcallsign,
        strip.airport,
        strip.bay,
        strip.position,
        strip.note,
        strip.runway,
        strip.sidStar,
        strip.clearedFl,
        strip.assr,
        strip.ifrCleared ? 1 : 0,
        strip.status,
        JSON.stringify(strip.edits),
      );
    return strip;
  }

  /** Create a missing strip or assign its shared squawk without overwriting existing strip fields. */
  ensureAssr(realcallsign: string, airport: string, bay: Bay, position: number): Strip | undefined {
    if (!this.plans.has(realcallsign)) return undefined;
    const previous = this.strips.get(stripKey(realcallsign, airport));
    if (previous?.assr) return undefined;
    const sharedAssr = [...this.strips.values()].find((strip) => strip.realcallsign === realcallsign && strip.assr)?.assr;
    const defaultStatus = bay === "dep" ? "PARKED" : bay === "arr" ? "INBOUND" : bay === "enr" ? "AIRBORNE" : "";
    const savedStatus = previous?.status ?? "";
    return this.upsertStrip({
      realcallsign,
      airport,
      bay,
      position: previous?.position ?? position,
      note: previous?.note ?? "",
      runway: previous?.runway ?? "",
      sidStar: previous?.sidStar ?? "",
      clearedFl: previous?.clearedFl ?? "",
      assr: sharedAssr ?? this.allocateAssr(),
      ifrCleared: previous?.ifrCleared ?? false,
      status: savedStatus && savedStatus !== "HOLDING" && savedStatus !== "LINED UP" ? savedStatus : defaultStatus,
      edits: previous?.edits ?? {},
    });
  }

  private allocateAssr(): string {
    const used = new Set([...this.strips.values()].map((strip) => strip.assr).filter(Boolean));
    const codeCount = SQUAWK_LIMIT - SQUAWK_MIN;
    const start = randomInt(codeCount);
    for (let offset = 0; offset < codeCount; offset++) {
      const value = SQUAWK_MIN + ((start + offset) % codeCount);
      if (RESERVED_SQUAWKS.has(value)) continue;
      const code = value.toString(8).padStart(4, "0");
      if (!used.has(code)) return code;
    }
    throw new Error("No available squawk codes for strip assignment");
  }

  /** Apply a drag-sort result: positions follow the given order. Returns the changed strips. */
  reorder(airport: string, bay: Bay, order: string[]): Strip[] {
    const changed: Strip[] = [];
    this.db.transaction(() => {
      order.forEach((callsign, i) => {
        if (!this.plans.has(callsign)) return;
        const prev = this.strips.get(stripKey(callsign, airport));
        const next: Strip = {
          realcallsign: callsign,
          airport,
          bay,
          position: i,
          note: prev?.note ?? "",
          runway: prev?.runway ?? "",
          sidStar: prev?.sidStar ?? "",
          clearedFl: prev?.clearedFl ?? "",
          assr: prev?.assr ?? "",
          ifrCleared: prev?.ifrCleared ?? false,
          status: prev?.status ?? "",
          edits: prev?.edits ?? {},
        };
        if (prev && prev.position === i && prev.bay === bay) return;
        this.upsertStrip(next);
        changed.push(next);
      });
    })();
    return changed;
  }

  close() {
    this.flush();
    this.db.close();
  }
}
