<script lang="ts">
  import { bus, store, stripKey, type WinState } from "../store.svelte.ts";
  import { send } from "../net.ts";
  import { distanceNM, gameKtToKt } from "../../shared/units.ts";
  import type { Bay } from "../../shared/schemas.ts";

  let { win }: { win: WinState } = $props();

  /** Enroute strips: aircraft within this range of the airport whose plan touches neither end. */
  const ENROUTE_RANGE_NM = 60;

  const airport = $derived(store.airports.find((a) => a.icao === win.airport));
  const acftBy = $derived(new Map(store.acft.map((a) => [a.callsign, a])));

  const rows = $derived.by(() => {
    const icao = win.airport!;
    const out = [];
    for (const rec of Object.values(store.plans)) {
      const p = rec.plan;
      const ac = acftBy.get(p.realcallsign);
      let bay: Bay | null = null;
      if (p.departing === icao) bay = "dep";
      else if (p.arriving === icao) bay = "arr";
      else if (ac && airport && distanceNM(ac.position, { x: airport.x, y: airport.y }) <= ENROUTE_RANGE_NM) bay = "enr";
      if (bay !== win.bay) continue;
      const st = store.strips[stripKey(p.realcallsign, icao)];
      out.push({ rec, p, ac, st, order: st?.position ?? Number.MAX_SAFE_INTEGER });
    }
    out.sort((a, b) => a.order - b.order || a.rec.receivedAt - b.rec.receivedAt);
    return out;
  });

  let dragging = $state<string | null>(null);
  let over = $state<string | null>(null);

  function drop(target: string) {
    const from = dragging;
    dragging = over = null;
    if (!from || from === target) return;
    const order = rows.map((r) => r.p.realcallsign).filter((c) => c !== from);
    order.splice(order.indexOf(target), 0, from);
    send({ t: "STRIP_ORDER", airport: win.airport!, bay: win.bay!, order });
  }

  function saveNote(callsign: string, index: number, note: string) {
    const st = store.strips[stripKey(callsign, win.airport!)];
    send({
      t: "STRIP",
      strip: { realcallsign: callsign, airport: win.airport!, bay: win.bay!, position: st?.position ?? index, note },
    });
  }

  function select(callsign: string) {
    store.selected = callsign;
  }
</script>

<div class="bay">
  <table>
    <thead>
      <tr><th>Callsign</th><th>Aircraft</th><th>Route</th><th>FL</th><th>Live</th><th>Note</th></tr>
    </thead>
    <tbody>
      {#each rows as r, i (r.p.realcallsign)}
        {@const cs = r.p.realcallsign}
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
        <tr
          class:selected={store.selected === cs}
          class:emergency={r.ac?.isEmergencyOccuring}
          class:over={over === cs}
          draggable="true"
          aria-selected={store.selected === cs}
          ondragstart={() => (dragging = cs)}
          ondragover={(e) => {
            e.preventDefault();
            over = cs;
          }}
          ondragleave={() => (over = null)}
          ondrop={() => drop(cs)}
          ondragend={() => (dragging = over = null)}
          onclick={() => select(cs)}
          onkeydown={(e) => e.key === "Enter" && select(cs)}
          ondblclick={() => bus.focus(cs)}
          tabindex="0"
        >
          <td class="callsign"><b>{cs}</b></td>
          <td class="aircraft" title={`${r.p.aircraft} ${r.p.flightrules}`}>{r.p.aircraft} <span class="dim">{r.p.flightrules}</span></td>
          <td class="route" title={`${r.p.departing}→${r.p.arriving} · ${r.p.route}`}>
            <div>{r.p.departing}→{r.p.arriving}</div>
            <div class="dim route-text">{r.p.route}</div>
          </td>
          <td>FL{r.p.flightlevel}</td>
          <td class="live">
            {#if r.ac}
              {r.ac.isOnGround ? "GND" : `${Math.round(r.ac.altitude)} ft`}<br />
              {Math.round(gameKtToKt(r.ac.groundSpeed))} kt
            {:else}
              no contact
            {/if}
          </td>
          <td>
            <input
              placeholder="note"
              maxlength="200"
              value={r.st?.note ?? ""}
              onclick={(e) => e.stopPropagation()}
              onchange={(e) => saveNote(cs, i, e.currentTarget.value)}
            />
          </td>
        </tr>
      {:else}
        <tr><td class="empty dim" colspan="6">No strips</td></tr>
      {/each}
    </tbody>
  </table>
</div>

<style>
  .bay {
    min-width: 0;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    table-layout: fixed;
    font-size: 11px;
  }
  th,
  td {
    padding: 4px 3px;
    border-bottom: 1px solid var(--ui-border);
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  th {
    position: sticky;
    top: 0;
    z-index: 1;
    background: var(--interface-primary);
    color: var(--text-secondary);
    font-size: 10px;
    font-weight: normal;
  }
  th:nth-child(1) { width: 17%; }
  th:nth-child(2) { width: 16%; }
  th:nth-child(3) { width: 25%; }
  th:nth-child(4) { width: 9%; }
  th:nth-child(5) { width: 15%; }
  th:nth-child(6) { width: 18%; }
  tbody tr {
    border-left: 3px solid var(--arrival-tag);
    background: var(--interface-secondary);
    cursor: pointer;
  }
  tbody tr.selected {
    border-left-color: var(--departure-tag);
    background: #242424;
  }
  tbody tr.emergency {
    border-left-color: #ff4d4d;
    background: #3a1c1c;
  }
  tbody tr.over td {
    border-top: 2px solid var(--arrival-tag);
  }
  .callsign {
    white-space: nowrap;
  }
  .route {
    white-space: nowrap;
  }
  .route-text {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .aircraft,
  .live {
    white-space: nowrap;
  }
  input {
    width: 100%;
    box-sizing: border-box;
    min-width: 0;
    padding: 2px;
    font-size: 10px;
  }
  .empty {
    padding: 12px;
    text-align: center;
  }
</style>
