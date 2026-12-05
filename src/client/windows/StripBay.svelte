<script lang="ts">
  import { bus, store, stripKey, type WinState } from "../store.svelte.ts";
  import { send } from "../net.ts";
  import { distanceNM } from "../../shared/units.ts";
  import type { Bay, Strip } from "../../shared/schemas.ts";

  let { win }: { win: WinState } = $props();

  /** Enroute strips: aircraft within this range of the airport whose plan touches neither end. */
  const ENROUTE_RANGE_NM = 60;

  const airportCodes = $derived(win.airports ?? (win.airport ? [win.airport] : []));
  const airportsByCode = $derived(new Map(store.airports.map((a) => [a.icao, a])));
  const acftBy = $derived(new Map(store.acft.map((a) => [a.callsign, a])));
  const aircraftHues = $derived.by(() => {
    const callsigns = [...new Set(Object.values(store.plans).map((record) => record.plan.realcallsign))]
      .filter(Boolean)
      .sort();
    const used = new Set<number>();
    const hues = new Map<string, number>();
    for (const callsign of callsigns) {
      let hue = callsignHue(callsign);
      while (used.has(hue) && used.size < 360) hue = (hue + 137) % 360;
      used.add(hue);
      hues.set(callsign, hue);
    }
    return hues;
  });

  const rows = $derived.by(() => {
    const out = [];
    // A merged (CTR) enroute bay can see one aircraft near several airports; list it once.
    const seenEnroute = new Set<string>();
    for (const [airportOrder, airportCode] of airportCodes.entries()) {
      const airport = airportsByCode.get(airportCode);
      for (const rec of Object.values(store.plans)) {
        const p = rec.plan;
        const ac = acftBy.get(p.realcallsign);
        let bay: Bay | null = null;
        if (p.departing === airportCode) bay = "dep";
        else if (p.arriving === airportCode) bay = "arr";
        else if (
          !airportCodes.includes(p.departing) &&
          !airportCodes.includes(p.arriving) &&
          ac &&
          airport &&
          distanceNM(ac.position, { x: airport.x, y: airport.y }) <= ENROUTE_RANGE_NM
        ) {
          bay = "enr";
        }
        if (bay !== win.bay) continue;
        if (bay === "enr") {
          if (seenEnroute.has(p.realcallsign)) continue;
          seenEnroute.add(p.realcallsign);
        }
        const st = store.strips[stripKey(p.realcallsign, airportCode)];
        out.push({ rec, p, ac, st, airport: airportCode, airportOrder, order: st?.position ?? Number.MAX_SAFE_INTEGER });
      }
    }
    out.sort((a, b) => a.airportOrder - b.airportOrder || a.order - b.order || a.rec.receivedAt - b.rec.receivedAt);
    return out;
  });

  function callsignHue(callsign: string): number {
    let hash = 2166136261;
    for (const char of callsign.toUpperCase()) {
      hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
    }
    return (hash >>> 0) % 360;
  }

  function saveFields(
    callsign: string,
    airport: string,
    index: number,
    fields: Partial<Pick<Strip, "runway" | "sidStar" | "clearedFl" | "assr" | "ifrCleared">>,
  ) {
    const current = store.strips[stripKey(callsign, airport)];
    send({
      t: "STRIP",
      strip: {
        realcallsign: callsign,
        airport,
        bay: win.bay!,
        position: current?.position ?? index,
        note: current?.note ?? "",
        runway: current?.runway ?? "",
        sidStar: current?.sidStar ?? "",
        clearedFl: current?.clearedFl ?? "",
        assr: current?.assr ?? "",
        ifrCleared: current?.ifrCleared ?? false,
        ...fields,
      },
    });
  }

  function select(callsign: string) {
    store.selected = callsign;
  }
</script>

<div class="bay">
  <table>
    <thead>
      <tr>
        <th>Callsign</th><th>Acft</th><th>Status</th><th>Dep</th><th>Arr</th><th>Runway</th>
        <th>SID/STAR</th><th>Cleared FL</th><th>Cruise FL</th><th>Route</th><th>ASSR</th><th>IFR Cleared</th>
      </tr>
    </thead>
    <tbody>
      {#each rows as r, i (r.p.realcallsign)}
        {@const cs = r.p.realcallsign}
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
        <tr
          class:selected={store.selected === cs}
          class:emergency={r.ac?.isEmergencyOccuring}
          style={`--strip-color: hsl(${aircraftHues.get(cs) ?? callsignHue(cs)}, 75%, 58%)`}
          aria-selected={store.selected === cs}
          onclick={() => select(cs)}
          onkeydown={(e) => e.key === "Enter" && select(cs)}
          ondblclick={() => bus.focus(cs)}
          tabindex="0"
        >
          <td class="callsign"><b>{r.p.callsign && r.p.callsign !== "N/A" ? r.p.callsign : cs}</b></td>
          <td>{r.p.aircraft || "—"}</td>
          <td>{!r.ac ? "NO CONTACT" : r.ac.isEmergencyOccuring ? "EMERGENCY" : r.ac.isOnGround ? "GND" : "AIR"}</td>
          <td>{r.p.departing || "—"}</td>
          <td>{r.p.arriving || "—"}</td>
          <td>
            <input
              aria-label="Runway"
              maxlength="16"
              value={r.st?.runway ?? ""}
              onclick={(e) => e.stopPropagation()}
              onchange={(e) => saveFields(cs, r.airport, i, { runway: e.currentTarget.value })}
            />
          </td>
          <td>
            <input
              aria-label="SID/STAR"
              maxlength="64"
              value={r.st?.sidStar ?? ""}
              onclick={(e) => e.stopPropagation()}
              onchange={(e) => saveFields(cs, r.airport, i, { sidStar: e.currentTarget.value })}
            />
          </td>
          <td>
            <input
              aria-label="Cleared flight level"
              maxlength="8"
              value={r.st?.clearedFl ?? ""}
              onclick={(e) => e.stopPropagation()}
              onchange={(e) => saveFields(cs, r.airport, i, { clearedFl: e.currentTarget.value })}
            />
          </td>
          <td>{r.p.flightlevel ? `FL${r.p.flightlevel}` : "—"}</td>
          <td class="route" title={r.p.route}>{r.p.route && r.p.route !== "N/A" ? r.p.route : "—"}</td>
          <td>
            <input
              aria-label="ASSR"
              maxlength="8"
              value={r.st?.assr ?? ""}
              onclick={(e) => e.stopPropagation()}
              onchange={(e) => saveFields(cs, r.airport, i, { assr: e.currentTarget.value })}
            />
          </td>
          <td class="ifr-cleared">
            {#if r.p.flightrules.trim().toUpperCase() === "IFR"}
              <input
                type="checkbox"
                aria-label="IFR cleared"
                checked={r.st?.ifrCleared ?? false}
                onclick={(e) => e.stopPropagation()}
                onchange={(e) => saveFields(cs, r.airport, i, { ifrCleared: e.currentTarget.checked })}
              />
            {:else}
              —
            {/if}
          </td>
        </tr>
      {:else}
        <tr><td class="empty dim" colspan="12">No flights</td></tr>
      {/each}
    </tbody>
  </table>
</div>

<style>
  .bay {
    min-width: 0;
    max-width: calc(100vw - 16px);
    overflow-x: auto;
  }
  /* Fixed width = sum of the column widths below (no percentage/max-content cycle). */
  table {
    width: 928px;
    border-collapse: collapse;
    table-layout: fixed;
    font-size: 11px;
  }
  th,
  td {
    padding: 3px 2px;
    border-bottom: 1px solid var(--ui-border);
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  th {
    background: var(--interface-primary);
    color: var(--text-secondary);
    font-size: 10px;
    font-weight: normal;
    white-space: nowrap;
  }
  th:nth-child(1) { width: 110px; }
  th:nth-child(2) { width: 60px; }
  th:nth-child(3) { width: 78px; }
  th:nth-child(4), th:nth-child(5) { width: 48px; }
  th:nth-child(6) { width: 62px; }
  th:nth-child(7) { width: 92px; }
  th:nth-child(8), th:nth-child(9) { width: 62px; }
  th:nth-child(10) { width: 160px; }
  th:nth-child(11) { width: 62px; }
  th:nth-child(12) { width: 84px; }
  tbody tr {
    border-left: 3px solid var(--strip-color);
    background: var(--interface-secondary);
    cursor: pointer;
  }
  tbody tr:hover {
    background: #202020;
  }
  tbody tr.selected {
    border-left-color: var(--strip-color);
    background: #242424;
  }
  tbody tr.emergency {
    border-left-color: var(--strip-color);
    background: #3a1c1c;
  }
  .callsign {
    white-space: nowrap;
  }
  .route {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  input:not([type="checkbox"]) {
    width: 100%;
    box-sizing: border-box;
    min-width: 0;
    padding: 2px;
    font-size: 10px;
  }
  .ifr-cleared {
    text-align: center;
  }
  .empty {
    padding: 12px;
    text-align: center;
  }
</style>
