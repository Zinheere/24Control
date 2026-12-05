import type { Plan, Server } from "../shared/protocol.ts";
import type { Aircraft, AircraftItem, Airport, ATIS, Bay, Fix, Position, Strip } from "../shared/schemas.ts";

export const stripKey = (callsign: string, airport: string) => `${callsign}|${airport}`;

export interface WinState {
  id: string;
  kind: "strips" | "info";
  title: string;
  airport?: string;
  bay?: Bay;
  x: number;
  y: number;
  w: number;
  h: number;
  minimized: boolean;
  z: number;
}

const LS_WINDOWS = "24control.windows";
const LS_SERVER = "24control.server";

function loadWindows(): WinState[] {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_WINDOWS) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter((w) => w && typeof w.id === "string" && (w.kind === "strips" || w.kind === "info"));
  } catch {
    return [];
  }
}

const BAY_LABEL: Record<Bay, string> = { dep: "Departures", arr: "Arrivals", enr: "Enroute" };

/** One small reactive store. Window layouts live in localStorage; strips sync via the server. */
class Store {
  server = $state<Server>(localStorage.getItem(LS_SERVER) === "event" ? "event" : "main");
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
  windows = $state<WinState[]>(loadWindows());
  zTop = $state(this.windows.reduce((m, w) => Math.max(m, w.z), 1));

  get selectedAircraft(): Aircraft | undefined {
    return this.acft.find((a) => a.callsign === this.selected);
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

  focusWindow(id: string) {
    const w = this.windows.find((x) => x.id === id);
    if (w && w.z !== this.zTop) {
      w.z = ++this.zTop;
      this.persist();
    }
  }

  openWindow(kind: WinState["kind"], airport?: string, bay?: Bay) {
    const id = `${kind}:${airport ?? ""}:${bay ?? ""}`;
    const existing = this.windows.find((w) => w.id === id);
    if (existing) {
      existing.minimized = false;
      this.focusWindow(id);
      this.persist();
      return;
    }
    const n = this.windows.length;
    this.windows.push({
      id,
      kind,
      title: kind === "info" ? "Info" : `${airport} ${BAY_LABEL[bay!]}`,
      airport,
      bay,
      x: 20 + (n % 8) * 28,
      y: 70 + (n % 8) * 28,
      w: kind === "info" ? 320 : 420,
      h: kind === "info" ? 360 : 300,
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
    this.selected = null;
  }
}

export const store = new Store();

/** Late-bound hooks so Svelte components can drive the Pixi scope without importing it. */
export const bus = {
  focus: (_callsign: string) => {},
};
