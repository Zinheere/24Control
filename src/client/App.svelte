<script lang="ts">
  import { onMount } from "svelte";
  import { store } from "./store.svelte.ts";
  import { startNet, stopNet, switchServer } from "./net.ts";
  import { Scope } from "./scope/Scope.ts";
  import type { MapData } from "../shared/protocol.ts";
  import type { Bay } from "../shared/schemas.ts";
  import Window from "./windows/Window.svelte";
  import StripBay from "./windows/StripBay.svelte";
  import InfoPanel from "./windows/InfoPanel.svelte";

  let host: HTMLDivElement;
  let airportSel = $state("");
  let settingsOpen = $state(false);
  let scopeTextSize = $state(13);
  let vectorDurationSeconds = $state(30);
  let historyDurationSeconds = $state(30);
  let activeScope: Scope | undefined;

  const bays: [Bay, string][] = [
    ["dep", "DEP"],
    ["arr", "ARR"],
    ["enr", "ENR"],
  ];

  const icao = $derived(airportSel || store.airports[0]?.icao || "");

  onMount(() => {
    let scope: Scope | undefined;
    let dead = false;

    (async () => {
      scope = await Scope.create(host);
      if (dead) return scope.destroy();
      activeScope = scope;
      scope.setTextSize(scopeTextSize);
      scope.setVectorDuration(vectorDurationSeconds);
      scope.setHistoryDuration(historyDurationSeconds);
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
      stopNet();
      if (activeScope === scope) activeScope = undefined;
      scope?.destroy();
    };
  });
</script>

<div class="stage" bind:this={host}></div>

<div class="overlay">
  <div class="toolbar">
    <b class="brand">24Control</b>
    <div class="seg">
      <button class:on={store.server === "main"} onclick={() => switchServer("main")}>Main</button>
      <button class:on={store.server === "event"} onclick={() => switchServer("event")}>Event</button>
    </div>
    <select bind:value={airportSel}>
      {#each store.airports as a}
        <option value={a.icao}>{a.icao}</option>
      {/each}
    </select>
    {#each bays as [bay, label]}
      <button disabled={!icao} onclick={() => store.openWindow("strips", icao, bay)}>{label}</button>
    {/each}
    <button onclick={() => store.openWindow("info")}>Info</button>
    <button aria-expanded={settingsOpen} aria-controls="scope-settings" onclick={() => (settingsOpen = !settingsOpen)}>Settings</button>
    <span class="count">{store.acft.length} ac</span>
  </div>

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
        }}
      />
    </div>
  {/if}

  {#if !store.connected}
    <div class="banner bad">Connection to 24control server lost, reconnecting…</div>
  {:else if store.upstream === "down"}
    <div class="banner bad">24data upstream is down, using fallback polling. Data may be delayed.</div>
  {:else if store.stale}
    <div class="banner warn">Aircraft data is stale.</div>
  {/if}

  {#each store.windows as w (w.id)}
    <Window win={w}>
      {#if w.kind === "strips"}
        <StripBay win={w} />
      {:else}
        <InfoPanel />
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
  .seg {
    display: flex;
  }
  .seg button.on {
    background: var(--ui-border);
  }
  .count {
    color: var(--text-secondary);
    font-size: 12px;
  }
  .banner {
    position: absolute;
    top: 8px;
    right: 8px;
    padding: 6px 10px;
    border-radius: 4px;
    font-size: 12px;
    z-index: 100000;
  }
  .banner.bad {
    background: #5c1f1f;
  }
  .banner.warn {
    background: #5c4a1f;
  }
</style>
