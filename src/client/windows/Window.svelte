<script lang="ts">
  import type { Snippet } from "svelte";
  import { store, type WinState } from "../store.svelte.ts";

  let { win, title, children }: { win: WinState; title?: string; children: Snippet } = $props();

  const MIN_W = 220;
  const MIN_H = 120;

  function focus() {
    store.focusWindow(win.id);
  }

  function startDrag(e: PointerEvent) {
    if ((e.target as HTMLElement).closest("button")) return;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const sx = e.clientX / store.uiScale - win.x;
    const sy = e.clientY / store.uiScale - win.y;
    const move = (ev: PointerEvent) => {
      win.x = Math.min(window.innerWidth / store.uiScale - 60, Math.max(-win.w + 60, ev.clientX / store.uiScale - sx));
      win.y = Math.min(window.innerHeight / store.uiScale - 30, Math.max(0, ev.clientY / store.uiScale - sy));
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      store.persist();
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  }

  function startResize(e: PointerEvent) {
    e.stopPropagation();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const sx = e.clientX;
    const sy = e.clientY;
    const w0 = win.w;
    const h0 = win.h;
    const move = (ev: PointerEvent) => {
      win.w = Math.max(MIN_W, w0 + (ev.clientX - sx) / store.uiScale);
      win.h = Math.max(MIN_H, h0 + (ev.clientY - sy) / store.uiScale);
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      store.persist();
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  }

  function toggleMin(event: MouseEvent) {
    if ((win.kind === "strips" || win.kind === "runways") && !win.minimized) {
      const width = (event.currentTarget as HTMLElement).closest<HTMLElement>(".win")?.getBoundingClientRect().width;
      if (width && Number.isFinite(width)) win.w = Math.max(1, width / store.uiScale - 2);
    }
    win.minimized = !win.minimized;
    store.persist();
  }
</script>

<div
  class="win"
  class:min={win.minimized}
  style:left="{win.x}px"
  style:top="{win.y}px"
  style:width={(win.kind === "strips" || win.kind === "runways") && !win.minimized ? "max-content" : `${win.w}px`}
  style:height={win.minimized ? "auto" : win.kind === "strips" || win.kind === "runways" ? "max-content" : `${win.h}px`}
  style:z-index={win.z}
  onpointerdown={focus}
  role="dialog"
  aria-label={title ?? win.title}
  tabindex="-1"
>
  <div class="title" onpointerdown={startDrag} role="presentation">
    <span class="name">{title ?? win.title}</span>
    <button onclick={toggleMin} title="Minimize">{win.minimized ? "▢" : "–"}</button>
    <button onclick={() => store.closeWindow(win.id)} title="Close">×</button>
  </div>
  {#if !win.minimized || win.kind === "timer"}
    <div
      class="body"
      class:minimized={win.minimized}
      class:fit={win.kind === "strips"}
      class:fit-scroll={win.kind === "runways"}
      aria-hidden={win.minimized}
      inert={win.minimized}
    >{@render children()}</div>
  {/if}
  {#if !win.minimized && win.kind !== "timer" && win.kind !== "strips" && win.kind !== "stations" && win.kind !== "runways"}
    <div class="grip" onpointerdown={startResize} role="presentation"></div>
  {/if}
</div>

<style>
  .win {
    position: absolute;
    pointer-events: auto;
    display: flex;
    flex-direction: column;
    background: var(--interface-primary);
    border: 1px solid var(--ui-border);
    border-radius: 4px;
    box-shadow: 0 6px 20px #0008;
    overflow: hidden;
  }
  .title {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 4px 6px;
    background: var(--interface-secondary);
    cursor: grab;
    user-select: none;
    touch-action: none;
  }
  .name {
    flex: 1;
    font-weight: 600;
    font-size: 12px;
    white-space: nowrap;
  }
  .title button {
    width: 20px;
    height: 20px;
    padding: 0;
    line-height: 1;
  }
  .body {
    flex: 1;
    overflow: auto;
    min-height: 0;
  }
  .body.fit {
    flex: 0 0 auto;
    overflow: visible;
  }
  .body.fit-scroll {
    flex: 0 0 auto;
    max-height: calc(70vh / var(--ui-scale, 1));
    overflow: auto;
  }
  .body.minimized {
    display: none;
  }
  .grip {
    position: absolute;
    right: 0;
    bottom: 0;
    width: 14px;
    height: 14px;
    cursor: nwse-resize;
    touch-action: none;
    background: linear-gradient(135deg, transparent 50%, var(--ui-border) 50%);
  }
</style>
