<script lang="ts">
  import { onDestroy } from "svelte";

  const presets = [15, 30, 60];
  let durationSeconds = $state(30);
  let remainingSeconds = $state(30);
  let customSeconds = $state<number | undefined>(90);
  let running = $state(false);
  let paused = $state(false);
  let deadline = 0;
  let intervalId: number | undefined;

  const customIsValid = $derived(
    typeof customSeconds === "number" && Number.isSafeInteger(customSeconds) && customSeconds > 0,
  );

  function clearTimer() {
    if (intervalId !== undefined) window.clearInterval(intervalId);
    intervalId = undefined;
  }

  function setDuration(seconds: number) {
    clearTimer();
    durationSeconds = seconds;
    remainingSeconds = seconds;
    running = false;
    paused = false;
  }

  function updateTimer() {
    remainingSeconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    if (remainingSeconds === 0) {
      clearTimer();
      running = false;
      paused = false;
    }
  }

  function toggleTimer() {
    if (running) {
      updateTimer();
      if (!running) return;
      clearTimer();
      running = false;
      paused = true;
      return;
    }

    if (remainingSeconds === 0) remainingSeconds = durationSeconds;
    deadline = Date.now() + remainingSeconds * 1000;
    running = true;
    paused = false;
    intervalId = window.setInterval(updateTimer, 250);
  }

  function setCustomDuration() {
    if (!customIsValid || customSeconds === undefined) return;
    setDuration(customSeconds);
  }

  function formatTime(seconds: number) {
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  }

  onDestroy(clearTimer);
</script>

<section class="timer" aria-label="Timer">
  <div class="heading">
    <b>Timer</b>
    <output aria-label="Time remaining">{formatTime(remainingSeconds)}</output>
  </div>
  <div class="presets">
    {#each presets as seconds}
      <button
        class:selected={durationSeconds === seconds}
        aria-pressed={durationSeconds === seconds}
        onclick={() => setDuration(seconds)}
      >{seconds}s</button>
    {/each}
    <input
      class:selected={customIsValid && durationSeconds === customSeconds}
      aria-label="Custom timer duration in seconds"
      title="Custom timer duration in seconds"
      placeholder="Custom"
      type="number"
      min="1"
      step="1"
      bind:value={customSeconds}
      onchange={setCustomDuration}
    />
  </div>
  <div class="actions">
    <button onclick={toggleTimer}>{running ? "Pause" : paused ? "Resume" : "Start"}</button>
    <button onclick={() => setDuration(durationSeconds)}>Reset</button>
  </div>
</section>

<style>
  .timer {
    display: grid;
    gap: 8px;
    padding: 8px;
    background: var(--interface-primary);
    border: 1px solid var(--ui-border);
    border-radius: 4px;
    font-size: 11px;
    pointer-events: auto;
  }
  .heading,
  .presets,
  .actions {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .heading {
    justify-content: space-between;
  }
  .heading output {
    font-size: 18px;
    font-variant-numeric: tabular-nums;
  }
  .presets button,
  .presets input,
  .actions button {
    flex: 1;
    min-width: 0;
  }
  .presets button.selected,
  .presets input.selected {
    border-color: var(--departure-tag);
    background: #34321d;
  }
  .presets input {
    width: 0;
    box-sizing: border-box;
    padding: 2px 4px;
  }
</style>
