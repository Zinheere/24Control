import { Application, BitmapText, Container, Graphics, Sprite, Texture } from "pixi.js";
import type { AircraftItem, Airport, Fix } from "../../shared/schemas.ts";
import { GAME_KT_TO_STUDS_S, gameKtToKt, lerpHeading } from "../../shared/units.ts";
import { bus, store } from "../store.svelte.ts";
import type { AirportBounds } from "../../shared/schemas.ts";

/** Render this far in the past so we always have two snapshots to interpolate between. */
const RENDER_DELAY_MS = 1000;
const TRAIL_POINTS = 20;
const MAX_DEAD_RECKON_S = 3;
const MIN_ZOOM = 0.002; // px per stud
const MAX_ZOOM = 2;

const COLOR = {
  bg: 0x192229,
  runway: 0xa6a6a6,
  fix: 0xffdd00,
  trail: 0x49d0fd,
  target: 0x49d0fd,
  ground: 0xa6a6a6,
  selected: 0xffec1f,
  emergency: 0xff4d4d,
};

interface Snap {
  t: number;
  x: number;
  y: number;
  hdg: number;
  gs: number;
}

interface Track {
  callsign: string;
  prev: Snap | null;
  curr: Snap;
  ac: AircraftItem;
  sprite: Sprite;
  label: BitmapText;
  labelText: string;
  trail: { x: number; y: number }[];
  seen: boolean;
}

interface FixItem {
  x: number;
  y: number;
  type: Fix["type"] | "apt";
  sprite: Sprite | null;
  text: BitmapText;
}

const LABEL_STYLE = { fontFamily: '"JetBrains Mono", Consolas, "Courier New", monospace', fontSize: 11, fill: 0xeeeeee } as const;

function mkText(text: string, tint: number): BitmapText {
  const t = new BitmapText({ text, style: LABEL_STYLE });
  t.tint = tint;
  return t;
}

export class Scope {
  private app: Application;
  private host: HTMLElement;

  // Layers, bottom to top. `trailWorld` uses the pan/zoom transform; the rest are screen space.
  private fixLayer = new Container();
  private trailWorld = new Container();
  private aircraftLayer = new Container();
  private labelLayer = new Container();
  private toolLayer = new Container();

  private trailG = new Graphics();
  private leaderG = new Graphics();

  private diamondTex: Texture;
  private planeTex: Texture;

  private tracks = new Map<string, Track>();
  private fixItems: FixItem[] = [];

  // View: screen = world * zoom + offset
  private zoom = 0.05;
  private ox = 0;
  private oy = 0;
  private trailsDirty = false;
  private viewInitialised = false;

  private cleanup: (() => void)[] = [];

  private constructor(app: Application, host: HTMLElement) {
    this.app = app;
    this.host = host;

    const plane = new Graphics().poly([0, -7, 5, 6, 0, 3, -5, 6]).fill(0xffffff);
    this.planeTex = app.renderer.generateTexture(plane);
    const diamond = new Graphics().poly([0, -4, 4, 0, 0, 4, -4, 0]).stroke({ width: 1, color: 0xffffff });
    this.diamondTex = app.renderer.generateTexture(diamond);

    this.trailWorld.addChild(this.trailG);
    this.labelLayer.addChild(this.leaderG);
    app.stage.addChild(
      this.fixLayer,
      this.trailWorld,
      this.aircraftLayer,
      this.labelLayer,
      this.toolLayer,
    );
  }

  static async create(host: HTMLElement): Promise<Scope> {
    const app = new Application();
    await app.init({
      resizeTo: host,
      background: COLOR.bg,
      antialias: true,
      resolution: window.devicePixelRatio || 1,
      autoDensity: true,
    });
    host.appendChild(app.canvas);
    const scope = new Scope(app, host);
    scope.bindInput();
    app.ticker.add(() => scope.frame());
    bus.focus = (cs) => scope.focus(cs);
    return scope;
  }

  destroy() {
    for (const fn of this.cleanup) fn();
    this.app.destroy(true, { children: true });
  }

  // ---------------------------------------------------------------- data in

  setMap(airports: Airport[], fixes: Fix[], bounds: AirportBounds) {
    for (const f of this.fixItems) {
      f.sprite?.destroy();
      f.text.destroy();
    }
    this.fixItems = [];
    for (const f of fixes) {
      const sprite = new Sprite(this.diamondTex);
      sprite.anchor.set(0.5);
      sprite.tint = COLOR.fix;
      const text = mkText(f.id, COLOR.fix);
      this.fixLayer.addChild(sprite, text);
      this.fixItems.push({ x: f.x, y: f.y, type: f.type, sprite, text });
    }
    for (const a of airports) {
      const sprite = new Sprite(this.diamondTex);
      sprite.anchor.set(0.5);
      sprite.tint = COLOR.runway;
      const text = mkText(a.icao, COLOR.runway);
      this.fixLayer.addChild(sprite, text);
      this.fixItems.push({ x: a.x, y: a.y, type: "apt", sprite, text });
    }
    if (airports.length && !this.viewInitialised) {
      this.viewInitialised = true;
      const spanX = Math.max(1, bounds.xMax - bounds.xMin);
      const spanY = Math.max(1, bounds.yMax - bounds.yMin);
      const zoom = Math.min(this.app.screen.width / spanX, this.app.screen.height / spanY) * 0.9;
      this.centerOn((bounds.xMin + bounds.xMax) / 2, (bounds.yMin + bounds.yMax) / 2, zoom);
    }
  }

  reset() {
    for (const t of this.tracks.values()) this.removeTrack(t);
    this.tracks.clear();
    this.trailsDirty = true;
  }

  /** Called once per upstream tick (~1 Hz) with the full aircraft list. */
  ingest(list: AircraftItem[]) {
    const now = performance.now();
    for (const t of this.tracks.values()) t.seen = false;

    for (const ac of list) {
      const snap: Snap = { t: now, x: ac.position.x, y: ac.position.y, hdg: ac.heading, gs: ac.groundSpeed };
      let tr = this.tracks.get(ac.callsign);
      if (!tr) {
        const sprite = new Sprite(this.planeTex);
        sprite.anchor.set(0.5);
        const label = mkText(ac.callsign, COLOR.target);
        this.aircraftLayer.addChild(sprite);
        this.labelLayer.addChild(label);
        tr = { callsign: ac.callsign, prev: null, curr: snap, ac, sprite, label, labelText: "", trail: [], seen: true };
        this.tracks.set(ac.callsign, tr);
      } else {
        tr.prev = tr.curr;
        tr.curr = snap;
        tr.ac = ac;
        tr.seen = true;
      }
      tr.trail.push({ x: snap.x, y: snap.y });
      if (tr.trail.length > TRAIL_POINTS) tr.trail.shift();

      const alt = ac.isOnGround ? "GND" : String(Math.max(0, Math.round(ac.altitude / 100))).padStart(3, "0");
      const text = `${ac.callsign}\n${alt} ${Math.round(gameKtToKt(ac.groundSpeed))}`;
      if (text !== tr.labelText) {
        tr.labelText = text;
        tr.label.text = text;
      }
    }

    for (const [cs, t] of this.tracks) {
      if (!t.seen) {
        this.removeTrack(t);
        this.tracks.delete(cs);
      }
    }
    this.trailsDirty = true;
  }

  private removeTrack(t: Track) {
    t.sprite.destroy();
    t.label.destroy();
  }

  // ---------------------------------------------------------------- view

  focus(callsign: string) {
    const t = this.tracks.get(callsign);
    if (t) this.centerOn(t.curr.x, t.curr.y, Math.max(this.zoom, 0.05));
  }

  private centerOn(x: number, y: number, zoom: number) {
    this.setZoom(zoom);
    this.ox = this.app.screen.width / 2 - x * this.zoom;
    this.oy = this.app.screen.height / 2 - y * this.zoom;
  }

  private setZoom(z: number) {
    const nz = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
    if (nz !== this.zoom) {
      this.zoom = nz;
    }
  }

  private bindInput() {
    const canvas = this.app.canvas;
    let dragging = false;
    let moved = 0;
    let lx = 0;
    let ly = 0;

    const down = (e: PointerEvent) => {
      dragging = true;
      moved = 0;
      lx = e.clientX;
      ly = e.clientY;
      canvas.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (!dragging) return;
      const dx = e.clientX - lx;
      const dy = e.clientY - ly;
      moved += Math.abs(dx) + Math.abs(dy);
      this.ox += dx;
      this.oy += dy;
      lx = e.clientX;
      ly = e.clientY;
    };
    const up = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      if (moved < 4) this.pick(e.clientX, e.clientY);
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const wx = (px - this.ox) / this.zoom;
      const wy = (py - this.oy) / this.zoom;
      this.setZoom(this.zoom * Math.exp(-e.deltaY * 0.0015));
      this.ox = px - wx * this.zoom;
      this.oy = py - wy * this.zoom;
    };

    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("wheel", wheel, { passive: false });
    this.cleanup.push(() => {
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("wheel", wheel);
    });
  }

  /** Nearest target within 14px wins; clicking empty space deselects. */
  private pick(clientX: number, clientY: number) {
    const rect = this.app.canvas.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    let best: Track | null = null;
    let bestD = 14;
    for (const t of this.tracks.values()) {
      if (!t.sprite.visible) continue;
      const d = Math.hypot(t.sprite.x - px, t.sprite.y - py);
      if (d < bestD) {
        bestD = d;
        best = t;
      }
    }
    store.selected = best ? best.callsign : null;
  }

  // ---------------------------------------------------------------- per-frame

  private frame() {
    const z = this.zoom;
    const W = this.app.screen.width;
    const H = this.app.screen.height;

    this.trailWorld.position.set(this.ox, this.oy);
    this.trailWorld.scale.set(z);

    if (this.trailsDirty) {
      this.drawTrails();
      this.trailsDirty = false;
    }

    this.updateFixes(W, H);
    this.updateAircraft(W, H);
  }

  private updateFixes(W: number, H: number) {
    const z = this.zoom;
    for (const f of this.fixItems) {
      const sx = f.x * z + this.ox;
      const sy = f.y * z + this.oy;
      // Declutter by zoom: VORs and airports first, then fixes/NDBs.
      const minZ = f.type === "apt" || f.type === "vor" ? 0.004 : 0.015;
      const vis = z >= minZ && sx > -60 && sx < W + 60 && sy > -20 && sy < H + 20;
      f.text.visible = vis;
      if (f.sprite) f.sprite.visible = vis;
      if (!vis) continue;
      f.text.position.set(sx + 7, sy - 6);
      f.sprite?.position.set(sx, sy);
    }
  }

  private updateAircraft(W: number, H: number) {
    const z = this.zoom;
    const rt = performance.now() - RENDER_DELAY_MS;
    this.leaderG.clear();
    let anyLeader = false;

    for (const t of this.tracks.values()) {
      const { prev, curr, ac } = t;
      let x = curr.x;
      let y = curr.y;
      let hdg = curr.hdg;

      if (prev && rt <= curr.t) {
        const span = curr.t - prev.t;
        const k = span > 0 ? Math.min(1, Math.max(0, (rt - prev.t) / span)) : 1;
        x = prev.x + (curr.x - prev.x) * k;
        y = prev.y + (curr.y - prev.y) * k;
        hdg = lerpHeading(prev.hdg, curr.hdg, k);
      } else if (rt > curr.t) {
        // Late frame: dead-reckon from groundSpeed (game knots) and heading. -y is north.
        const dt = Math.min(MAX_DEAD_RECKON_S, (rt - curr.t) / 1000);
        const d = curr.gs * GAME_KT_TO_STUDS_S * dt;
        const r = (curr.hdg * Math.PI) / 180;
        x = curr.x + Math.sin(r) * d;
        y = curr.y - Math.cos(r) * d;
      }

      const sx = x * z + this.ox;
      const sy = y * z + this.oy;
      const onScreen = sx > -40 && sx < W + 40 && sy > -40 && sy < H + 40;
      t.sprite.visible = onScreen;
      const selected = store.selected === t.callsign;
      const showLabel = onScreen && (selected || !ac.isOnGround || z >= 0.02);
      t.label.visible = showLabel;
      if (!onScreen) continue;

      const color = ac.isEmergencyOccuring
        ? COLOR.emergency
        : selected
          ? COLOR.selected
          : ac.isOnGround
            ? COLOR.ground
            : COLOR.target;
      t.sprite.position.set(sx, sy);
      t.sprite.rotation = (hdg * Math.PI) / 180;
      t.sprite.tint = color;
      t.sprite.scale.set(selected ? 1.3 : 1);

      if (showLabel) {
        t.label.position.set(sx + 16, sy - 28);
        t.label.tint = color;
        this.leaderG.moveTo(sx + 4, sy - 4).lineTo(sx + 14, sy - 14);
        anyLeader = true;
      }
    }
    if (anyLeader) this.leaderG.stroke({ width: 1, color: COLOR.trail, pixelLine: true });
  }

  // ---------------------------------------------------------------- drawing

  private drawTrails() {
    const g = this.trailG;
    g.clear();
    for (const t of this.tracks.values()) {
      if (t.trail.length < 2) continue;
      g.moveTo(t.trail[0].x, t.trail[0].y);
      for (let i = 1; i < t.trail.length; i++) g.lineTo(t.trail[i].x, t.trail[i].y);
    }
    g.stroke({ width: 1, color: COLOR.trail, pixelLine: true });
  }
}
