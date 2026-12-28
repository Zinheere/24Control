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
  import RunwayPanel from "./windows/RunwayPanel.svelte";

  const LS_SETTINGS = "24control.settings";
  const SETTING_DEFAULTS = {
    scopeTextSize: 13,
    islandOutlineWidth: 1,
    vectorDurationSeconds: 30,
    historyDurationSeconds: 30,
    uiScale: 1,
  };
  const SETTING_RANGES: Record<keyof typeof SETTING_DEFAULTS, [number, number]> = {
    scopeTextSize: [8, 24],
    islandOutlineWidth: [0.1, 1],
    vectorDurationSeconds: [10, 60],
    historyDurationSeconds: [10, 60],
    uiScale: [0.7, 1.6],
  };
  const TOGGLE_DEFAULTS = { trafficAlerts: true, separationCircles: false, autoFillRunway: true };
  const THEME_DEFAULTS = {
    "--radar-background": "#192229",
    "--radar-primary": "#a6a6a6",
    "--radar-secondary": "#ffdd00",
    "--departure-tag": "#ffec1f",
    "--arrival-tag": "#49d0fd",
    "--island-fill": "#1c1c1c",
    "--interface-primary": "#000000",
    "--interface-secondary": "#171717",
    "--text-primary": "#eeeeee",
    "--text-secondary": "#c2c2c2",
    "--ui-border": "#414141",
    "--scope-alert": "#ff3b3b",
    "--scope-warning": "#ffd400",
    "--scope-emergency": "#ff4d4d",
    "--warning-color": "#ffa31a",
    "--surface-hover": "#242424",
    "--strip-hover-surface": "#202020",
    "--strip-selected-surface": "#242424",
    "--strip-emergency-surface": "#3a1c1c",
    "--alert-surface": "#3d2a0a",
    "--critical-surface": "#4a1414",
    "--alert-flash-surface": "#6b1d1d",
    "--status-error-surface": "#5c1f1f",
    "--status-warning-surface": "#5c4a1f",
    "--status-success-surface": "#23452d",
    "--status-selected-surface": "#4a4524",
    "--setup-accent-surface": "#34321d",
    "--status-error-text": "#ff6b6b",
  } as const;
  type ThemeColorKey = keyof typeof THEME_DEFAULTS;
  type ThemeColors = Record<ThemeColorKey, string>;
  const THEME_GROUPS: { label: string; fields: { key: ThemeColorKey; label: string }[] }[] = [
    {
      label: "Scope",
      fields: [
        { key: "--radar-background", label: "Scope background" },
        { key: "--radar-primary", label: "Runways and airports" },
        { key: "--radar-secondary", label: "Fixes and island outline" },
        { key: "--departure-tag", label: "Selected / departure" },
        { key: "--arrival-tag", label: "Targets / arrival / trails" },
        { key: "--island-fill", label: "Island fill" },
        { key: "--scope-alert", label: "Conflict alert" },
        { key: "--scope-warning", label: "Conflict warning" },
        { key: "--scope-emergency", label: "Emergency aircraft" },
      ],
    },
    {
      label: "Interface",
      fields: [
        { key: "--interface-primary", label: "Main surface" },
        { key: "--interface-secondary", label: "Secondary surface" },
        { key: "--text-primary", label: "Primary text" },
        { key: "--text-secondary", label: "Secondary text" },
        { key: "--ui-border", label: "Borders" },
        { key: "--surface-hover", label: "Button hover" },
        { key: "--strip-hover-surface", label: "Strip hover" },
        { key: "--strip-selected-surface", label: "Selected strip" },
        { key: "--strip-emergency-surface", label: "Emergency strip" },
      ],
    },
    {
      label: "Status and alerts",
      fields: [
        { key: "--warning-color", label: "Warning accent" },
        { key: "--alert-surface", label: "Warning background" },
        { key: "--critical-surface", label: "Alert background" },
        { key: "--alert-flash-surface", label: "Alert flash" },
        { key: "--status-error-surface", label: "Error banner" },
        { key: "--status-warning-surface", label: "Warning banner" },
        { key: "--status-success-surface", label: "Update banner" },
        { key: "--status-selected-surface", label: "Selected station" },
        { key: "--setup-accent-surface", label: "Primary action" },
        { key: "--status-error-text", label: "Error text" },
      ],
    },
  ];
  type Settings = typeof SETTING_DEFAULTS & typeof TOGGLE_DEFAULTS & { themeColors: ThemeColors };

  /** Read saved settings from this device, ignoring anything missing or out of range. */
  function loadSettings(): Settings {
    const settings: Settings = { ...SETTING_DEFAULTS, ...TOGGLE_DEFAULTS, themeColors: { ...THEME_DEFAULTS } };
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
        const theme = (saved as Record<string, unknown>).themeColors;
        if (typeof theme === "object" && theme !== null) {
          for (const group of THEME_GROUPS) {
            for (const { key } of group.fields) {
              const value = (theme as Record<string, unknown>)[key];
              if (typeof value === "string" && /^#[\da-f]{6}$/i.test(value)) settings.themeColors[key] = value;
            }
          }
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
          uiScale,

          trafficAlerts,
          separationCircles,
          autoFillRunway,
          themeColors,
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
  let updateAvailable = $state(false);
  let scopeTextSize = $state(savedSettings.scopeTextSize);
  let islandOutlineWidth = $state(savedSettings.islandOutlineWidth);
  let vectorDurationSeconds = $state(savedSettings.vectorDurationSeconds);
  let historyDurationSeconds = $state(savedSettings.historyDurationSeconds);
  let uiScale = $state(savedSettings.uiScale);
  let uiScaleDraft = $state(savedSettings.uiScale);
  let trafficAlerts = $state(savedSettings.trafficAlerts);
  let separationCircles = $state(savedSettings.separationCircles);
  let autoFillRunway = $state(savedSettings.autoFillRunway);
  let themeColors = $state({ ...savedSettings.themeColors });

  store.uiScale = savedSettings.uiScale;
  let activeScope: Scope | undefined;
  function applyThemeToDocument(colors: ThemeColors) {
    for (const group of THEME_GROUPS) {
      for (const { key } of group.fields) document.documentElement.style.setProperty(key, colors[key]);
    }
  }
  applyThemeToDocument(savedSettings.themeColors);

  function setThemeColor(key: ThemeColorKey, value: string) {
    themeColors = { ...themeColors, [key]: value };
    document.documentElement.style.setProperty(key, value);
    activeScope?.setThemeColors();
    saveSettings();
  }

  function resetTheme() {
    themeColors = { ...THEME_DEFAULTS };
    applyThemeToDocument(THEME_DEFAULTS);
    activeScope?.setThemeColors();
    saveSettings();
  }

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

  /** Wind to show for an airport: prefer the nearest aircraft within 2 NM, otherwise use ATIS. */
  const WIND_AIRCRAFT_RANGE_NM = 2;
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
    const airport = store.airports.find((entry) => entry.icao === code);
    if (airport) {
      let best: { wind: string; distance: number } | undefined;
      for (const ac of store.acft) {
        if (!ac.wind) continue;
        const distance = distanceNM(ac.position, { x: airport.x, y: airport.y });
        if (distance <= WIND_AIRCRAFT_RANGE_NM && (!best || distance < best.distance)) {
          best = { wind: ac.wind, distance };
        }
      }
      if (best) return best.wind;
    }
    return atisWind(store.atis[code]?.content ?? "");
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

  /** A CTR covers its top-down airports and also the main airport chosen in Setup, which comes first. */
  function airportsForStation(position: string) {
    return position === "CTR"
      ? [...new Set([icao, ...(selectedAirport?.topDowns ?? [])].filter(Boolean))]
      : icao
        ? [icao]
        : [];
  }

  function openStationBay(bay: Bay) {
    if (!selectedStation) return;
    const airports = airportsForStation(selectedStation.station.position);
    const mergedAirports = selectedStation.station.position === "CTR" ? airports : undefined;
    store.toggleWindow("strips", icao, bay, mergedAirports);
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
      const columns = Math.max(1, Math.floor((window.innerWidth / uiScale - left * 2 + gap) / (win.w + gap)));
      win.x = left + (index % columns) * (win.w + gap);
      win.y = top + Math.floor(index / columns) * (win.h + gap);
    }
    store.persist();
    return true;
  }

  function startAtStation() {
    if (selectStation(stationSel)) {
      setupOpen = false;
      openStations();
      openTimer();
    }
  }

  function startAsObserver() {
    stationSel = "";
    store.clearWindows();
    setupOpen = false;
    openStations();
    openTimer();
  }

  function disconnectToSetup() {
    stationSel = "";
    store.selected = null;
    store.clearWindows();
    openStations();
    setupOpen = true;
  }

  function openSettings() {
    store.toggleWindow("settings");
  }

  /** Runway config for the chosen airport, plus its top-down airports when on a CTR station. */
  function openRunways() {
    if (!icao) return;
    const airports = selectedStation ? airportsForStation(selectedStation.station.position) : [];
    store.toggleWindow("runways", icao, undefined, [...new Set([icao, ...airports])]);
  }

  function openStations() {
    const alreadyOpen = store.windows.some((win) => win.kind === "stations");
    store.openWindow("stations");
    if (alreadyOpen) return;
    positionStations();
  }

  function toggleStations() {
    const alreadyOpen = store.windows.some((win) => win.kind === "stations");
    if (store.toggleWindow("stations") && !alreadyOpen) positionStations();
  }

  function positionStations() {
    const stations = store.windows.find((win) => win.kind === "stations");
    if (!stations) return;
    stations.w = Math.min(280, Math.max(220, window.innerWidth / uiScale - 16));
    stations.h = Math.min(Math.round((window.innerHeight / uiScale) * 0.4) + 32, Math.max(160, window.innerHeight / uiScale - 16));
    stations.x = Math.max(8, window.innerWidth / uiScale - stations.w - 8);
    stations.y = 8;
    store.persist();
  }

  function openTimer() {
    const alreadyOpen = store.windows.some((win) => win.kind === "timer");
    store.openWindow("timer");
    if (alreadyOpen) return;
    positionTimer();
  }

  function toggleTimer() {
    const alreadyOpen = store.windows.some((win) => win.kind === "timer");
    if (store.toggleWindow("timer") && !alreadyOpen) positionTimer();
  }

  function positionTimer() {
    const timer = store.windows.find((win) => win.kind === "timer");
    if (!timer) return;
    // Right-hand edge of the screen, vertically centred.
    timer.x = Math.max(8, window.innerWidth / uiScale - timer.w - 8);
    timer.y = Math.max(8, Math.round((window.innerHeight / uiScale - timer.h) / 2));
    store.persist();
  }

  onMount(() => {
    let scope: Scope | undefined;
    let dead = false;
    openStations();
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
        scope.setMap(map.airports, map.fixes, map.bounds, map.msas);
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

<div class="overlay" style:zoom={uiScale} style:--ui-scale={uiScale}>
  <span class="version">v{APP_VERSION}</span>
  <div class="toolbar">
    <b class="brand">24Control</b>
    {#if selectedStation}
      {#each baysFor(selectedStation.station.position) as [bay, label]}
        <button disabled={!icao} onclick={() => openStationBay(bay)}>{label}</button>
      {/each}
    {/if}
    <button disabled={!icao} onclick={openRunways}>Runways</button>
    <button onclick={() => store.toggleWindow("info")}>Info</button>
    <button onclick={toggleStations}>Stations</button>
    <button onclick={toggleTimer}>Timer</button>
    <button onclick={disconnectToSetup}>Disconnect</button>
    <button onclick={openSettings}>Settings</button>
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
  </div>

  {#each store.windows as w (w.id)}
    <Window win={w} title={w.kind === "stations" ? `Online stations (${onlineStations.length})` : undefined}>
      {#if w.kind === "strips"}
        <StripBay win={w} autoFillRunway={autoFillRunway} />
      {:else if w.kind === "info"}
        <InfoPanel />
      {:else if w.kind === "stations"}
        <div class="stations">
          <table>
            <thead>
              <tr><th>Position</th><th>Freq</th><th>Username</th></tr>
            </thead>
            <tbody>
              {#each onlineStations as row (row.key)}
                <tr class:chosen={stationSel === row.key}>
                  <td>{row.station.airport}_{row.station.position}</td>
                  <td>{row.frequency}</td>
                  <td>{row.station.holder}</td>
                </tr>
              {:else}
                <tr><td class="empty" colspan="3">No online stations</td></tr>
              {/each}
            </tbody>
          </table>
        </div>
      {:else if w.kind === "runways"}
        <RunwayPanel win={w} />
      {:else if w.kind === "settings"}
        <div class="settings">
          <section class="settings-options" aria-label="Display settings">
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
              min="0.1"
              max="1"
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
            <label for="ui-scale">
              <span>UI scale</span>
              <output>{Math.round(uiScaleDraft * 100)}%</output>
            </label>
            <input
              id="ui-scale"
              type="range"
              min="0.7"
              max="1.6"
              step="0.05"
              value={uiScaleDraft}
              oninput={(event) => (uiScaleDraft = Number(event.currentTarget.value))}
              onchange={(event) => {
                uiScale = uiScaleDraft = Number(event.currentTarget.value);
                store.uiScale = uiScale;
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
          </section>
          <section class="theme-settings" aria-label="Theme customization">
            <header>
              <b>Theme colors</b>
              <button onclick={resetTheme}>Reset defaults</button>
            </header>
            {#each THEME_GROUPS as group (group.label)}
              <fieldset>
                <legend>{group.label}</legend>
                <div class="theme-grid">
                  {#each group.fields as field (field.key)}
                    <label class="theme-color" for={`theme-${field.key}`}>
                      <span>{field.label}</span>
                      <input
                        id={`theme-${field.key}`}
                        type="color"
                        value={themeColors[field.key]}
                        oninput={(event) => setThemeColor(field.key, event.currentTarget.value)}
                      />
                    </label>
                  {/each}
                </div>
              </fieldset>
            {/each}
          </section>
        </div>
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
    max-width: calc(100vw / var(--ui-scale, 1) - 760px);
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
    display: grid;
    gap: 12px;
    min-width: 0;
    padding: 10px;
    box-sizing: border-box;
  }
  .settings-options {
    display: grid;
    gap: 6px;
  }
  .settings-options > label {
    display: flex;
    justify-content: space-between;
    color: var(--text-primary);
  }
  .settings-options output {
    color: var(--text-secondary);
  }
  .settings-options input[type="range"] {
    width: 100%;
    margin: 0;
    padding: 0;
    accent-color: var(--departure-tag);
  }
  .settings-options label.toggle {
    justify-content: flex-start;
    gap: 8px;
    margin-top: 3px;
  }
  .settings-options input[type="checkbox"] {
    margin: 0;
  }
  .theme-settings {
    display: grid;
    gap: 8px;
  }
  .theme-settings > header {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .theme-settings > header button {
    padding: 2px 6px;
    font-size: 10px;
  }
  .theme-settings fieldset {
    min-width: 0;
    margin: 0;
    padding: 6px;
    border: 1px solid var(--ui-border);
    border-radius: 3px;
  }
  .theme-settings legend {
    padding: 0 4px;
    color: var(--text-secondary);
    font-size: 10px;
  }
  .theme-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(155px, 1fr));
    gap: 4px 8px;
  }
  .theme-color {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    color: var(--text-primary);
    font-size: 10px;
  }
  .theme-color input[type="color"] {
    flex: none;
    width: 34px;
    height: 22px;
    padding: 1px;
  }
  .theme-settings input[type="color"] {
    cursor: pointer;
  }
  .traffic-alerts {
    position: absolute;
    right: 8px;
    bottom: 8px;
    display: grid;
    gap: 4px;
    width: min(360px, calc(100vw / var(--ui-scale, 1) - 16px));
    pointer-events: none;
    z-index: 99999;
  }
  .traffic-alert {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 0 8px;
    padding: 4px 8px;
    border: 1px solid var(--warning-color);
    border-radius: 4px;
    background: var(--alert-surface);
    color: var(--text-primary);
    font-size: 12px;
    text-align: left;
    pointer-events: auto;
    cursor: pointer;
  }
  .traffic-alert.lost {
    border-color: var(--scope-alert);
    background: var(--critical-surface);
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
      background: var(--alert-flash-surface);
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
    width: min(360px, calc(100vw / var(--ui-scale, 1) - 64px));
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
    background: var(--setup-accent-surface);
    border-color: var(--departure-tag);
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
    background: var(--status-error-surface);
  }
  .banner.warn {
    background: var(--status-warning-surface);
  }
  .banner.update {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    background: var(--status-success-surface);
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
    width: min(390px, calc(100vw / var(--ui-scale, 1) - 16px));
    pointer-events: none;
    z-index: 100000;
  }
  .stations {
    min-width: 0;
    padding: 0 8px 6px;
    font-size: 11px;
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
    background: var(--status-selected-surface);
  }
  .stations .empty {
    color: var(--text-secondary);
    text-align: center;
  }
</style>
