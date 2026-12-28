import { Application, Assets, BitmapFont, BitmapText, Container, Graphics, Sprite, Texture } from "pixi.js";
import type { AircraftItem, Airport, Fix, MsaFile } from "../../shared/schemas.ts";
import { FT_PER_STUD, GAME_KT_TO_STUDS_S, STUDS_PER_NM } from "../../shared/units.ts";
import { bus, store, type TrafficAlert } from "../store.svelte.ts";
import type { AirportBounds } from "../../shared/schemas.ts";
import { spokenCallsign } from "../../shared/callsigns.ts";

const MIN_ZOOM = 0.002; // px per stud
const MAX_ZOOM = 2;
const AIRCRAFT_LENGTH_STUDS = 130 / FT_PER_STUD;
const AIRCRAFT_WINGSPAN_STUDS = 110 / FT_PER_STUD;
const MIN_AIRCRAFT_SIZE_PX = 20;
const SCOPE_FONT = "24ControlScope";
const DEFAULT_SCOPE_TEXT_SIZE = 13;
const MIN_SCOPE_TEXT_SIZE = 8;
const MAX_SCOPE_TEXT_SIZE = 24;
const WAYPOINT_ALPHA = 0.5;
const FIX_TEXT_REFERENCE_ZOOM = 0.02;
const MIN_FIX_TEXT_ZOOM_SCALE = 0.6;
const DEFAULT_VECTOR_DURATION_SECONDS = 30;
const MIN_VECTOR_DURATION_SECONDS = 10;
const MAX_VECTOR_DURATION_SECONDS = 60;
const DEFAULT_HISTORY_DURATION_SECONDS = 30;
const MIN_HISTORY_DURATION_SECONDS = 10;
const MAX_HISTORY_DURATION_SECONDS = 60;
const MSA_LINE_COLOR = 0x7d7a7a;
const MSA_TEXT_COLOR = 0xffffff;
const MSA_TEXT_WORLD_SIZE = 420;
const MSA_TEXT_MAX_SIZE = 25;
/** Yellow warning inside this distance (1 NM), red alert inside the smaller one (0.5 NM). */
const WARN_SEPARATION_NM = 1;
const ALERT_SEPARATION_NM = 0.5;
/** Airborne aircraft closer than this vertically count as separated. */
const VERTICAL_SEPARATION_FT = 1000;
const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * Airport ground diagrams drawn over the island fill. The SVG is placed in world studs:
 * its top-left sits at `anchor + origin * scale`, and one SVG unit is `scale` studs.
 */
interface GroundDiagram {
  url: string;
  /** Reference-map point for the diagram. */
  anchor: { x: number; y: number };
  /** SVG origin adjustment from the reference map. */
  origin: { x: number; y: number };
  scale: number;
}

const GROUND_DIAGRAMS: Record<string, GroundDiagram> = {
  IRFD: {
    url: new URL("../airports/irfd.svg", import.meta.url).href,
    anchor: { x: -3139, y: 20767 },
    origin: { x: -245.9, y: -297.52 },
    scale: 4.762732,
  },
};
/** Rasterise diagrams at up to this multiple of their natural size so they stay sharp when zoomed in. */
const DIAGRAM_RASTER_SCALE = 4;
const DIAGRAM_MAX_RASTER_PX = 8192;
const MAP_MAX_RASTER_PX = 4096;

let COLOR = {
  bg: 0x192229,
  runway: 0xa6a6a6,
  fix: 0xffdd00,
  trail: 0x49d0fd,
  target: 0x49d0fd,
  ground: 0xa6a6a6,
  selected: 0xffec1f,
  emergency: 0xff4d4d,
  alert: 0xff3b3b,
  warn: 0xffd400,
  islandFill: 0x1c1c1c,
};

function cssColor(variable: string, fallback: number): number {
  const value = getComputedStyle(document.documentElement).getPropertyValue(variable).trim();
  const match = /^#([\da-f]{6})$/i.exec(value);
  return match ? Number.parseInt(match[1], 16) : fallback;
}

function refreshScopeColors() {
  COLOR = {
    bg: cssColor("--radar-background", 0x192229),
    runway: cssColor("--radar-primary", 0xa6a6a6),
    fix: cssColor("--radar-secondary", 0xffdd00),
    trail: cssColor("--arrival-tag", 0x49d0fd),
    target: cssColor("--arrival-tag", 0x49d0fd),
    ground: cssColor("--radar-primary", 0xa6a6a6),
    selected: cssColor("--departure-tag", 0xffec1f),
    emergency: cssColor("--scope-emergency", 0xff4d4d),
    alert: cssColor("--scope-alert", 0xff3b3b),
    warn: cssColor("--scope-warning", 0xffd400),
    islandFill: cssColor("--island-fill", 0x1c1c1c),
  };
}

interface Snap {
  x: number;
  y: number;
  hdg: number;
}

interface TrailPoint {
  time: number;
  x: number;
  y: number;
  sequence: number;
}

interface Track {
  callsign: string;
  /** Callsign as shown on the scope tag. */
  name: string;
  curr: Snap;
  ac: AircraftItem;
  sprite: Sprite;
  label: BitmapText;
  labelText: string;
  expanded: boolean;
  tagOffsetX: number;
  tagOffsetY: number;
  trail: TrailPoint[];
  nextTrailSequence: number;
  seen: boolean;
  /** Set each tick by the conflict check; drives target colour and separation rings. */
  conflict?: TrafficAlert["level"];
}

interface FixItem {
  x: number;
  y: number;
  type: Fix["type"] | "apt";
  sprite: Sprite | null;
  text: BitmapText;
}

interface MsaLabelItem {
  x: number;
  y: number;
  label: BitmapText;
}

/** One end of a measuring line: a free point in world studs, or an aircraft it follows. */
interface MeasureEnd {
  x: number;
  y: number;
  track?: Track;
}

/** Three-digit heading, with north shown as 360. */
function formatHeading(deg: number): string {
  const n = Math.round(((deg % 360) + 360) % 360) % 360;
  return String(n === 0 ? 360 : n).padStart(3, "0");
}

const LABEL_STYLE = { fontFamily: SCOPE_FONT, fontSize: DEFAULT_SCOPE_TEXT_SIZE, fill: 0xffffff, lineHeight: 16 } as const;

function mkText(text: string, tint: number): BitmapText {
  const t = new BitmapText({ text, style: LABEL_STYLE, roundPixels: true });
  t.tint = tint;
  return t;
}

export class Scope {
  private app: Application;
  private host: HTMLElement;

  // Layers, bottom to top. `trailWorld` uses the pan/zoom transform; the rest are screen space.
  private mapWorld = new Container();
  private msaG = new Graphics();
  private msaLabelLayer = new Container();
  private fixLayer = new Container();
  private trailWorld = new Container();
  private ringG = new Graphics();
  private vectorG = new Graphics();
  private aircraftLayer = new Container();
  private labelLayer = new Container();
  private toolLayer = new Container();

  private trailG = new Graphics();
  private leaderG = new Graphics();
  private groundLeaderG = new Graphics();

  private mapSprite: Sprite;
  private groundDiagramWorld = new Container();
  private groundDiagramSprites: { sprite: Sprite; texture: Texture }[] = [];
  private groundDiagramLoadId = 0;
  private mapOutlineSvg: SVGSVGElement;
  private mapOutlineTransform: SVGGElement;
  private mapViewBox: { x: number; y: number; width: number; height: number };
  private mapBounds?: AirportBounds;
  private lastOutlineViewport = "";
  private lastOutlineTransform = "";
  private diamondTex: Texture;
  private planeTex: Texture;

  private tracks = new Map<string, Track>();
  private fixItems: FixItem[] = [];
  private msaAreas: MsaFile["areas"] = [];
  private msaLabels: MsaLabelItem[] = [];

  // View: screen = world * zoom + offset
  private zoom = 0.05;
  private ox = 0;
  private oy = 0;
  private textScale = 1;
  private fixTextScale = 1;
  private vectorDurationSeconds = DEFAULT_VECTOR_DURATION_SECONDS;
  private historyDurationSeconds = DEFAULT_HISTORY_DURATION_SECONDS;
  private trailDrawZoom = -1;
  private trailsDirty = false;
  private viewInitialised = false;

  // Traffic alerts and separation circles
  private trafficAlertsOn = true;
  private separationCircles = false;

  private conflictPairs: { a: Track; b: Track; level: TrafficAlert["level"] }[] = [];

  // Right-click-and-hold measuring line
  private measureG = new Graphics();
  private measureLabels: BitmapText[] = [];
  private measure: { a: MeasureEnd; b: MeasureEnd } | null = null;

  private cleanup: (() => void)[] = [];

  private constructor(app: Application, host: HTMLElement, mapTexture: Texture, mapSvg: string) {
    this.app = app;
    this.host = host;

    const source = new DOMParser().parseFromString(mapSvg, "image/svg+xml");
    const parseError = source.querySelector("parsererror");
    if (parseError) throw new Error(`Failed to parse scope map SVG: ${parseError.textContent ?? "invalid SVG"}`);
    const sourceRoot = source.documentElement;
    const viewBox = sourceRoot.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number);
    if (
      sourceRoot.localName !== "svg"
      || !viewBox
      || viewBox.length !== 4
      || !viewBox.every(Number.isFinite)
      || viewBox[2] <= 0
      || viewBox[3] <= 0
    ) {
      throw new Error("Scope map SVG has an invalid viewBox");
    }
    this.mapViewBox = { x: viewBox[0], y: viewBox[1], width: viewBox[2], height: viewBox[3] };
    this.mapOutlineSvg = document.createElementNS(SVG_NS, "svg");
    this.mapOutlineSvg.setAttribute("aria-hidden", "true");
    this.mapOutlineSvg.style.position = "absolute";
    this.mapOutlineSvg.style.inset = "0";
    this.mapOutlineSvg.style.width = "100%";
    this.mapOutlineSvg.style.height = "100%";
    this.mapOutlineSvg.style.overflow = "hidden";
    this.mapOutlineSvg.style.pointerEvents = "none";
    this.mapOutlineSvg.style.zIndex = "1";
    this.mapOutlineTransform = document.createElementNS(SVG_NS, "g");
    for (const child of Array.from(sourceRoot.children)) {
      const tag = child.localName.toLowerCase();
      if (tag === "defs" || tag === "style") continue;
      const clonedChild = child.cloneNode(true);
      if (!(clonedChild instanceof SVGElement)) continue;
      const shapes = clonedChild.matches("path, polygon")
        ? [clonedChild]
        : Array.from(clonedChild.querySelectorAll("path, polygon"));
      for (const shape of shapes) {
        shape.removeAttribute("class");
        shape.removeAttribute("style");
        shape.setAttribute("fill", "none");
        shape.setAttribute("stroke", `#${COLOR.fix.toString(16).padStart(6, "0")}`);
        shape.setAttribute("stroke-width", "1");
        shape.setAttribute("stroke-linejoin", "round");
        shape.setAttribute("vector-effect", "non-scaling-stroke");
      }
      this.mapOutlineTransform.appendChild(clonedChild);
    }
    this.mapOutlineSvg.appendChild(this.mapOutlineTransform);
    host.appendChild(this.mapOutlineSvg);
    const resizeObserver = new ResizeObserver(() => {
      if (host.clientWidth > 0 && host.clientHeight > 0) this.app.resize();
    });
    resizeObserver.observe(host);
    this.cleanup.push(() => resizeObserver.disconnect());

    const halfLength = AIRCRAFT_LENGTH_STUDS / 2;
    const halfWingspan = AIRCRAFT_WINGSPAN_STUDS / 2;
    const plane = new Graphics()
      .poly([
        0, -halfLength,
        2, -halfLength * 0.84,
        3, -halfLength * 0.3,
        4, -halfLength * 0.18,
        halfWingspan, -halfLength * 0.02,
        halfWingspan, halfLength * 0.1,
        4, halfLength * 0.04,
        3, halfLength * 0.62,
        10, halfLength * 0.82,
        10, halfLength * 0.95,
        0, halfLength * 0.86,
        -10, halfLength * 0.95,
        -10, halfLength * 0.82,
        -3, halfLength * 0.62,
        -4, halfLength * 0.04,
        -halfWingspan, halfLength * 0.1,
        -halfWingspan, -halfLength * 0.02,
        -4, -halfLength * 0.18,
        -3, -halfLength * 0.3,
        -2, -halfLength * 0.84,
      ])
      .fill(0xffffff);
    this.planeTex = app.renderer.generateTexture(plane);
    const diamond = new Graphics().poly([0, -5, 5, 0, 0, 5, -5, 0]).stroke({ width: 1, color: 0xffffff });
    this.diamondTex = app.renderer.generateTexture(diamond);

    this.mapSprite = new Sprite(mapTexture);
    this.mapSprite.tint = COLOR.islandFill;
    this.mapWorld.addChild(this.mapSprite);
    this.mapWorld.addChild(this.groundDiagramWorld);
    this.trailWorld.addChild(this.trailG);
    this.labelLayer.addChild(this.leaderG);
    this.labelLayer.addChild(this.groundLeaderG);
    this.toolLayer.addChild(this.measureG);
    for (let i = 0; i < 3; i++) {
      const label = mkText("", COLOR.selected);
      label.anchor.set(0.5);
      label.visible = false;
      this.measureLabels.push(label);
      this.toolLayer.addChild(label);
    }
    app.stage.addChild(
      this.mapWorld,
      this.msaG,
      this.msaLabelLayer,
      this.fixLayer,
      this.trailWorld,
      this.ringG,
      this.vectorG,
      this.aircraftLayer,
      this.labelLayer,
      this.toolLayer,
    );
  }

  static async create(host: HTMLElement): Promise<Scope> {
    const mapUrl = new URL("../world-map.svg", import.meta.url).href;
    const mapResponse = await fetch(mapUrl);
    if (!mapResponse.ok) throw new Error(`Failed to load scope map SVG: ${mapResponse.status}`);
    const mapSvg = await mapResponse.text();
    refreshScopeColors();
    const mapTexture = await Scope.rasterizeMapFill(mapSvg);
    const app = new Application();
    await app.init({
      resizeTo: host,
      background: COLOR.bg,
      antialias: true,
      resolution: window.devicePixelRatio || 1,
      autoDensity: true,
    });
    try {
      await document.fonts?.load(`500 ${LABEL_STYLE.fontSize}px "JetBrains Mono Variable"`, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789");
    } catch {
      /* fall back to system monospace */
    }
    BitmapFont.install({
      name: SCOPE_FONT,
      style: {
        fontFamily: '"JetBrains Mono Variable", "JetBrains Mono", Consolas, "Courier New", monospace',
        fontSize: LABEL_STYLE.fontSize,
        fontWeight: "500",
        fill: 0xffffff,
      },
      chars: [[" ", "~"]],
      resolution: Math.max(2, window.devicePixelRatio || 1),
      padding: 4,
      dynamicFill: true,
    });
    host.appendChild(app.canvas);
    const scope = new Scope(app, host, mapTexture, mapSvg);
    scope.bindInput();
    app.ticker.add(() => scope.frame());
    bus.focus = (cs) => scope.focus(cs);
    return scope;
  }

  private static async rasterizeMapFill(mapSvg: string): Promise<Texture> {
    const doc = new DOMParser().parseFromString(mapSvg, "image/svg+xml");
    const parseError = doc.querySelector("parsererror");
    if (parseError) throw new Error(`Failed to parse scope map SVG: ${parseError.textContent ?? "invalid SVG"}`);
    const root = doc.documentElement;
    const viewBox = root.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number);
    if (
      root.localName !== "svg"
      || !viewBox
      || viewBox.length !== 4
      || !viewBox.every(Number.isFinite)
      || viewBox[2] <= 0
      || viewBox[3] <= 0
    ) {
      throw new Error("Scope map SVG has an invalid viewBox");
    }

    const scale = MAP_MAX_RASTER_PX / Math.max(viewBox[2], viewBox[3]);
    const width = Math.max(1, Math.round(viewBox[2] * scale));
    const height = Math.max(1, Math.round(viewBox[3] * scale));
    root.setAttribute("width", String(width));
    root.setAttribute("height", String(height));
    for (const node of Array.from(root.querySelectorAll("defs, style"))) node.remove();
    for (const shape of Array.from(root.querySelectorAll("path, polygon"))) {
      shape.removeAttribute("class");
      shape.removeAttribute("style");
      shape.setAttribute("fill", "#ffffff");
    }

    const serialized = new XMLSerializer().serializeToString(root);
    const blobUrl = URL.createObjectURL(new Blob([serialized], { type: "image/svg+xml" }));
    const image = new Image();
    try {
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error("Scope map image failed to load"));
        image.src = blobUrl;
      });
    } finally {
      URL.revokeObjectURL(blobUrl);
    }

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Scope map canvas is unavailable");
    context.clearRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);
    return Texture.from(canvas);
  }

  destroy() {
    for (const fn of this.cleanup) fn();
    this.clearGroundDiagrams();
    this.mapOutlineSvg.remove();
    this.app.destroy(true, { children: true });
  }

  // ---------------------------------------------------------------- data in

  setMap(airports: Airport[], fixes: Fix[], bounds: AirportBounds, msas: MsaFile) {
    this.mapBounds = bounds;
    this.msaAreas = msas.areas;
    for (const item of this.msaLabels) item.label.destroy();
    this.msaLabels = msas.labels.map(({ text, position }) => {
      const label = mkText(text, MSA_TEXT_COLOR);
      label.tint = MSA_TEXT_COLOR;
      label.anchor.set(0.5);
      this.msaLabelLayer.addChild(label);
      return { x: position.x, y: position.y, label };
    });
    this.mapSprite.position.set(bounds.xMin, bounds.yMin);
    this.mapSprite.width = bounds.xMax - bounds.xMin;
    this.mapSprite.height = bounds.yMax - bounds.yMin;
    void this.loadGroundDiagrams(airports);
    for (const f of this.fixItems) {
      f.sprite?.destroy();
      f.text.destroy();
    }
    this.fixItems = [];
    for (const f of fixes) {
      const sprite = new Sprite(this.diamondTex);
      sprite.anchor.set(0.5);
      sprite.tint = COLOR.fix;
      sprite.alpha = WAYPOINT_ALPHA;
      const text = this.createText(f.id, COLOR.fix, this.currentFixTextScale());
      text.alpha = WAYPOINT_ALPHA;
      this.fixLayer.addChild(sprite, text);
      this.fixItems.push({ x: f.x, y: f.y, type: f.type, sprite, text });
    }
    for (const a of airports) {
      const sprite = new Sprite(this.diamondTex);
      sprite.anchor.set(0.5);
      sprite.tint = COLOR.runway;
      const text = this.createText(a.icao, COLOR.runway, this.currentFixTextScale());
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

  private clearGroundDiagrams() {
    this.groundDiagramWorld.removeChildren();
    for (const item of this.groundDiagramSprites) {
      item.sprite.destroy();
      item.texture.destroy(true);
    }
    this.groundDiagramSprites = [];
  }

  private async loadGroundDiagrams(airports: Airport[]) {
    const loadId = ++this.groundDiagramLoadId;
    this.clearGroundDiagrams();

    for (const airport of airports) {
      const diagram = GROUND_DIAGRAMS[airport.icao];
      if (!diagram) continue;

      try {
        const response = await fetch(diagram.url);
        if (!response.ok) throw new Error(`Failed to load ground diagram: ${response.status}`);
        const svg = await response.text();
        const source = new DOMParser().parseFromString(svg, "image/svg+xml");
        const root = source.documentElement;
        const viewBox = root.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number);
        if (!viewBox || viewBox.length !== 4 || viewBox.slice(2).some((value) => !Number.isFinite(value) || value <= 0)) {
          throw new Error("Ground diagram has an invalid viewBox");
        }

        const [, , width, height] = viewBox;
        const rasterScale = Math.min(
          DIAGRAM_RASTER_SCALE,
          DIAGRAM_MAX_RASTER_PX / Math.max(width, height),
        );
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.ceil(width * rasterScale));
        canvas.height = Math.max(1, Math.ceil(height * rasterScale));
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Ground diagram canvas is unavailable");

        const blobUrl = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
        const image = new Image();
        try {
          await new Promise<void>((resolve, reject) => {
            image.onload = () => resolve();
            image.onerror = () => reject(new Error("Ground diagram image failed to load"));
            image.src = blobUrl;
          });
        } finally {
          URL.revokeObjectURL(blobUrl);
        }
        context.drawImage(image, 0, 0, canvas.width, canvas.height);

        if (loadId !== this.groundDiagramLoadId) {
          canvas.width = 0;
          canvas.height = 0;
          continue;
        }

        const texture = Texture.from(canvas);
        const sprite = new Sprite(texture);
        sprite.position.set(
          diagram.anchor.x + diagram.origin.x * diagram.scale,
          diagram.anchor.y + diagram.origin.y * diagram.scale,
        );
        sprite.width = width * diagram.scale;
        sprite.height = height * diagram.scale;
        this.groundDiagramWorld.addChild(sprite);
        this.groundDiagramSprites.push({ sprite, texture });
      } catch (error) {
        console.error(`Unable to render ground diagram for ${airport.icao}:`, error);
      }
    }
  }

  setTextSize(size: number) {
    const safeSize = Number.isFinite(size) ? size : DEFAULT_SCOPE_TEXT_SIZE;
    this.textScale = Math.min(MAX_SCOPE_TEXT_SIZE, Math.max(MIN_SCOPE_TEXT_SIZE, safeSize)) / DEFAULT_SCOPE_TEXT_SIZE;
    for (const t of this.tracks.values()) t.label.scale.set(this.textScale);
    this.updateFixTextScale();
  }

  setIslandOutlineWidth(width: number) {
    const safeWidth = Number.isFinite(width) ? width : 1;
    const strokeWidth = Math.min(1, Math.max(0.1, safeWidth));
    for (const shape of this.mapOutlineTransform.querySelectorAll("path, polygon")) {
      shape.setAttribute("stroke-width", String(strokeWidth));
    }
  }

  setThemeColors() {
    refreshScopeColors();
    this.app.renderer.background.color = COLOR.bg;
    this.mapSprite.tint = COLOR.islandFill;
    for (const shape of this.mapOutlineTransform.querySelectorAll("path, polygon")) {
      shape.setAttribute("stroke", `#${COLOR.fix.toString(16).padStart(6, "0")}`);
    }
    for (const item of this.fixItems) {
      const tint = item.type === "apt" ? COLOR.runway : COLOR.fix;
      if (item.sprite) item.sprite.tint = tint;
      item.text.tint = tint;
    }
    for (const track of this.tracks.values()) track.label.tint = COLOR.target;
    for (const label of this.measureLabels) label.tint = COLOR.selected;
    this.trailsDirty = true;
  }

  setVectorDuration(seconds: number) {
    const safeSeconds = Number.isFinite(seconds) ? seconds : DEFAULT_VECTOR_DURATION_SECONDS;
    this.vectorDurationSeconds = Math.min(MAX_VECTOR_DURATION_SECONDS, Math.max(MIN_VECTOR_DURATION_SECONDS, safeSeconds));
  }

  setHistoryDuration(seconds: number) {
    const safeSeconds = Number.isFinite(seconds) ? seconds : DEFAULT_HISTORY_DURATION_SECONDS;
    this.historyDurationSeconds = Math.min(
      MAX_HISTORY_DURATION_SECONDS,
      Math.max(MIN_HISTORY_DURATION_SECONDS, safeSeconds),
    );
    this.pruneTrails(performance.now());
    this.trailsDirty = true;
  }

  setTrafficAlerts(on: boolean) {
    this.trafficAlertsOn = on;
    this.updateConflicts();
  }

  setSeparationCircles(on: boolean) {
    this.separationCircles = on;
  }



  private currentFixTextScale() {
    const zoomScale = Math.max(MIN_FIX_TEXT_ZOOM_SCALE, Math.min(1, Math.sqrt(this.zoom / FIX_TEXT_REFERENCE_ZOOM)));
    return this.textScale * zoomScale;
  }

  private updateFixTextScale() {
    const scale = this.currentFixTextScale();
    if (scale === this.fixTextScale) return;
    this.fixTextScale = scale;
    for (const f of this.fixItems) f.text.scale.set(scale);
  }

  private createText(text: string, tint: number, scale = this.textScale) {
    const label = mkText(text, tint);
    label.scale.set(scale);
    return label;
  }

  private tagText(track: Track): string {
    const ac = track.ac;
    if (!track.expanded) {
      const alt = ac.isOnGround ? "GND" : String(Math.max(0, Math.round(ac.altitude / 100))).padStart(3, "0");
      return `${track.name}\n${alt} ${Math.round(ac.groundSpeed)}`;
    }

    const plan = store.planFor(ac)?.plan;
    if (!plan) {
      return `${track.name}\nNO FLIGHT PLAN\nAIRCRAFT ${ac.aircraftType || "—"}\nPILOT ${ac.playerName || "—"}`;
    }

    const route = plan.route?.trim();
    const routeWords = route && route !== "N/A"
      ? route.split(/\s+/).flatMap((word) => word.match(/.{1,36}/g) ?? [word])
      : ["N/A"];
    const routeLines = routeWords.reduce<string[]>((lines, word) => {
      const last = lines[lines.length - 1];
      if (last && last.length + word.length + 1 <= 36) lines[lines.length - 1] = `${last} ${word}`;
      else lines.push(word);
      return lines;
    }, []);
    return [
      `CALLSIGN ${store.editedCallsign(plan.realcallsign) ?? (plan.callsign || track.name)}`,
      `PILOT ${plan.robloxName || ac.playerName || "—"}`,
      `AIRCRAFT ${plan.aircraft || ac.aircraftType || "—"}`,
      `RULES ${plan.flightrules || "—"}`,
      `DEP ${plan.departing || "—"} ARR ${plan.arriving || "—"}`,
      `FL ${plan.flightlevel || "—"}`,
      `ROUTE ${routeLines[0] || "N/A"}`,
      ...routeLines.slice(1).map((line) => `      ${line}`),
    ].join("\n");
  }

  private refreshTagText(track: Track) {
    const text = this.tagText(track);
    if (text === track.labelText) return;
    track.labelText = text;
    track.label.text = text;
  }

  /** Name on the tag: a callsign edited on a strip wins over the flight plan's, which wins over the in-game one. */
  private displayCallsign(ac: AircraftItem): string {
    const plan = store.planFor(ac)?.plan;
    const planCallsign = (plan && store.editedCallsign(plan.realcallsign)) ?? plan?.callsign;
    const planName = typeof planCallsign === "string" ? planCallsign.trim() : "";
    return (
      spokenCallsign(planName) ??
      (planName && planName !== "N/A" ? planName : spokenCallsign(ac.callsign) ?? ac.callsign)
    );
  }

  /** Re-derive every tag name after a strip edit, without waiting for the next tick. */
  refreshNames() {
    for (const track of this.tracks.values()) {
      track.name = this.displayCallsign(track.ac);
      this.refreshTagText(track);
    }
    this.updateConflicts();
  }

  reset() {
    for (const t of this.tracks.values()) this.removeTrack(t);
    this.tracks.clear();
    this.conflictPairs = [];
    store.trafficAlerts = [];
    this.trailsDirty = true;
  }

  /** Called once per upstream tick (~1 Hz) with the full aircraft list. */
  ingest(list: AircraftItem[]) {
    const now = performance.now();
    for (const t of this.tracks.values()) t.seen = false;

    for (const ac of list) {
      const snap: Snap = { x: ac.position.x, y: ac.position.y, hdg: ac.heading };
      const displayCallsign = this.displayCallsign(ac);
      let tr = this.tracks.get(ac.callsign);
      if (!tr) {
        const sprite = new Sprite(this.planeTex);
        sprite.anchor.set(0.5);
        const label = this.createText(displayCallsign, COLOR.target);
        this.aircraftLayer.addChild(sprite);
        this.labelLayer.addChild(label);
        tr = {
          callsign: ac.callsign,
          name: displayCallsign,
          curr: snap,
          ac,
          sprite,
          label,
          labelText: "",
          expanded: false,
          tagOffsetX: 0,
          tagOffsetY: 0,
          trail: [],
          nextTrailSequence: 0,
          seen: true,
        };
        this.tracks.set(ac.callsign, tr);
      } else {
        tr.curr = snap;
        tr.ac = ac;
        tr.name = displayCallsign;
        tr.seen = true;
      }
      if (ac.isOnGround) {
        tr.trail = [];
        tr.nextTrailSequence = 0;
      } else {
        tr.trail.push({ time: now, x: snap.x, y: snap.y, sequence: tr.nextTrailSequence++ });
      }

      this.refreshTagText(tr);
    }

    for (const [cs, t] of this.tracks) {
      if (!t.seen) {
        this.removeTrack(t);
        this.tracks.delete(cs);
      }
    }
    this.trailsDirty = true;
    this.updateConflicts();
  }

  /**
   * Finds airborne pairs less than 1000 ft apart vertically that are currently within 0.5 NM ("alert", red)
   * or within 1 NM ("warn", yellow). Uses current distance only, with no prediction.
   * Runs once per tick, which is cheap at the aircraft counts this sees.
   */
  private updateConflicts() {
    for (const t of this.tracks.values()) t.conflict = undefined;
    this.conflictPairs = [];
    const alerts: TrafficAlert[] = [];

    if (this.trafficAlertsOn) {
      const warnDistance = WARN_SEPARATION_NM * STUDS_PER_NM;
      const alertDistance = ALERT_SEPARATION_NM * STUDS_PER_NM;
      const airborne = [...this.tracks.values()].filter((t) => !t.ac.isOnGround);
      for (let i = 0; i < airborne.length; i++) {
        const a = airborne[i];
        for (let j = i + 1; j < airborne.length; j++) {
          const b = airborne[j];
          const verticalFt = Math.abs(a.ac.altitude - b.ac.altitude);
          if (!(verticalFt < VERTICAL_SEPARATION_FT)) continue;

          const dx = b.curr.x - a.curr.x;
          const dy = b.curr.y - a.curr.y;
          const distance = Math.hypot(dx, dy);
          let level: TrafficAlert["level"] | null = null;
          if (distance < alertDistance) level = "alert";
          else if (distance < warnDistance) level = "warn";
          if (!level) continue;

          a.conflict = level === "alert" || a.conflict === "alert" ? "alert" : "warn";
          b.conflict = level === "alert" || b.conflict === "alert" ? "alert" : "warn";
          this.conflictPairs.push({ a, b, level });
          alerts.push({
            level,
            aKey: a.callsign,
            bKey: b.callsign,
            aName: a.name,
            bName: b.name,
            distanceNm: distance / STUDS_PER_NM,
            verticalFt,
          });
        }
      }
    }

    // Red alerts first, then the closest pairs.
    alerts.sort(
      (x, y) => (x.level === y.level ? 0 : x.level === "alert" ? -1 : 1) || x.distanceNm - y.distanceNm,
    );
    if (alerts.length || store.trafficAlerts.length) store.trafficAlerts = alerts;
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
    let draggedLabel: Track | null = null;
    let moved = 0;
    let lx = 0;
    let ly = 0;

    let measuring = false;

    const down = (e: PointerEvent) => {
      if (e.button === 2) {
        const label = this.labelAt(e.clientX, e.clientY);
        if (label) {
          e.preventDefault();
          label.expanded = !label.expanded;
          this.refreshTagText(label);
          return;
        }
        // Right-click and hold: draw a distance/heading line until release.
        if (dragging || draggedLabel) return;
        const start = this.measureEndAt(e.clientX, e.clientY);
        this.measure = { a: start, b: { x: start.x, y: start.y } };
        measuring = true;
        canvas.setPointerCapture(e.pointerId);
        return;
      }
      if (e.button !== 0) return;
      const label = this.labelAt(e.clientX, e.clientY);
      if (label) {
        draggedLabel = label;
        moved = 0;
        lx = e.clientX;
        ly = e.clientY;
        canvas.setPointerCapture(e.pointerId);
        return;
      }
      dragging = true;
      moved = 0;
      lx = e.clientX;
      ly = e.clientY;
      canvas.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (measuring && this.measure) {
        this.measure.b = this.measureEndAt(e.clientX, e.clientY);
        return;
      }
      if (draggedLabel) {
        if (this.tracks.get(draggedLabel.callsign) !== draggedLabel) {
          draggedLabel = null;
          return;
        }
        draggedLabel.tagOffsetX += e.clientX - lx;
        draggedLabel.tagOffsetY += e.clientY - ly;
        lx = e.clientX;
        ly = e.clientY;
        return;
      }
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
      if (measuring && e.button === 2) {
        measuring = false;
        this.measure = null;
        return;
      }
      if (draggedLabel) {
        draggedLabel = null;
        return;
      }
      if (!dragging) return;
      dragging = false;
      if (moved < 4) this.pick(e.clientX, e.clientY);
    };
    const cancel = () => {
      dragging = false;
      draggedLabel = null;
      measuring = false;
      this.measure = null;
    };
    const resetTagPosition = (e: MouseEvent) => {
      if (e.button !== 0) return;
      const label = this.labelAt(e.clientX, e.clientY);
      if (!label) return;
      label.tagOffsetX = 0;
      label.tagOffsetY = 0;
    };
    const suppressContextMenu = (e: MouseEvent) => e.preventDefault();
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
    canvas.addEventListener("pointercancel", cancel);
    canvas.addEventListener("wheel", wheel, { passive: false });
    canvas.addEventListener("dblclick", resetTagPosition);
    canvas.addEventListener("contextmenu", suppressContextMenu);
    this.cleanup.push(() => {
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", cancel);
      canvas.removeEventListener("wheel", wheel);
      canvas.removeEventListener("dblclick", resetTagPosition);
      canvas.removeEventListener("contextmenu", suppressContextMenu);
    });
  }

  /** Measuring-line end at a pointer position: snaps to an aircraft within 14px and then follows it. */
  private measureEndAt(clientX: number, clientY: number): MeasureEnd {
    const rect = this.app.canvas.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    let best: Track | undefined;
    let bestD = 14;
    for (const t of this.tracks.values()) {
      if (!t.sprite.visible) continue;
      const d = Math.hypot(t.sprite.x - px, t.sprite.y - py);
      if (d < bestD) {
        bestD = d;
        best = t;
      }
    }
    if (best) return { x: best.curr.x, y: best.curr.y, track: best };
    return { x: (px - this.ox) / this.zoom, y: (py - this.oy) / this.zoom };
  }

  /** Right-click-and-hold line: distance in the middle, heading from each end towards the other. */
  private drawMeasure() {
    const g = this.measureG;
    g.clear();
    const [headA, headB, dist] = this.measureLabels;
    const hide = () => {
      for (const label of this.measureLabels) label.visible = false;
    };
    const m = this.measure;
    if (!m) return hide();

    const z = this.zoom;
    const ax = m.a.track ? m.a.track.curr.x : m.a.x;
    const ay = m.a.track ? m.a.track.curr.y : m.a.y;
    const bx = m.b.track ? m.b.track.curr.x : m.b.x;
    const by = m.b.track ? m.b.track.curr.y : m.b.y;
    const sx1 = ax * z + this.ox;
    const sy1 = ay * z + this.oy;
    const sx2 = bx * z + this.ox;
    const sy2 = by * z + this.oy;
    const len = Math.hypot(sx2 - sx1, sy2 - sy1);
    if (len < 4) return hide();

    g.moveTo(sx1, sy1).lineTo(sx2, sy2).circle(sx1, sy1, 3).circle(sx2, sy2, 3);
    g.stroke({ width: 1, color: COLOR.selected, pixelLine: true });

    const wdx = bx - ax;
    const wdy = by - ay;
    const bearing = ((Math.atan2(wdx, -wdy) * 180) / Math.PI + 360) % 360; // -y is north
    const ux = (sx2 - sx1) / len;
    const uy = (sy2 - sy1) / len;
    let nx = -uy;
    let ny = ux;
    if (ny > 0) {
      nx = -nx;
      ny = -ny;
    }
    const place = (label: BitmapText, text: string, x: number, y: number) => {
      label.text = text;
      label.scale.set(this.textScale);
      label.position.set(x, y);
      label.visible = true;
    };
    place(headA, formatHeading(bearing), sx1 - ux * 26, sy1 - uy * 26);
    place(headB, formatHeading(bearing + 180), sx2 + ux * 26, sy2 + uy * 26);
    place(
      dist,
      `${(Math.hypot(wdx, wdy) / STUDS_PER_NM).toFixed(1)} NM`,
      (sx1 + sx2) / 2 + nx * 14,
      (sy1 + sy2) / 2 + ny * 14,
    );
  }

  private labelAt(clientX: number, clientY: number) {
    const rect = this.app.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    for (const track of Array.from(this.tracks.values()).reverse()) {
      if (!track.label.visible) continue;
      const bounds = track.label.getBounds();
      const padding = 6;
      if (
        x >= bounds.minX - padding
        && x <= bounds.maxX + padding
        && y >= bounds.minY - padding
        && y <= bounds.maxY + padding
      ) {
        return track;
      }
    }
    return null;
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

    this.mapWorld.position.set(this.ox, this.oy);
    this.mapWorld.scale.set(z);
    this.updateMapOutline(W, H, z);
    this.trailWorld.position.set(this.ox, this.oy);
    this.trailWorld.scale.set(z);
    this.updateFixTextScale();
    this.drawMsas(W, H);
    if (z !== this.trailDrawZoom) {
      this.trailDrawZoom = z;
      this.trailsDirty = true;
    }

    this.pruneTrails(performance.now());
    if (this.trailsDirty) {
      this.drawTrails();
      this.trailsDirty = false;
    }

    this.updateFixes(W, H);
    this.updateAircraft(W, H);
    this.drawMeasure();
  }

  private updateMapOutline(width: number, height: number, zoom: number) {
    const viewport = `0 0 ${width} ${height}`;
    if (viewport !== this.lastOutlineViewport) {
      this.mapOutlineSvg.setAttribute("viewBox", viewport);
      this.lastOutlineViewport = viewport;
    }
    const bounds = this.mapBounds;
    if (!bounds) return;
    const scaleX = ((bounds.xMax - bounds.xMin) / this.mapViewBox.width) * zoom;
    const scaleY = ((bounds.yMax - bounds.yMin) / this.mapViewBox.height) * zoom;
    const translateX = bounds.xMin * zoom + this.ox - this.mapViewBox.x * scaleX;
    const translateY = bounds.yMin * zoom + this.oy - this.mapViewBox.y * scaleY;
    const transform = `matrix(${scaleX} 0 0 ${scaleY} ${translateX} ${translateY})`;
    if (transform !== this.lastOutlineTransform) {
      this.mapOutlineTransform.setAttribute("transform", transform);
      this.lastOutlineTransform = transform;
    }
  }

  private updateFixes(W: number, H: number) {
    const z = this.zoom;
    for (const f of this.fixItems) {
      const sx = f.x * z + this.ox;
      const sy = f.y * z + this.oy;
      const vis = sx > -60 && sx < W + 60 && sy > -20 && sy < H + 20;
      f.text.visible = vis;
      if (f.sprite) f.sprite.visible = vis;
      if (!vis) continue;
      f.text.position.set(sx + 7, sy - 6);
      f.sprite?.position.set(sx, sy);
    }
  }

  private drawMsas(width: number, height: number) {
    const zoom = this.zoom;
    this.msaG.clear();
    for (const area of this.msaAreas) {
      for (const [index, point] of area.polygon.entries()) {
        const x = point.x * zoom + this.ox;
        const y = point.y * zoom + this.oy;
        if (index === 0) this.msaG.moveTo(x, y);
        else this.msaG.lineTo(x, y);
      }
      this.msaG.closePath();
    }
    if (this.msaAreas.length) {
      this.msaG.stroke({ width: 1, color: MSA_LINE_COLOR, pixelLine: true });
    }

    const textScale = Math.min(MSA_TEXT_MAX_SIZE, MSA_TEXT_WORLD_SIZE * zoom * this.textScale) /
      DEFAULT_SCOPE_TEXT_SIZE;
    for (const item of this.msaLabels) {
      const x = item.x * zoom + this.ox;
      const y = item.y * zoom + this.oy;
      const visible = x > -MSA_TEXT_MAX_SIZE && x < width + MSA_TEXT_MAX_SIZE &&
        y > -MSA_TEXT_MAX_SIZE && y < height + MSA_TEXT_MAX_SIZE;
      item.label.visible = visible;
      if (!visible) continue;
      item.label.position.set(x, y);
      item.label.scale.set(textScale);
    }
  }

  private updateAircraft(W: number, H: number) {
    const z = this.zoom;
    const iconScale = Math.max(z, MIN_AIRCRAFT_SIZE_PX / AIRCRAFT_LENGTH_STUDS);
    this.leaderG.clear();
    this.groundLeaderG.clear();
    this.vectorG.clear();
    let anyLeader = false;
    let anyGroundLeader = false;
    let anyVector = false;

    for (const t of this.tracks.values()) {
      const { curr, ac } = t;

      const sx = curr.x * z + this.ox;
      const sy = curr.y * z + this.oy;
      const iconRadius = Math.max(AIRCRAFT_LENGTH_STUDS, AIRCRAFT_WINGSPAN_STUDS) * iconScale / 2;
      const onScreen = sx > -40 - iconRadius && sx < W + 40 + iconRadius
        && sy > -40 - iconRadius && sy < H + 40 + iconRadius;
      t.sprite.visible = onScreen;
      const selected = store.selected === t.callsign;
      const showLabel = onScreen && (selected || !ac.isOnGround || z >= 0.02);
      t.label.visible = showLabel;
      if (!onScreen) continue;

      const color = ac.isEmergencyOccuring
        ? COLOR.emergency
        : t.conflict === "alert"
          ? COLOR.alert
          : t.conflict === "warn"
            ? COLOR.warn
            : selected
              ? COLOR.selected
              : ac.isOnGround
                ? COLOR.ground
                : COLOR.target;
      t.sprite.position.set(sx, sy);
      t.sprite.rotation = (curr.hdg * Math.PI) / 180;
      t.sprite.tint = color;
      t.sprite.scale.set(iconScale);

      if (!ac.isOnGround && Number.isFinite(ac.groundSpeed) && ac.groundSpeed > 0) {
        const distance = ac.groundSpeed * GAME_KT_TO_STUDS_S * this.vectorDurationSeconds;
        const heading = (curr.hdg * Math.PI) / 180;
        this.vectorG.moveTo(sx, sy).lineTo(
          sx + Math.sin(heading) * distance * z,
          sy - Math.cos(heading) * distance * z,
        );
        anyVector = true;
      }

      if (showLabel) {
        const labelX = sx + 16 + t.tagOffsetX;
        const labelY = sy - 28 + t.tagOffsetY;
        t.label.position.set(labelX, labelY);
        t.label.tint = color;
        const leader = ac.isOnGround ? this.groundLeaderG : this.leaderG;
        leader.moveTo(sx + 4, sy - 4).lineTo(labelX, labelY + t.label.height / 2);
        if (ac.isOnGround) anyGroundLeader = true;
        else anyLeader = true;
      }
    }
    if (anyLeader) this.leaderG.stroke({ width: 1, color: COLOR.trail, pixelLine: true });
    if (anyGroundLeader) this.groundLeaderG.stroke({ width: 1, color: COLOR.ground, pixelLine: true });
    if (anyVector) this.vectorG.stroke({ width: 1, color: COLOR.trail, pixelLine: true });
    this.drawSeparation(W, H);
  }

  /** Separation circles (0.5 NM radius, so touching circles = the 1 NM warning distance) and conflict lines. */
  private drawSeparation(W: number, H: number) {
    const g = this.ringG;
    g.clear();
    const z = this.zoom;
    const radius = (WARN_SEPARATION_NM / 2) * STUDS_PER_NM * z;
    const toScreen = (t: Track): [number, number] => [t.curr.x * z + this.ox, t.curr.y * z + this.oy];

    if (this.separationCircles) {
      const normal: [number, number][] = [];
      const warn: [number, number][] = [];
      const alert: [number, number][] = [];
      for (const t of this.tracks.values()) {
        if (t.ac.isOnGround) continue;
        const [sx, sy] = toScreen(t);
        if (sx < -radius || sx > W + radius || sy < -radius || sy > H + radius) continue;
        (t.conflict === "alert" ? alert : t.conflict === "warn" ? warn : normal).push([sx, sy]);
      }
      const ring = (points: [number, number][], style: { width: number; color: number; alpha: number }) => {
        if (!points.length) return;
        for (const [x, y] of points) g.circle(x, y, radius);
        g.stroke(style);
      };
      ring(normal, { width: 1, color: COLOR.trail, alpha: 0.35 });
      ring(warn, { width: 1.5, color: COLOR.warn, alpha: 0.9 });
      ring(alert, { width: 2, color: COLOR.alert, alpha: 1 });
    }

    // A line between the two aircraft of each conflict, so it's clear who is involved.
    for (const level of ["warn", "alert"] as const) {
      let any = false;
      for (const pair of this.conflictPairs) {
        if (pair.level !== level) continue;
        const [ax, ay] = toScreen(pair.a);
        const [bx, by] = toScreen(pair.b);
        g.moveTo(ax, ay).lineTo(bx, by);
        any = true;
      }
      if (any) g.stroke({ width: level === "alert" ? 2 : 1.5, color: level === "alert" ? COLOR.alert : COLOR.warn, alpha: 0.9 });
    }
  }

  // ---------------------------------------------------------------- drawing

  private pruneTrails(now: number) {
    const cutoff = now - this.historyDurationSeconds * 1000;
    for (const t of this.tracks.values()) {
      while (t.trail.length && t.trail[0].time < cutoff) {
        t.trail.shift();
        this.trailsDirty = true;
      }
    }
  }

  private drawTrails() {
    const g = this.trailG;
    g.clear();
    const radius = 1.5 / this.zoom;
    let hasDots = false;
    for (const t of this.tracks.values()) {
      if (t.ac.isOnGround) continue;
      for (const point of t.trail) {
        if (point.sequence % 2 !== 0) continue;
        g.circle(point.x, point.y, radius);
        hasDots = true;
      }
    }
    if (hasDots) g.fill(COLOR.trail);
  }
}
