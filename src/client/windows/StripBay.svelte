<script lang="ts">
  import { bus, store, stripKey, type WinState } from "../store.svelte.ts";
  import { send } from "../net.ts";
  import { distanceNM } from "../../shared/units.ts";
  import type { Plan } from "../../shared/protocol.ts";
  import type { AircraftItem, Bay, FlightPlan, Strip, StripEdits } from "../../shared/schemas.ts";

  let { win, autoFillRunway }: { win: WinState; autoFillRunway: boolean } = $props();

  /** Enroute strips: aircraft within this range of the airport whose plan touches neither end. */
  const ENROUTE_RANGE_NM = 60;

  /** Flight-plan fields a controller can override on one strip (the plan itself is never changed). */
  type PlanKey = keyof StripEdits;
  /** Fields stored on the strip itself. */
  type StripFieldKey = "runway" | "sidStar" | "clearedFl" | "assr";
  type EditKey = PlanKey | StripFieldKey;
  type ColumnKey = "callsign" | "status" | "cleared" | EditKey;
  interface Column {
    key: ColumnKey;
    label: string;
    width: number;
    max?: number;
    /** Snug cell (no side padding) for short codes like airport ICAOs. */
    tight?: boolean;
  }

  const COLUMNS: Column[] = [
    { key: "callsign", label: "Callsign", width: 120, max: 32 },
    { key: "aircraft", label: "Acft", width: 60, max: 16 },
    { key: "status", label: "Status", width: 96 },
    { key: "departing", label: "Dep", width: 30, max: 8, tight: true },
    { key: "arriving", label: "Arr", width: 34, max: 8, tight: true },
    { key: "runway", label: "Runway", width: 62, max: 16 },
    { key: "sidStar", label: "SID/STAR", width: 92, max: 64 },
    { key: "clearedFl", label: "Cleared FL", width: 62, max: 8 },
    { key: "flightlevel", label: "Cruise FL", width: 62, max: 8 },
    { key: "route", label: "Route", width: 160, max: 256 },
    { key: "assr", label: "ASSR", width: 62, max: 4 },
    { key: "cleared", label: "Cleared", width: 56 },
  ];
  /** Columns hidden per bay: arrivals have no clearance box, and enroute strips need no status, runway or clearance. */
  const HIDDEN_COLUMNS: Record<Bay, ColumnKey[]> = {
    dep: [],
    arr: ["cleared"],
    enr: ["cleared", "status", "runway"],
  };
  const columns = $derived(COLUMNS.filter((column) => !win.bay || !HIDDEN_COLUMNS[win.bay].includes(column.key)));
  const baseTableWidth = $derived(columns.reduce((sum, column) => sum + column.width, 0));
  /** Strip size multiplier from the settings panel; scales fonts, padding and column widths together. */
  const scale = $derived(store.stripScale);
  const tableWidth = $derived(Math.round(baseTableWidth * scale));

  const PLAN_KEYS: string[] = ["callsign", "aircraft", "departing", "arriving", "flightlevel", "route"];
  const STRIP_FIELD_KEYS: string[] = ["runway", "sidStar", "clearedFl", "assr"];
  const isPlanKey = (key: string): key is PlanKey => PLAN_KEYS.includes(key);
  const isStripFieldKey = (key: string): key is StripFieldKey => STRIP_FIELD_KEYS.includes(key);
  const isEditKey = (key: string): key is EditKey => isPlanKey(key) || isStripFieldKey(key);
  /** Long-text fields edit in a full-width box that drops down under the strip, wrapping onto extra rows. */

  /** Controller-set statuses; defaults are static per bay rather than inferred from live aircraft data. */
  const STATUS_OPTIONS = ["PARKED", "PUSHBACK", "TAXI", "AIRBORNE", "INBOUND", "LANDED", "HANDED OFF"];

  interface Row {
    rec: Plan;
    p: FlightPlan;
    ac: AircraftItem | undefined;
    st: Strip | undefined;
    airport: string;
    airportOrder: number;
    order: number;
  }

  const airportCodes = $derived(win.airports ?? (win.airport ? [win.airport] : []));
  const airportsByCode = $derived(new Map(store.airports.map((a) => [a.icao, a])));
  const acftBy = $derived(new Map(store.acft.map((a) => [a.callsign, a])));
  /** Fallback for plans filed under a different callsign: aircraft by pilot name, only those with no plan of their own. */
  const acftByPlayer = $derived(
    new Map(
      store.acft
        .filter((a) => a.playerName && !store.plans[a.callsign])
        .map((a) => [a.playerName.trim().toLowerCase(), a]),
    ),
  );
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

  /** Airport codes compared ignoring case and stray spaces, so a sloppy plan can't slip past a match. */
  const norm = (code: string | undefined) => (code ?? "").trim().toUpperCase();
  /** Every airport this window answers for: the top-downs plus the centre's own airport. */
  const centreAirports = $derived(new Set([...airportCodes, win.airport ?? ""].map(norm).filter(Boolean)));

  const rows = $derived.by(() => {
    const out: Row[] = [];
    // A merged (CTR) enroute bay can see one aircraft near several airports; list it once.
    const seenEnroute = new Set<string>();
    for (const [airportOrder, airportCode] of airportCodes.entries()) {
      const airport = airportsByCode.get(airportCode);
      for (const rec of Object.values(store.plans)) {
        const p = rec.plan;
        const ac = acftBy.get(p.realcallsign) ?? acftByPlayer.get((p.robloxName ?? "").trim().toLowerCase());
        let bay: Bay | null = null;
        if (norm(p.departing) === norm(airportCode)) bay = "dep";
        else if (norm(p.arriving) === norm(airportCode)) bay = "arr";
        else if (
          // Anything departing from or arriving at one of this centre's airports is never enroute.
          !centreAirports.has(norm(p.departing)) &&
          !centreAirports.has(norm(p.arriving)) &&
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

  const assrRequests = new Set<string>();
  $effect(() => {
    if (!store.connected) {
      assrRequests.clear();
      return;
    }
    for (const [index, row] of rows.entries()) {
      if (row.st?.assr) continue;
      const key = stripKey(row.p.realcallsign, row.airport);
      if (assrRequests.has(key)) continue;
      assrRequests.add(key);
      send({
        t: "STRIP_ENSURE",
        realcallsign: row.p.realcallsign,
        airport: row.airport,
        bay: win.bay!,
        position: row.st?.position ?? index,
      });
    }
  });

  function callsignHue(callsign: string): number {
    return callsignHash(callsign) % 360;
  }

  function callsignHash(callsign: string): number {
    let hash = 2166136261;
    for (const char of callsign.toUpperCase()) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
    return hash >>> 0;
  }

  // ---------- Values ----------

  function defaultStatus(): string {
    if (win.bay === "dep") return "PARKED";
    if (win.bay === "arr") return "INBOUND";
    if (win.bay === "enr") return "AIRBORNE";
    return "";
  }

  function statusValue(r: Row): string {
    const saved = r.st?.status?.trim() ?? "";
    if (saved === "HOLDING" || saved === "LINED UP") return defaultStatus();
    return saved || defaultStatus();
  }

  function callsignText(p: FlightPlan): string {
    return p.callsign && p.callsign !== "N/A" ? p.callsign : p.realcallsign;
  }

  /** The value straight from the flight plan, with "N/A" treated as empty. */
  function planValue(p: FlightPlan, key: PlanKey): string {
    if (key === "callsign") return callsignText(p);
    const value = p[key] ?? "";
    return key === "route" && value === "N/A" ? "" : value;
  }

  function atisRunway(airportCode: string): string {
    const airport = airportsByCode.get(airportCode);
    const content = store.atis[airportCode]?.content ?? "";
    if (!airport || !content) return "";
    const runwayIds = airport.runways
      .flatMap((runway) => runway.split("/"))
      .sort((a, b) => b.length - a.length)
      .map((runway) => runway.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    if (!runwayIds.length) return "";
    const pattern = new RegExp(
      `\\b(?:RWY|RUNWAYS?)\\b\\s*(?:IN\\s+USE\\s*[:,-]?\\s*)?[:#-]?\\s*(${runwayIds.join("|")})\\b`,
      "i",
    );
    return pattern.exec(content)?.[1]?.toUpperCase() ?? "";
  }

  /** What the field currently holds: the strip's own value, or the plan value unless overridden. */
  function rawValue(p: FlightPlan, st: Strip | undefined, key: EditKey, airportCode?: string): string {
    if (isPlanKey(key)) return st?.edits?.[key] ?? planValue(p, key);
    if (key === "runway") return st?.runway || (autoFillRunway && airportCode ? atisRunway(airportCode) : "");
    return st?.[key] ?? "";
  }

  function shownValue(
    p: FlightPlan,
    st: Strip | undefined,
    key: EditKey,
    emergency = false,
    airportCode?: string,
  ): string {
    if (key === "assr" && emergency) return "7700";
    const raw = rawValue(p, st, key, airportCode);
    if (!raw) return "—";
    return key === "flightlevel" && /^\d+$/.test(raw) ? `FL${raw}` : raw;
  }

  // ---------- Saving ----------

  /** The full strip as it stands now, so a partial change never blanks other fields. */
  function stripFor(callsign: string, airport: string, index: number): Strip {
    const current = store.strips[stripKey(callsign, airport)];
    return {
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
      status: current?.status ?? "",
      edits: current?.edits ?? {},
    };
  }

  function saveFields(
    callsign: string,
    airport: string,
    index: number,
    fields: Partial<Pick<Strip, StripFieldKey | "ifrCleared" | "status" | "edits">>,
  ) {
    send({ t: "STRIP", strip: { ...stripFor(callsign, airport, index), ...fields } });
  }

  function select(callsign: string) {
    store.selected = callsign;
  }

  // ---------- Double-click editing ----------

  let editing = $state<{ cs: string; field: EditKey } | null>(null);

  $effect(() => {
    if (editing?.field === "assr" && rows.some((row) => row.p.realcallsign === editing?.cs && row.ac?.isEmergencyOccuring)) {
      editing = null;
    }
  });

  function focusSelect(node: HTMLInputElement | HTMLTextAreaElement) {
    node.focus();
    node.select();
  }

  /** Grows the route editor to fit wrapped content instead of opening a scrollbar immediately. */
  function autoGrow(node: HTMLTextAreaElement) {
    const fit = () => {
      node.style.height = "auto";
      node.style.height = `${node.scrollHeight}px`;
    };
    fit();
    node.addEventListener("input", fit);
    return { destroy: () => node.removeEventListener("input", fit) };
  }

  function stop(e: Event) {
    e.stopPropagation();
  }

  function onRowDblClick(e: MouseEvent, r: Row) {
    const field = (e.target as HTMLElement).closest<HTMLElement>("td[data-field]")?.dataset.field;
    if (!field) return;
    if (field === "assr" && r.ac?.isEmergencyOccuring) return;
    if (isEditKey(field)) editing = { cs: r.p.realcallsign, field };
  }

  type EditField = HTMLInputElement | HTMLTextAreaElement;

  function editKeydown(e: KeyboardEvent & { currentTarget: EventTarget & EditField }) {
    e.stopPropagation(); // don't let Enter reach the row's select handler
    if (e.key === "Enter") {
      e.preventDefault(); // the drop-down box is a textarea, but values are single-line
      e.currentTarget.blur();
    } else if (e.key === "Escape") {
      e.currentTarget.dataset.cancel = "1";
      e.currentTarget.blur();
    }
  }

  function finishEdit(input: EditField, r: Row, index: number, key: EditKey) {
    // Removing the input can fire a second blur; only the first one counts.
    if (editing?.cs !== r.p.realcallsign || editing.field !== key) return;
    editing = null;
    if (input.dataset.cancel === "1") return;
    const next = input.value.replace(/\s*[\r\n]+\s*/g, " ").trim();
    if (next === rawValue(r.p, r.st, key, r.airport)) return;
    if (isPlanKey(key)) {
      const edits: StripEdits = { ...(r.st?.edits ?? {}) };
      if (next === "" || next === planValue(r.p, key)) delete edits[key];
      else edits[key] = next;
      saveFields(r.p.realcallsign, r.airport, index, { edits });
    } else {
      const fields: Partial<Pick<Strip, StripFieldKey>> = {};
      fields[key] = next;
      saveFields(r.p.realcallsign, r.airport, index, fields);
    }
  }

  // ---------- Drag to reorder ----------

  let drag = $state<{ cs: string; airport: string } | null>(null);
  let dropMark = $state<{ cs: string; after: boolean } | null>(null);

  function clearDrag() {
    drag = null;
    dropMark = null;
  }

  function dragStart(e: DragEvent, r: Row) {
    if (editing) return e.preventDefault();
    drag = { cs: r.p.realcallsign, airport: r.airport };
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", r.p.realcallsign); // Firefox won't start a drag without data
    }
  }

  /** Strips only move within their own airport's group, since each airport keeps its own order. */
  function dragOver(e: DragEvent, r: Row) {
    if (!drag || drag.airport !== r.airport) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    if (r.p.realcallsign === drag.cs) {
      dropMark = null;
      return;
    }
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    dropMark = { cs: r.p.realcallsign, after: e.clientY > box.top + box.height / 2 };
  }

  function drop(e: DragEvent) {
    e.preventDefault();
    const from = drag;
    const mark = dropMark;
    clearDrag();
    if (!from || !mark) return;
    const group = rows.filter((row) => row.airport === from.airport).map((row) => row.p.realcallsign);
    const reordered = group.filter((cs) => cs !== from.cs);
    const target = reordered.indexOf(mark.cs);
    if (target < 0) return;
    reordered.splice(mark.after ? target + 1 : target, 0, from.cs);
    if (reordered.join("|") === group.join("|")) return;
    // Update locally first so the strip doesn't snap back while the server round-trips.
    reordered.forEach((cs, position) => {
      store.strips[stripKey(cs, from.airport)] = { ...stripFor(cs, from.airport, position), position };
    });
    send({ t: "STRIP_ORDER", airport: from.airport, bay: win.bay!, order: reordered });
  }

  // ---------- Right-click menu ----------

  const MENU_WIDTH = 240;
  const MENU_HEIGHT = 90;
  let menu = $state<{ x: number; y: number; cs: string; name: string; confirming: boolean } | null>(null);
  let menuEl: HTMLDivElement | undefined;

  function openMenu(e: MouseEvent, r: Row) {
    e.preventDefault();
    select(r.p.realcallsign);
    menu = {
      x: Math.max(0, Math.min(e.clientX, window.innerWidth - MENU_WIDTH)),
      y: Math.max(0, Math.min(e.clientY, window.innerHeight - MENU_HEIGHT)),
      cs: r.p.realcallsign,
      name: shownValue(r.p, r.st, "callsign"),
      confirming: false,
    };
  }

  function closeMenu() {
    menu = null;
  }

  function askToDelete() {
    if (menu) menu.confirming = true;
  }

  function confirmDelete() {
    if (!menu) return;
    // The server removes the plan and every strip for this aircraft, then tells all clients.
    send({ t: "PLAN_DELETE", realcallsign: menu.cs });
    menu = null;
  }

  function onWindowPointerDown(e: PointerEvent) {
    if (menu && !menuEl?.contains(e.target as Node)) closeMenu();
  }

  function onWindowKeydown(e: KeyboardEvent) {
    if (e.key === "Escape" && menu) closeMenu();
  }
</script>

<div class="bay" style:--s={scale}>
  <table style:width="{tableWidth}px">
    <colgroup>
      {#each columns as column (column.key)}
        <col style:width="{Math.round(column.width * scale)}px" />
      {/each}
    </colgroup>
    <thead>
      <tr>
        {#each columns as column (column.key)}
          <th class:tight={column.tight}>{column.label}</th>
        {/each}
      </tr>
    </thead>
    <tbody>
      {#each rows as r, i (r.p.realcallsign)}
        {@const cs = r.p.realcallsign}
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
        <tr
          class:selected={store.selected === cs}
          class:emergency={r.ac?.isEmergencyOccuring}
          class:dragging={drag?.cs === cs}
          class:drop-before={dropMark?.cs === cs && !dropMark.after}
          class:drop-after={dropMark?.cs === cs && dropMark.after}
          style={`--strip-color: hsl(${aircraftHues.get(cs) ?? callsignHue(cs)}, 75%, 58%)`}
          aria-selected={store.selected === cs}
          draggable={editing === null}
          onclick={() => select(cs)}
          onkeydown={(e) => e.key === "Enter" && select(cs)}
          ondblclick={(e) => onRowDblClick(e, r)}
          oncontextmenu={(e) => openMenu(e, r)}
          ondragstart={(e) => dragStart(e, r)}
          ondragover={(e) => dragOver(e, r)}
          ondrop={drop}
          ondragend={clearDrag}
          tabindex="0"
        >
          {#each columns as column (column.key)}
            {#if column.key === "callsign"}
              <td class="callsign" data-field="callsign" title="Double-click to edit">
                {#if editing?.cs === cs && editing.field === "callsign"}
                  <input
                    use:focusSelect
                    aria-label="Callsign"
                    maxlength={column.max}
                    value={rawValue(r.p, r.st, "callsign")}
                    onclick={stop}
                    onkeydown={editKeydown}
                    onblur={(e) => finishEdit(e.currentTarget, r, i, "callsign")}
                  />
                {:else}
                  <button
                    class="callsign-action"
                    type="button"
                    title="Find on scope; double-click to edit"
                    aria-label="Find {shownValue(r.p, r.st, 'callsign')} on scope"
                    onclick={(e) => {
                      stop(e);
                      select(cs);
                      bus.focus(cs);
                    }}
                  ><b>{shownValue(r.p, r.st, "callsign")}</b></button>
                {/if}
              </td>
            {:else if column.key === "status"}
              <td data-field="status">
                <select
                  aria-label="Status"
                  value={statusValue(r)}
                  onclick={stop}
                  onchange={(e) => saveFields(cs, r.airport, i, { status: e.currentTarget.value })}
                >
                  <option value="" disabled>—</option>
                  {#each STATUS_OPTIONS as option (option)}
                    <option value={option}>{option}</option>
                  {/each}
                </select>
              </td>
            {:else if column.key === "cleared"}
              <td class="cleared" data-field="cleared">
                <input
                  type="checkbox"
                  aria-label="Cleared"
                  checked={r.st?.ifrCleared ?? false}
                  onclick={stop}
                  onchange={(e) => saveFields(cs, r.airport, i, { ifrCleared: e.currentTarget.checked })}
                />
              </td>
            {:else if isEditKey(column.key)}
              {@const key = column.key}
              <td
                class:tight={column.tight}
                class:editing-route={editing?.cs === cs && editing.field === "route" && key === "route"}
                data-field={key}
                title={key === "route" ? rawValue(r.p, r.st, key) || undefined : undefined}
              >
                {#if editing?.cs === cs && editing.field === key && key === "route"}
                  <textarea
                    class="route-editor"
                    use:focusSelect
                    use:autoGrow
                    rows="1"
                    aria-label={column.label}
                    maxlength={column.max}
                    value={rawValue(r.p, r.st, key, r.airport)}
                    onclick={stop}
                    onkeydown={editKeydown}
                    onblur={(e) => finishEdit(e.currentTarget, r, i, key)}
                  ></textarea>
                {:else if editing?.cs === cs && editing.field === key && !(key === "assr" && r.ac?.isEmergencyOccuring)}
                  <input
                    use:focusSelect
                    aria-label={column.label}
                    maxlength={column.max}
                    value={rawValue(r.p, r.st, key, r.airport)}
                    onclick={stop}
                    onkeydown={editKeydown}
                    onblur={(e) => finishEdit(e.currentTarget, r, i, key)}
                  />
                {:else}
                  <span class:dim={!r.ac?.isEmergencyOccuring && !rawValue(r.p, r.st, key, r.airport)}>
                    {shownValue(r.p, r.st, key, r.ac?.isEmergencyOccuring, r.airport)}
                  </span>
                {/if}
              </td>
            {/if}
          {/each}
        </tr>
      {:else}
        <tr><td class="empty dim" colspan={columns.length}>No flights</td></tr>
      {/each}
    </tbody>
  </table>
</div>

<svelte:window onpointerdown={onWindowPointerDown} onkeydown={onWindowKeydown} onresize={closeMenu} onblur={closeMenu} />

{#if menu}
  <div class="menu" role="menu" bind:this={menuEl} style:left="{menu.x}px" style:top="{menu.y}px">
    {#if menu.confirming}
      <div class="prompt">Delete {menu.name}? This removes its flight plan and all of its strips.</div>
      <div class="actions">
        <button type="button" role="menuitem" onclick={closeMenu}>Cancel</button>
        <button type="button" role="menuitem" class="danger" onclick={confirmDelete}>Delete</button>
      </div>
    {:else}
      <button type="button" role="menuitem" class="item" onclick={askToDelete}>Delete strip…</button>
    {/if}
  </div>
{/if}

<style>
  .bay {
    min-width: 0;
    max-width: calc(100vw - 16px);
    overflow-x: auto;
  }
  table {
    border-collapse: collapse;
    table-layout: fixed;
    font-size: calc(11px * var(--s, 1));
  }
  th,
  td {
    padding: calc(3px * var(--s, 1)) calc(2px * var(--s, 1));
    border-bottom: 1px solid var(--ui-border);
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  td {
    user-select: none; /* a double-click edits the field instead of selecting a word */
  }
  /* Airport codes: no side padding so Dep/Arr sit snug against their neighbours. */
  th.tight,
  td.tight {
    padding-left: 0;
    padding-right: 0;
    text-align: center;
  }
  td[data-field="arriving"] {
    padding-right: calc(4px * var(--s, 1));
  }
  td.editing-route {
    overflow: visible;
    white-space: normal;
  }
  td.tight input {
    padding: calc(2px * var(--s, 1)) 0;
    text-align: center;
  }
  th {
    background: var(--interface-primary);
    color: var(--text-secondary);
    font-size: calc(10px * var(--s, 1));
    font-weight: normal;
  }
  tbody tr {
    border-left: 3px solid var(--strip-color);
    background: var(--interface-secondary);
    cursor: grab;
  }
  tbody tr:hover {
    background: var(--strip-hover-surface);
  }
  tbody tr.selected {
    border-left-color: var(--strip-color);
    background: var(--strip-selected-surface);
  }
  tbody tr.emergency {
    border-left-color: var(--strip-color);
    background: var(--strip-emergency-surface);
  }
  tbody tr.dragging {
    opacity: 0.4;
  }
  /* Drop markers sit on the cells because box-shadow on a row is unreliable with collapsed borders. */
  tbody tr.drop-before td {
    box-shadow: inset 0 2px 0 var(--strip-color);
  }
  tbody tr.drop-after td {
    box-shadow: inset 0 -2px 0 var(--strip-color);
  }
  .callsign {
    padding-left: calc(8px * var(--s, 1));
    cursor: pointer;
  }
  .callsign-action {
    display: inline;
    margin: 0;
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .callsign-action:hover {
    color: var(--text-primary);
  }
  .dim {
    color: var(--text-secondary);
  }
  input:not([type="checkbox"]) {
    width: 100%;
    box-sizing: border-box;
    min-width: 0;
    padding: calc(2px * var(--s, 1));
    font-size: calc(10px * var(--s, 1));
    user-select: text;
  }
  select {
    width: 100%;
    box-sizing: border-box;
    min-width: 0;
    padding: calc(1px * var(--s, 1));
    font-size: calc(10px * var(--s, 1));
  }
  .cleared {
    text-align: center;
  }
  .cleared input[type="checkbox"] {
    width: calc(13px * var(--s, 1));
    height: calc(13px * var(--s, 1));
    margin: 0;
    padding: 0;
    vertical-align: middle;
  }
  .empty {
    padding: 12px;
    text-align: center;
  }
  /* Route expands inside its own table cell. */
  textarea {
    flex: 1;
    box-sizing: border-box;
    min-width: 0;
    max-height: calc(160px * var(--s, 1));
    padding: calc(2px * var(--s, 1));
    font: inherit;
    font-size: calc(10px * var(--s, 1));
    overflow-y: auto;
    resize: none;
    user-select: text;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .route-editor {
    display: block;
    width: 100%;
  }
  /* Right-click menu. Fixed so the window's overflow can't clip it. */
  .menu {
    position: fixed;
    z-index: 100002;
    display: grid;
    gap: 6px;
    min-width: 150px;
    max-width: 240px;
    padding: 4px;
    box-sizing: border-box;
    background: var(--interface-primary);
    border: 1px solid var(--ui-border);
    border-radius: 4px;
    box-shadow: 0 6px 20px #000a;
    font-size: 12px;
  }
  .menu .item {
    width: 100%;
    padding: 4px 8px;
    text-align: left;
  }
  .menu .prompt {
    padding: 2px 4px;
    color: var(--text-primary);
    line-height: 1.3;
  }
  .menu .actions {
    display: flex;
    gap: 4px;
  }
  .menu .actions button {
    flex: 1;
    padding: 3px 8px;
  }
  .menu .danger {
    border-color: var(--scope-alert);
    background: var(--critical-surface);
  }
</style>
