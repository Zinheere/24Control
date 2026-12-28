import type { Plan, Server } from "../shared/protocol.ts";
import type { Aircraft, AircraftItem, Airport, ATIS, Bay, Fix, Position, Strip } from "../shared/schemas.ts";

export const stripKey = (callsign: string, airport: string) => `${callsign}|${airport}`;

export interface WinState {
  id: string;
  kind: "strips" | "info" | "timer" | "settings" | "runways" | "stations";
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

/** A pair of airborne aircraft inside 1 NM (warn) or 0.5 NM (alert) of each other. */
export interface TrafficAlert {
  /** "alert" = within 0.5 NM; "warn" = within 1 NM. */
  level: "alert" | "warn";
  /** Real callsigns, used to find the aircraft on the scope. */
  aKey: string;
  bKey: string;
  /** Display callsigns as shown on the scope tags. */
  aName: string;
  bName: string;
  distanceNm: number;
  verticalFt: number;
}

const LS_WINDOWS = "24control.windows";
const LS_RUNWAYS = "24control.runways";

export interface RunwayUse {
  dep: boolean;
  arr: boolean;
}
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
  uiScale = $state(1);
  /** Conflicts between airborne aircraft, recomputed by the scope on every tick. */
  trafficAlerts = $state.raw<TrafficAlert[]>([]);
  /** Which runway ends are in use for departures / arrivals, keyed `AIRPORT|RWY`. Saved on this device. */
  runways = $state<Record<string, RunwayUse>>({});

  constructor() {
    this.loadRunways();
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

  /** The callsign a controller typed over the plan's on one of this aircraft's strips, if any. */
  editedCallsign(realcallsign: string): string | undefined {
    for (const strip of Object.values(this.strips)) {
      if (strip.realcallsign !== realcallsign) continue;
      const name = strip.edits?.callsign?.trim();
      if (name) return name;
    }
    return undefined;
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

  setRunway(airport: string, rwy: string, field: keyof RunwayUse, value: boolean) {
    const key = `${airport}|${rwy}`;
    const current: RunwayUse = this.runways[key] ?? { dep: false, arr: false };
    this.runways[key] = { ...current, [field]: value };
    try {
      localStorage.setItem(LS_RUNWAYS, JSON.stringify(this.runways));
    } catch {
      /* storage full or unavailable */
    }
  }

  private loadRunways() {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(LS_RUNWAYS) ?? "null");
      if (typeof saved !== "object" || saved === null) return;
      for (const [key, use] of Object.entries(saved)) {
        if (typeof use !== "object" || use === null) continue;
        const { dep, arr } = use as Partial<RunwayUse>;
        this.runways[key] = { dep: dep === true, arr: arr === true };
      }
    } catch {
      /* corrupt or unavailable storage */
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

  windowId(kind: WinState["kind"], airport?: string, bay?: Bay, airports?: string[]) {
    const merged = kind === "strips" && airports !== undefined;
    return `${kind}:${airport ?? ""}:${bay ?? ""}${merged ? ":merged" : ""}`;
  }

  toggleWindow(kind: WinState["kind"], airport?: string, bay?: Bay, airports?: string[]): boolean {
    const id = this.windowId(kind, airport, bay, airports);
    const existing = this.windows.find((w) => w.id === id);
    if (existing && !existing.minimized) {
      this.closeWindow(id);
      return false;
    }
    this.openWindow(kind, airport, bay, airports);
    return true;
  }

  openWindow(kind: WinState["kind"], airport?: string, bay?: Bay, airports?: string[]) {
    const merged = kind === "strips" && airports !== undefined;
    const id = this.windowId(kind, airport, bay, airports);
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
        : kind === "settings"
          ? "Settings"
          : kind === "stations"
            ? "Online stations"
          : kind === "runways"
            ? airports && airports.length > 1
              ? "Runways"
              : `${airport} Runways`
            : merged
            ? `${this.airports.find((a) => a.icao === airport)?.name ?? airport} ${BAY_LABEL[bay!]}`
            : `${airport} ${BAY_LABEL[bay!]}`;
    this.windows.push({
      id,
      kind,
      title,
      airport,
      airports: airports && (merged || kind === "runways") ? [...airports] : undefined,
      bay,
      x: 20 + (n % 8) * 28,
      y: 70 + (n % 8) * 28,
      w: kind === "strips" ? 892 : kind === "settings" ? 420 : kind === "runways" ? 156 : kind === "stations" ? 280 : 320,
      h: kind === "info" ? 360 : kind === "timer" ? 124 : kind === "settings" ? 640 : kind === "runways" ? 180 : kind === "stations" ? 280 : 300,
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
