<script lang="ts">
  import { onMount } from "svelte";
  import { bus, store } from "./store.svelte.ts";
  import { startNet, stopNet } from "./net.ts";
  import { Scope } from "./scope/Scope.ts";
  import type { MapData } from "../shared/protocol.ts";
  import type { Bay, Position } from "../shared/schemas.ts";
  import { distanceNM } from "../shared/units.ts";
  import Window from "./windows/Window.svelte";
  import StripBay from "./windows/StripBay.svelte";
  import InfoPanel from "./windows/InfoPanel.svelte";
  import TimerPanel from "./windows/TimerPanel.svelte";

  const LS_SETTINGS = "24control.settings";
  const SETTING_DEFAULTS = {
    scopeTextSize: 13,
    islandOutlineWidth: 1,
    vectorDurationSeconds: 30,
    historyDurationSeconds: 30,
    stripSize: 1,

  };
  const SETTING_RANGES: Record<keyof typeof SETTING_DEFAULTS, [number, number]> = {
    scopeTextSize: [8, 24],
    islandOutlineWidth: [0.5, 2],
    vectorDurationSeconds: [10, 60],
    historyDurationSeconds: [10, 60],
    stripSize: [0.7, 1.6],

  };
  const TOGGLE_DEFAULTS = { trafficAlerts: true, separationCircles: false, autoFillRunway: true };
  type Settings = typeof SETTING_DEFAULTS & typeof TOGGLE_DEFAULTS;

  /** Read saved settings from this device, ignoring anything missing or out of range. */
  function loadSettings(): Settings {
    const settings: Settings = { ...SETTING_DEFAULTS, ...TOGGLE_DEFAULTS };
    try {
      const raw = localStorage.getItem(LS_SETTINGS);
      const saved: unknown = raw ? JSON.parse(raw) : null;
      if (typeof saved === "object" && saved !== null) {
        for (const key of Object.keys(SETTING_DEFAULTS) as (keyof typeof SETTING_DEFAULTS)[]) {
          const value = (saved as Record<string, unknown>)[key];
          const [min, max] = SETTING_RANGES[key];
          if (typeof value === "number" && Number.isFinite(value) && value >= min && value <= max) settings[key] = value;
        }
        for (const key of Object.keys(TOGGLE_DEFAULTS) as (keyof typeof TOGGLE_DEFAULTS)[]) {
          const value = (saved as Record<string, unknown>)[key];
          if (typeof value === "boolean") settings[key] = value;
        }
      }
    } catch (error) {
      console.error("Failed to load saved settings", error);
    }
    return settings;
  }

  function saveSettings() {
    try {
      localStorage.setItem(
        LS_SETTINGS,
        JSON.stringify({
          scopeTextSize,
          islandOutlineWidth,
          vectorDurationSeconds,
          historyDurationSeconds,
          stripSize,

          trafficAlerts,
          separationCircles,
          autoFillRunway,
        }),
      );
    } catch {
      /* storage full or unavailable */
    }
  }

  const savedSettings = loadSettings();

  const APP_VERSION = __APP_VERSION__;
  let host: HTMLDivElement;
  let airportSel = $state("");
  let stationSel = $state("");
  let setupOpen = $state(true);
  let settingsOpen = $state(false);
  let updateAvailable = $state(false);
  let scopeTextSize = $state(savedSettings.scopeTextSize);
  let islandOutlineWidth = $state(savedSettings.islandOutlineWidth);
  let vectorDurationSeconds = $state(savedSettings.vectorDurationSeconds);
  let historyDurationSeconds = $state(savedSettings.historyDurationSeconds);
  let stripSize = $state(savedSettings.stripSize);
  let trafficAlerts = $state(savedSettings.trafficAlerts);
  let separationCircles = $state(savedSettings.separationCircles);
  let autoFillRunway = $state(savedSettings.autoFillRunway);

  store.stripScale = savedSettings.stripSize;
  let activeScope: Scope | undefined;
  let onlineStationsElement: HTMLElement;

  async function checkForUpdate() {
    try {
      const response = await fetch("/api/version", { cache: "no-store" });
      if (!response.ok) throw new Error(`Version check failed: HTTP ${response.status}`);
      const data: unknown = await response.json();
      if (typeof data !== "object" || data === null || !("version" in data) || typeof data.version !== "string") {
        throw new Error("Version check returned an invalid response");
      }
      updateAvailable = data.version !== APP_VERSION;
    } catch (error) {
      console.error("Failed to check for app updates", error);
    }
  }

  const bays: [Bay, string][] = [
    ["dep", "DEP"],
    ["arr", "ARR"],
  ];
  const ctrBays: [Bay, string][] = [...bays, ["enr", "ENR"]];

  /** Enroute bays are only for CTR positions. */
  function baysFor(position: string): [Bay, string][] {
    return position === "CTR" ? ctrBays : bays;
  }

  const icao = $derived(airportSel || store.airports[0]?.icao || "");
  const selectedAirport = $derived(store.airports.find((airport) => airport.icao === icao));
  const stationOptions = $derived.by(() =>
    store.controllers
      .filter((station) => {
        return station.position === "CTR"
          ? selectedAirport?.ctrControllers.includes(station.airport) === true
          : station.airport === icao;
      })
      .map(stationRow)
      .sort((a, b) => a.station.airport.localeCompare(b.station.airport) || a.station.position.localeCompare(b.station.position)),
  );
  const selectedStation = $derived(stationOptions.find((row) => row.key === stationSel));
  const onlineStations = $derived.by(() =>
    store.controllers
      .filter((station) => station.holder)
      .map(stationRow)
      .sort((a, b) => a.station.airport.localeCompare(b.station.airport) || a.station.position.localeCompare(b.station.position)),
  );

  /** Wind to show for an airport: from its ATIS if it states one, else from the nearest aircraft's wind reading. */
  const WIND_AIRCRAFT_RANGE_NM = 10;
  const ATIS_WIND_PATTERNS = [
    /\b(\d{3}|VRB)(\d{2,3})(?:G\d{2,3})?KT\b/i, // METAR style: 27010KT
    /\bWINDS?\s*:?\s*(\d{3}|VRB)\s*(?:\/|AT|DEG\w*)?\s*(\d{1,3})\b/i, // WIND 270/10, WIND 270 AT 10
    /\b(\d{3}|VRB)\s*\/\s*(\d{1,3})\b/i, // bare 270/10
  ];

  function atisWind(content: string): string | undefined {
    for (const pattern of ATIS_WIND_PATTERNS) {
      const match = pattern.exec(content);
      if (match) return `${match[1]}/${Number(match[2])}`;
    }
    return undefined;
  }

  function windFor(code: string): string | undefined {
    const fromAtis = atisWind(store.atis[code]?.content ?? "");
    if (fromAtis) return fromAtis;
    const airport = store.airports.find((entry) => entry.icao === code);
    if (!airport) return undefined;
    let best: { wind: string; distance: number } | undefined;
    for (const ac of store.acft) {
      if (!ac.wind) continue;
      const distance = distanceNM(ac.position, { x: airport.x, y: airport.y });
      if (distance <= WIND_AIRCRAFT_RANGE_NM && (!best || distance < best.distance)) best = { wind: ac.wind, distance };
    }
    return best?.wind;
  }

  /**
   * Winds for a CTR station: the main airport you chose in Setup, plus its top-down airports, and only while
   * nobody else has a top-down airport's tower or ground online. None as an observer or on a tower/ground station.
   */
  const controlledWinds = $derived.by(() => {
    if (selectedStation?.station.position !== "CTR") return [];
    const staffedElsewhere = new Set(
      store.controllers.filter((c) => c.holder && c.position !== "CTR").map((c) => c.airport),
    );
    const topDowns = airportsForStation("CTR").filter((code) => code !== icao && !staffedElsewhere.has(code));
    return [icao, ...[...topDowns].sort()].filter(Boolean).map((code) => ({ code, wind: windFor(code) }));
  });

  function airportsForStation(position: string) {
    return position === "CTR" ? (selectedAirport?.topDowns ?? []) : icao ? [icao] : [];
  }

  function openStationBay(bay: Bay) {
    if (!selectedStation) return;
    const airports = airportsForStation(selectedStation.station.position);
    const mergedAirports = selectedStation.station.position === "CTR" ? airports : undefined;
    store.openWindow("strips", icao, bay, mergedAirports);
  }

  function stationRow(station: Position) {
    const airport =
      store.airports.find((entry) => entry.icao === station.airport) ??
      store.airports.find((entry) => entry.ctrControllers.includes(station.airport));
    return {
      station,
      key: `${station.airport}:${station.position}`,
      frequency: airport?.stations[station.position] ?? "—",
    };
  }

  function selectStation(key: string) {
    const row = stationOptions.find((option) => option.key === key);
    if (!row) return false;
    stationSel = key;
    store.clearWindows();
    const airports = airportsForStation(row.station.position);
    const mergedAirports = row.station.position === "CTR" ? airports : undefined;
    const gap = 12;
    const left = 12;
    const top = 64;
    for (const [bay] of baysFor(row.station.position)) {
      store.openWindow("strips", icao, bay, mergedAirports);
    }
    const stripWindows = store.windows.filter((item) => item.kind === "strips");
    for (const [index, win] of stripWindows.entries()) {
      const columns = Math.max(1, Math.floor((window.innerWidth - left * 2 + gap) / (win.w + gap)));
      win.x = left + (index % columns) * (win.w + gap);
      win.y = top + Math.floor(index / columns) * (win.h + gap);
    }
    store.persist();
    return true;
  }

  function startAtStation() {
    if (selectStation(stationSel)) {
      setupOpen = false;
      openTimer();
    }
  }

  function startAsObserver() {
    stationSel = "";
    store.clearWindows();
    setupOpen = false;
    openTimer();
  }

  function disconnectToSetup() {
    stationSel = "";
    store.selected = null;
    store.clearWindows();
    settingsOpen = false;
    setupOpen = true;
  }

  function openTimer() {
    const alreadyOpen = store.windows.some((win) => win.kind === "timer");
    store.openWindow("timer");
    if (alreadyOpen) return;
    const timer = store.windows.find((win) => win.kind === "timer");
    if (!timer) return;
    const stations = onlineStationsElement.getBoundingClientRect();
    timer.x = Math.max(8, stations.right - timer.w);
    timer.y = Math.max(8, Math.min(window.innerHeight - timer.h - 8, stations.bottom + 8));
    store.persist();
  }

  onMount(() => {
    let scope: Scope | undefined;
    let dead = false;
    void checkForUpdate();
    const updateTimer = window.setInterval(() => void checkForUpdate(), 60_000);

    (async () => {
      scope = await Scope.create(host);
      if (dead) return scope.destroy();
      activeScope = scope;
      scope.setTextSize(scopeTextSize);
      scope.setIslandOutlineWidth(islandOutlineWidth);
      scope.setVectorDuration(vectorDurationSeconds);
      scope.setHistoryDuration(historyDurationSeconds);

      scope.setSeparationCircles(separationCircles);
      scope.setTrafficAlerts(trafficAlerts);
      try {
        const res = await fetch("/api/map");
        const map = (await res.json()) as MapData;
        store.airports = map.airports;
        store.fixes = map.fixes;
        scope.setMap(map.airports, map.fixes, map.bounds);
      } catch (e) {
        console.error("Failed to load map data", e);
      }
      startNet(scope);
    })();

    return () => {
      dead = true;
      window.clearInterval(updateTimer);
      stopNet();
      if (activeScope === scope) activeScope = undefined;
      scope?.destroy();
    };
  });
</script>

<div class="stage" bind:this={host}></div>

<div class="overlay">
  <span class="version">v{APP_VERSION}</span>
  <div class="toolbar">
    <b class="brand">24Control</b>
    {#if selectedStation}
      {#each baysFor(selectedStation.station.position) as [bay, label]}
        <button disabled={!icao} onclick={() => openStationBay(bay)}>{label}</button>
      {/each}
    {/if}
    <button onclick={() => store.openWindow("info")}>Info</button>
    <button onclick={openTimer}>Timer</button>
    <button onclick={disconnectToSetup}>Disconnect</button>
    <button aria-expanded={settingsOpen} aria-controls="scope-settings" onclick={() => (settingsOpen = !settingsOpen)}>Settings</button>
    <span class="count">{store.acft.length} ac</span>
    {#if controlledWinds.length}
      <span class="winds" title={controlledWinds.map((w) => `${w.code} ${w.wind ?? "—"}`).join("  ")}>
        {#each controlledWinds as w (w.code)}
          <span class="wind"><b>{w.code}</b> {w.wind ?? "—"}</span>
        {/each}
      </span>
    {/if}
  </div>

  {#if setupOpen}
    <div class="setup-backdrop">
      <div class="setup-card" role="dialog" aria-modal="true" aria-labelledby="setup-title" tabindex="-1">
        <h2 id="setup-title">Start 24Control</h2>
        <p>Choose an airport and station, or continue as an observer.</p>
        <label for="setup-airport">Airport</label>
        <select
          id="setup-airport"
          value={icao}
          onchange={(event) => {
            airportSel = event.currentTarget.value;
            stationSel = "";
          }}
        >
          {#each store.airports as a}
            <option value={a.icao}>{a.icao} — {a.name}</option>
          {:else}
            <option value="" disabled>Loading airports…</option>
          {/each}
        </select>
        <label for="setup-station">Station</label>
        <select id="setup-station" bind:value={stationSel}>
          <option value="">Select a station</option>
          {#each stationOptions as row (row.key)}
            <option value={row.key}>{row.station.position} · {row.frequency}</option>
          {:else}
            <option value="" disabled>{store.connected ? "No stations at this airport" : "Loading stations…"}</option>
          {/each}
        </select>
        <div class="setup-actions">
          <button onclick={startAsObserver}>Observer</button>
          <button class="start-button" disabled={!stationOptions.some((row) => row.key === stationSel)} onclick={startAtStation}>Start</button>
        </div>
      </div>
    </div>
  {/if}

  {#if settingsOpen}
    <div class="settings" id="scope-settings" role="dialog" aria-label="Scope settings">
      <label for="scope-text-size">
        <span>Scope text size</span>
        <output>{scopeTextSize}px</output>
      </label>
      <input
        id="scope-text-size"
        type="range"
        min="8"
        max="24"
        step="1"
        value={scopeTextSize}
        oninput={(event) => {
          scopeTextSize = Number(event.currentTarget.value);
          activeScope?.setTextSize(scopeTextSize);
          saveSettings();
        }}
      />
      <label for="island-outline-width">
        <span>Island outline thickness</span>
        <output>{islandOutlineWidth.toFixed(1)}px</output>
      </label>
      <input
        id="island-outline-width"
        type="range"
        min="0.5"
        max="2"
        step="0.1"
        value={islandOutlineWidth}
        oninput={(event) => {
          islandOutlineWidth = Number(event.currentTarget.value);
          activeScope?.setIslandOutlineWidth(islandOutlineWidth);
          saveSettings();
        }}
      />
      <label for="scope-vector-duration">
        <span>Vector duration</span>
        <output>{vectorDurationSeconds}s</output>
      </label>
      <input
        id="scope-vector-duration"
        type="range"
        min="10"
        max="60"
        step="1"
        value={vectorDurationSeconds}
        oninput={(event) => {
          vectorDurationSeconds = Number(event.currentTarget.value);
          activeScope?.setVectorDuration(vectorDurationSeconds);
          saveSettings();
        }}
      />
      <label for="scope-history-duration">
        <span>History duration</span>
        <output>{historyDurationSeconds}s</output>
      </label>
      <input
        id="scope-history-duration"
        type="range"
        min="10"
        max="60"
        step="1"
        value={historyDurationSeconds}
        oninput={(event) => {
          historyDurationSeconds = Number(event.currentTarget.value);
          activeScope?.setHistoryDuration(historyDurationSeconds);
          saveSettings();
        }}
      />
      <label for="strip-size">
        <span>Strip size</span>
        <output>{Math.round(stripSize * 100)}%</output>
      </label>
      <input
        id="strip-size"
        type="range"
        min="0.7"
        max="1.6"
        step="0.05"
        value={stripSize}
        oninput={(event) => {
          stripSize = Number(event.currentTarget.value);
          store.stripScale = stripSize;
          saveSettings();
        }}
      />
      <label class="toggle" for="traffic-alerts" title="Yellow when two airborne aircraft are within 1 NM, red within 0.5 NM. Only counts aircraft less than 1000 ft apart vertically.">
        <input
          id="traffic-alerts"
          type="checkbox"
          checked={trafficAlerts}
          onchange={(event) => {
            trafficAlerts = event.currentTarget.checked;
            activeScope?.setTrafficAlerts(trafficAlerts);
            saveSettings();
          }}
        />
        <span>Traffic alerts</span>
      </label>
      <label class="toggle" for="separation-circles" title="Draw a 0.5 NM radius circle around each airborne aircraft, so touching circles mean 1 NM apart">
        <input
          id="separation-circles"
          type="checkbox"
          checked={separationCircles}
          onchange={(event) => {
            separationCircles = event.currentTarget.checked;
            activeScope?.setSeparationCircles(separationCircles);
            saveSettings();
          }}
        />
        <span>Separation circles</span>
      </label>
      <label class="toggle" for="auto-fill-runway" title="Use the ATIS runway for strips that do not have a manually assigned runway">
        <input
          id="auto-fill-runway"
          type="checkbox"
          checked={autoFillRunway}
          onchange={(event) => {
            autoFillRunway = event.currentTarget.checked;
            saveSettings();
          }}
        />
        <span>Auto-fill runways from ATIS</span>
      </label>

    </div>
  {/if}

  {#if trafficAlerts && store.trafficAlerts.length}
    <section class="traffic-alerts" aria-label="Traffic alerts" aria-live="polite">
      {#each store.trafficAlerts.slice(0, 6) as alert (`${alert.aKey}|${alert.bKey}`)}
        <button
          class="traffic-alert"
          class:lost={alert.level === "alert"}
          title="Click to centre on {alert.aName}"
          onclick={() => {
            store.selected = alert.aKey;
            bus.focus(alert.aKey);
          }}
        >
          <b>{alert.level === "alert" ? "ALERT" : "WARNING"}</b>
          <span>{alert.aName} / {alert.bName}</span>
          <span class="detail">{alert.distanceNm.toFixed(2)} NM · {Math.round(alert.verticalFt)} ft</span>
        </button>
      {/each}
      {#if store.trafficAlerts.length > 6}
        <span class="more">+{store.trafficAlerts.length - 6} more</span>
      {/if}
    </section>
  {/if}

  {#if updateAvailable}
    <div class="banner update update-corner" role="status" aria-live="polite">
      <span>A new version is available.</span>
      <button onclick={() => window.location.reload()}>Reload</button>
    </div>
  {/if}

  <div class="right-panel">
    {#if !store.connected}
      <div class="banner bad">Connection to 24control server lost, reconnecting…</div>
    {:else if store.upstream === "down"}
      <div class="banner bad">24data upstream is down, using fallback polling. Data may be delayed.</div>
    {:else if store.stale}
      <div class="banner warn">Aircraft data is stale.</div>
    {/if}
    <section class="stations" aria-label="Online stations" bind:this={onlineStationsElement}>
      <b>Online stations ({onlineStations.length})</b>
      <div class="stations-scroll">
        <table>
          <thead>
            <tr><th>Airport</th><th>Code</th><th>Freq</th><th>Username</th></tr>
          </thead>
          <tbody>
            {#each onlineStations as row (row.key)}
              <tr class:chosen={stationSel === row.key}>
                <td>{row.station.airport}</td>
                <td>{row.station.position}</td>
                <td>{row.frequency}</td>
                <td>{row.station.holder}</td>
              </tr>
            {:else}
              <tr><td class="empty" colspan="4">No online stations</td></tr>
            {/each}
          </tbody>
        </table>
      </div>
    </section>
  </div>

  {#each store.windows as w (w.id)}
    <Window win={w}>
      {#if w.kind === "strips"}
        <StripBay win={w} autoFillRunway={autoFillRunway} />
      {:else if w.kind === "info"}
        <InfoPanel />
      {:else}
        <TimerPanel />
      {/if}
    </Window>
  {/each}
</div>

<style>
  .stage {
    position: fixed;
    inset: 0;
  }
  .overlay {
    position: fixed;
    inset: 0;
    pointer-events: none;
  }
  .version {
    position: absolute;
    left: 8px;
    bottom: 8px;
    color: var(--text-secondary);
    font-size: 10px;
    font-variant-numeric: tabular-nums;
    line-height: 1;
    z-index: 100000;
  }
  .toolbar {
    position: absolute;
    top: 8px;
    left: 8px;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 8px;
    background: var(--interface-primary);
    border: 1px solid var(--ui-border);
    border-radius: 4px;
    pointer-events: auto;
    z-index: 100000;
  }
  .brand {
    margin-right: 4px;
    color: var(--text-primary);
  }
  .winds {
    display: flex;
    gap: 10px;
    min-width: 0;
    /* stay clear of the online-stations panel on the right */
    max-width: calc(100vw - 760px);
    overflow: hidden;
    padding-left: 8px;
    border-left: 1px solid var(--ui-border);
    color: var(--text-secondary);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .wind b {
    color: var(--text-primary);
    font-weight: 600;
  }
  .settings {
    position: absolute;
    top: 52px;
    left: 8px;
    display: grid;
    gap: 8px;
    width: 220px;
    padding: 10px 12px;
    background: var(--interface-primary);
    border: 1px solid var(--ui-border);
    border-radius: 4px;
    pointer-events: auto;
    z-index: 100000;
  }
  .traffic-alerts {
    position: absolute;
    right: 8px;
    bottom: 8px;
    display: grid;
    gap: 4px;
    width: min(360px, calc(100vw - 16px));
    pointer-events: none;
    z-index: 99999;
  }
  .traffic-alert {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 0 8px;
    padding: 4px 8px;
    border: 1px solid var(--warn-color, #ffa31a);
    border-radius: 4px;
    background: #3d2a0a;
    color: var(--text-primary);
    font-size: 12px;
    text-align: left;
    pointer-events: auto;
    cursor: pointer;
  }
  .traffic-alert.lost {
    border-color: #ff3b3b;
    background: #4a1414;
    animation: alert-flash 1s steps(2, jump-none) infinite;
  }
  .traffic-alert .detail {
    grid-column: 2;
    color: var(--text-secondary);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  .traffic-alerts .more {
    color: var(--text-secondary);
    font-size: 11px;
    text-align: center;
  }
  @keyframes alert-flash {
    50% {
      background: #6b1d1d;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .traffic-alert.lost {
      animation: none;
    }
  }
  .setup-backdrop {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    padding: 16px;
    background: #000a;
    pointer-events: auto;
    z-index: 100001;
  }
  .setup-card {
    display: grid;
    gap: 8px;
    width: min(360px, calc(100vw - 64px));
    padding: 20px;
    background: var(--interface-primary);
    border: 1px solid var(--ui-border);
    border-radius: 6px;
    box-shadow: 0 8px 32px #000b;
  }
  .setup-card h2 {
    margin: 0;
    font-size: 18px;
  }
  .setup-card p {
    margin: 0 0 8px;
    color: var(--text-secondary);
  }
  .setup-card select {
    width: 100%;
    box-sizing: border-box;
    padding: 6px 8px;
  }
  .setup-actions {
    display: flex;
    gap: 8px;
    margin-top: 8px;
  }
  .setup-actions button {
    flex: 1;
    padding: 6px 8px;
  }
  .setup-actions .start-button {
    background: #34321d;
    border-color: var(--departure-tag);
  }
  .settings label {
    display: flex;
    justify-content: space-between;
    color: var(--text-primary);
  }
  .settings output {
    color: var(--text-secondary);
  }
  .settings input[type="range"] {
    width: 100%;
    margin: 0;
    padding: 0;
    accent-color: var(--departure-tag);
  }
  .count {
    color: var(--text-secondary);
    font-size: 12px;
  }
  .banner {
    padding: 6px 10px;
    border-radius: 4px;
    font-size: 12px;
  }
  .banner.bad {
    background: #5c1f1f;
  }
  .banner.warn {
    background: #5c4a1f;
  }
  .banner.update {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    background: #23452d;
    pointer-events: auto;
  }
  /* Sits just above the version label in the bottom-left corner. */
  .banner.update-corner {
    position: absolute;
    left: 8px;
    bottom: 24px;
    z-index: 100000;
  }
  .right-panel {
    position: absolute;
    top: 8px;
    right: 8px;
    display: grid;
    gap: 6px;
    width: min(390px, calc(100vw - 16px));
    pointer-events: none;
    z-index: 100000;
  }
  .stations {
    min-width: 0;
    padding: 6px 8px;
    background: var(--interface-primary);
    border: 1px solid var(--ui-border);
    border-radius: 4px;
    font-size: 11px;
    pointer-events: auto;
  }
  .stations > b {
    display: block;
    margin-bottom: 4px;
  }
  .stations-scroll {
    max-height: 40vh;
    overflow: auto;
  }
  .stations table {
    width: 100%;
    border-collapse: collapse;
    text-align: left;
  }
  .stations th,
  .stations td {
    padding: 2px 4px;
    border-bottom: 1px solid var(--ui-border);
    white-space: nowrap;
  }
  .stations th {
    position: sticky;
    top: 0;
    background: var(--interface-primary);
    color: var(--text-secondary);
  }
  .stations tr.chosen {
    background: #4a4524;
  }
  .stations .empty {
    color: var(--text-secondary);
    text-align: center;
  }
</style>
