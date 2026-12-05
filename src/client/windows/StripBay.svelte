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

<div class="bay" role="list">
  {#each rows as r, i (r.p.realcallsign)}
    {@const cs = r.p.realcallsign}
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div
      class="strip"
      class:selected={store.selected === cs}
      class:emergency={r.ac?.isEmergencyOccuring}
      class:over={over === cs}
      draggable="true"
      role="listitem"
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
      <div class="l1">
        <b>{cs}</b>
        <span class="dim">{r.p.aircraft} {r.p.flightrules}</span>
        <span>{r.p.departing}→{r.p.arriving}</span>
        <span>FL{r.p.flightlevel}</span>
      </div>
      <div class="l2 dim">
        <span class="route">{r.p.route}</span>
        {#if r.ac}
          <span class="live">{r.ac.isOnGround ? "GND" : `${Math.round(r.ac.altitude)} ft`} · {Math.round(gameKtToKt(r.ac.groundSpeed))} kt</span>
        {:else}
          <span class="live">no contact</span>
        {/if}
      </div>
      <input
        placeholder="note"
        maxlength="200"
        value={r.st?.note ?? ""}
        onclick={(e) => e.stopPropagation()}
        onchange={(e) => saveNote(cs, i, e.currentTarget.value)}
      />
    </div>
  {:else}
    <div class="empty dim">No strips</div>
  {/each}
</div>

<style>
  .bay {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 6px;
  }
  .strip {
    border: 1px solid var(--ui-border);
    background: var(--interface-secondary);
    border-left: 4px solid var(--arrival-tag);
    padding: 4px 6px;
    cursor: pointer;
    font-size: 12px;
  }
  .strip.selected {
    border-left-color: var(--departure-tag);
    background: #242424;
  }
  .strip.emergency {
    border-left-color: #ff4d4d;
    background: #3a1c1c;
  }
  .strip.over {
    border-top: 2px solid var(--arrival-tag);
  }
  .l1,
  .l2 {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .live {
    margin-left: auto;
  }
  .route {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 55%;
  }
  input {
    width: 100%;
    margin-top: 3px;
    box-sizing: border-box;
  }
  .empty {
    padding: 12px;
    text-align: center;
  }
</style>
