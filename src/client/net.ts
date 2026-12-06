import type { ClientMsgT, ServerMsg } from "../shared/protocol.ts";
import type { Server } from "../shared/protocol.ts";
import { stripKey, store } from "./store.svelte.ts";
import type { Scope } from "./scope/Scope.ts";

let ws: WebSocket | null = null;
let scope: Scope | null = null;
let attempt = 0;
let pingTimer: ReturnType<typeof setInterval> | undefined;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

export function send(msg: ClientMsgT) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

export function switchServer(server: Server) {
  if (store.server !== server) store.clearWindows();
  store.setServer(server);
  send({ t: "SUB", server });
}

export function startNet(s: Scope) {
  scope = s;
  open();
}

function open() {
  // Relative URL so dev (Vite proxy) and prod (Cloudflare Tunnel) need no config.
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const sock = new WebSocket(`${proto}//${location.host}/ws`);
  ws = sock;

  sock.onopen = () => {
    attempt = 0;
    store.connected = true;
    send({ t: "SUB", server: store.server });
    // Keeps Cloudflare from closing idle sockets and lets us detect dead ones.
    clearInterval(pingTimer);
    pingTimer = setInterval(() => send({ t: "PING" }), 30_000);
  };

  sock.onmessage = (e) => {
    let m: ServerMsg;
    try {
      m = JSON.parse(e.data as string) as ServerMsg;
    } catch {
      return;
    }
    handle(m);
  };

  sock.onclose = () => {
    store.connected = false;
    clearInterval(pingTimer);
    const base = Math.min(30_000, 1000 * 2 ** attempt++);
    reconnectTimer = setTimeout(open, base / 2 + Math.random() * (base / 2));
  };
  sock.onerror = () => sock.close();
}

function handle(m: ServerMsg) {
  switch (m.t) {
    case "SNAPSHOT": {
      store.resetLive();
      scope?.reset();
      store.plans = Object.fromEntries(m.plans.map((p) => [p.plan.realcallsign, p]));
      store.controllers = m.ctrl;
      store.atis = Object.fromEntries(m.atis.map((a) => [a.airport, a]));
      store.strips = Object.fromEntries(m.strips.map((s) => [stripKey(s.realcallsign, s.airport), s]));
      store.acft = m.acft;
      scope?.ingest(m.acft);
      break;
    }
    case "TICK":
      store.acft = m.acft;
      store.lastS = m.s;
      scope?.ingest(m.acft);
      break;
    case "PLAN":
      store.plans[m.plan.plan.realcallsign] = m.plan;
      break;
    case "PLAN_DEL":
      delete store.plans[m.realcallsign];
      break;
    case "CONTROLLERS":
      store.controllers = m.d;
      break;
    case "ATIS":
      store.atis[m.d.airport] = m.d;
      break;
    case "STRIPS":
      for (const s of m.strips) store.strips[stripKey(s.realcallsign, s.airport)] = s;
      scope?.refreshNames();
      break;
    case "STRIP_DEL":
      delete store.strips[stripKey(m.realcallsign, m.airport)];
      scope?.refreshNames();
      break;
    case "STATUS":
      store.upstream = m.upstream;
      store.stale = m.stale;
      break;
    case "PONG":
      break;
  }
}

export function stopNet() {
  clearInterval(pingTimer);
  clearTimeout(reconnectTimer);
  if (ws) ws.onclose = null; // don't auto-reconnect on intentional shutdown
  ws?.close();
}
