import type { Plan, Server } from "../shared/protocol.ts";
import type { Aircraft, AircraftItem, Airport, ATIS, Bay, Fix, Position, Strip } from "../shared/schemas.ts";

export const stripKey = (callsign: string, airport: string) => `${callsign}|${airport}`;

export interface WinState {
  id: string;
  kind: "strips" | "info" | "timer";
  title: string;
  airport?: string;
  airports?: string[];
  bay?: Bay;
  x: number;
  y: number;
  w: number;
  h: number;
  minimized: boolean;
  z: number;
}

/** A pair of airborne aircraft that has lost, or is about to lose, separation. */
export interface TrafficAlert {
  /** "alert" = separation already lost; "warn" = predicted within the look-ahead window. */
  level: "alert" | "warn";
  /** Real callsigns, used to find the aircraft on the scope. */
  aKey: string;
  bKey: string;
  /** Display callsigns as shown on the scope tags. */
  aName: string;
  bName: string;
  distanceNm: number;
  verticalFt: number;
  /** Predicted only: seconds until closest approach, and the distance then. */
  inSeconds?: number;
  closestNm?: number;
}

const LS_WINDOWS = "24control.windows";
const LS_SERVER = "24control.server";

const BAY_LABEL: Record<Bay, string> = { dep: "Departures", arr: "Arrivals", enr: "Enroute" };

/** One small reactive store. Window layouts persist only until the next page load; strips sync via the server. */
class Store {
  server = $state<Server>("main");
  connected = $state(false);
  upstream = $state<"up" | "down">("down");
  stale = $state(false);
  lastS = $state("");

  // Aircraft are replaced wholesale at 1 Hz, so skip deep proxying.
  acft = $state.raw<AircraftItem[]>([]);
  plans = $state<Record<string, Plan>>({});
  controllers = $state.raw<Position[]>([]);
  atis = $state<Record<string, ATIS>>({});
  strips = $state<Record<string, Strip>>({});

  airports = $state.raw<Airport[]>([]);
  fixes = $state.raw<Fix[]>([]);

  selected = $state<string | null>(null);
  windows = $state<WinState[]>([]);
  zTop = $state(1);

  /** Strip bay size multiplier (1 = default). Set from the settings panel. */
  stripScale = $state(1);
  /** Conflicts between airborne aircraft, recomputed by the scope on every tick. */
  trafficAlerts = $state.raw<TrafficAlert[]>([]);

  constructor() {
    this.persist();
  }

  get selectedAircraft(): AircraftItem | undefined {
    return this.acft.find((a) => a.callsign === this.selected);
  }

  /**
   * The flight plan for an aircraft. Matches the in-game callsign first; if the plan was filed under a
   * different callsign, falls back to the newest plan from the same Roblox user, unless that plan
   * already belongs to another aircraft that is currently flying.
   */
  planFor(ac: { callsign: string; playerName?: string }): Plan | undefined {
    const direct = this.plans[ac.callsign];
    if (direct) return direct;
    const player = ac.playerName?.trim().toLowerCase();
    if (!player) return undefined;
    let best: Plan | undefined;
    for (const rec of Object.values(this.plans)) {
      if (rec.plan.robloxName.trim().toLowerCase() !== player) continue;
      if (best && rec.receivedAt <= best.receivedAt) continue;
      if (this.acft.some((a) => a.callsign === rec.plan.realcallsign)) continue;
      best = rec;
    }
    return best;
  }

  setServer(s: Server) {
    this.server = s;
    localStorage.setItem(LS_SERVER, s);
  }

  persist() {
    try {
      localStorage.setItem(LS_WINDOWS, JSON.stringify(this.windows));
    } catch {
      /* storage full or unavailable */
    }
  }

  clearWindows() {
    this.windows = [];
    this.zTop = 1;
    this.persist();
  }

  focusWindow(id: string) {
    const w = this.windows.find((x) => x.id === id);
    if (w && w.z !== this.zTop) {
      w.z = ++this.zTop;
      this.persist();
    }
  }

  openWindow(kind: WinState["kind"], airport?: string, bay?: Bay, airports?: string[]) {
    const merged = kind === "strips" && airports !== undefined;
    const id = `${kind}:${airport ?? ""}:${bay ?? ""}${merged ? ":merged" : ""}`;
    const existing = this.windows.find((w) => w.id === id);
    if (existing) {
      existing.minimized = false;
      this.focusWindow(id);
      this.persist();
      return;
    }
    const n = this.windows.length;
    const title = kind === "info"
      ? "Info"
      : kind === "timer"
        ? "Timer"
        : merged
          ? `${this.airports.find((a) => a.icao === airport)?.name ?? airport} ${BAY_LABEL[bay!]}`
          : `${airport} ${BAY_LABEL[bay!]}`;
    this.windows.push({
      id,
      kind,
      title,
      airport,
      airports: merged ? [...airports] : undefined,
      bay,
      x: 20 + (n % 8) * 28,
      y: 70 + (n % 8) * 28,
      w: kind === "strips" ? 892 : 320,
      h: kind === "info" ? 360 : kind === "timer" ? 124 : 300,
      minimized: false,
      z: ++this.zTop,
    });
    this.persist();
  }

  closeWindow(id: string) {
    this.windows = this.windows.filter((w) => w.id !== id);
    this.persist();
  }

  /** Called on every SNAPSHOT (also after switching main/event). */
  resetLive() {
    this.plans = {};
    this.acft = [];
    this.trafficAlerts = [];
    this.selected = null;
  }
}

export const store = new Store();

/** Late-bound hooks so Svelte components can drive the Pixi scope without importing it. */
export const bus = {
  focus: (_callsign: string) => {},
};
