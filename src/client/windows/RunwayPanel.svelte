<script lang="ts">
  import { store, type RunwayUse, type WinState } from "../store.svelte.ts";

  let { win }: { win: WinState } = $props();

  /** One section per airport, one row per runway end ("07L/25R" becomes 07L and 25R). */
  const sections = $derived(
    (win.airports ?? (win.airport ? [win.airport] : [])).map((code) => ({
      code,
      ends: (store.airports.find((airport) => airport.icao === code)?.runways ?? [])
        .flatMap((runway) => runway.split("/"))
        .map((end) => end.trim())
        .filter(Boolean),
    })),
  );

  const fields: [keyof RunwayUse, string][] = [
    ["dep", "DEP"],
    ["arr", "ARR"],
  ];
</script>

<div class="runways">
  {#each sections as section (section.code)}
    {#if sections.length > 1}
      <h4>{section.code}</h4>
    {/if}
    <table>
      <thead>
        <tr>
          <th>RWY</th>
          {#each fields as [, label] (label)}
            <th>{label}</th>
          {/each}
        </tr>
      </thead>
      <tbody>
        {#each section.ends as end (end)}
          {@const use = store.runways[`${section.code}|${end}`]}
          <tr>
            <td class="rwy">{end}</td>
            {#each fields as [field, label] (field)}
              <td>
                <input
                  type="checkbox"
                  aria-label="{section.code} runway {end} {label}"
                  checked={use?.[field] ?? false}
                  onchange={(event) => store.setRunway(section.code, end, field, event.currentTarget.checked)}
                />
              </td>
            {/each}
          </tr>
        {:else}
          <tr><td class="empty dim" colspan="3">No runways</td></tr>
        {/each}
      </tbody>
    </table>
  {:else}
    <div class="empty dim">No airport selected</div>
  {/each}
</div>

<style>
  .runways {
    padding: 4px 6px 6px;
    font-size: 12px;
  }
  h4 {
    margin: 6px 0 2px;
    font-size: 11px;
    letter-spacing: 0.06em;
    color: var(--text-secondary);
  }
  h4:first-child {
    margin-top: 0;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    text-align: center;
  }
  th {
    padding: 2px 6px;
    color: var(--text-secondary);
    font-size: 11px;
    font-weight: normal;
  }
  td {
    padding: 2px 6px;
  }
  .rwy {
    font-variant-numeric: tabular-nums;
  }
  input[type="checkbox"] {
    width: 15px;
    height: 15px;
    margin: 0;
    padding: 0;
    vertical-align: middle;
    cursor: pointer;
    accent-color: var(--departure-tag);
  }
  .empty {
    padding: 8px;
    text-align: center;
  }
</style>
