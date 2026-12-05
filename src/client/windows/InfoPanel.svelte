<script lang="ts">
  import { store } from "../store.svelte.ts";
  import { distanceNM, gameKtToKt } from "../../shared/units.ts";

  const ac = $derived(store.selectedAircraft);
  const plan = $derived(store.selected ? store.plans[store.selected]?.plan : undefined);
  const atisList = $derived(Object.values(store.atis).sort((a, b) => a.airport.localeCompare(b.airport)));
  let atisIcao = $state("");
  const atis = $derived(store.atis[atisIcao] ?? atisList[0]);

  const held = $derived(store.controllers.filter((c) => c.holder));

  function since(ms: number | null) {
    if (!ms) return "";
    const m = Math.floor((Date.now() - ms) / 60000);
    return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60}m`;
  }
</script>

<div class="info">
  <section>
    <h4>Status</h4>
    <div>Server link: <b class:bad={!store.connected}>{store.connected ? "connected" : "offline"}</b></div>
    <div>24data: <b class:bad={store.upstream === "down"}>{store.upstream}</b>{store.stale ? " (stale)" : ""}</div>
    <div>Aircraft: {store.acft.length} · Plans: {Object.keys(store.plans).length}</div>
  </section>

  {#if ac}
    <section>
      <h4>{store.selected}</h4>
      <div>{ac.aircraftType} · {ac.playerName}</div>
      <div>
        {ac.isOnGround ? "On ground" : `${Math.round(ac.altitude)} ft`} · HDG {Math.round(ac.heading)} ·
        GS {Math.round(gameKtToKt(ac.groundSpeed))} kt · wind {ac.wind || "—"}
      </div>
      {#if plan}
        <div>{plan.departing}→{plan.arriving} · {plan.flightrules} · FL{plan.flightlevel}</div>
        <div class="dim">{plan.route}</div>
        {#each store.airports.filter((a) => a.icao === plan.arriving) as dest}
          <div>To {dest.icao}: {distanceNM(ac.position, { x: dest.x, y: dest.y }).toFixed(1)} NM</div>
        {/each}
      {:else}
        <div class="dim">No flight plan</div>
      {/if}
    </section>
  {/if}

  <section>
    <h4>Controllers ({held.length})</h4>
    {#each held as c}
      <div>{c.airport} {c.position} — {c.holder} <span class="dim">{since(c.heldSince)}</span>{c.queue.length ? ` +${c.queue.length}` : ""}</div>
    {:else}
      <div class="dim">None online</div>
    {/each}
  </section>

  <section>
    <h4>ATIS</h4>
    {#if atisList.length}
      <select bind:value={atisIcao}>
        {#each atisList as a}
          <option value={a.airport}>{a.airport} — {a.letter}</option>
        {/each}
      </select>
      {#if atis}
        <pre>{atis.content}</pre>
      {/if}
    {:else}
      <div class="dim">No ATIS data</div>
    {/if}
  </section>
</div>

<style>
  .info {
    padding: 6px 8px;
    font-size: 12px;
  }
  h4 {
    margin: 8px 0 3px;
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--text-secondary);
  }
  .bad {
    color: #ff6b6b;
  }
  pre {
    white-space: pre-wrap;
    margin: 4px 0 0;
    font-size: 11px;
  }
</style>
