<script lang="ts">
  import { onDestroy } from "svelte";

  const LS_SOUND = "24control.timerSound";
  const presets = [15, 30, 60];
  let durationSeconds = $state(30);
  let remainingSeconds = $state(30);
  let customSeconds = $state<number | undefined>(90);
  let running = $state(false);
  let paused = $state(false);
  let soundOn = $state(loadSound());
  let deadline = 0;
  let intervalId: number | undefined;
  let audio: AudioContext | undefined;

  const customIsValid = $derived(
    typeof customSeconds === "number" && Number.isSafeInteger(customSeconds) && customSeconds > 0,
  );

  function loadSound(): boolean {
    try {
      return localStorage.getItem(LS_SOUND) !== "off";
    } catch {
      return true;
    }
  }

  function saveSound() {
    try {
      localStorage.setItem(LS_SOUND, soundOn ? "on" : "off");
    } catch {
      /* storage full or unavailable */
    }
  }

  /** Browsers only allow audio after a user gesture, so this runs when the timer is started. */
  function unlockAudio() {
    try {
      audio ??= new AudioContext();
      if (audio.state === "suspended") void audio.resume();
    } catch (error) {
      console.error("Timer sound unavailable", error);
    }
  }

  /** Three short beeps. */
  function ping() {
    if (!soundOn || !audio) return;
    const start = audio.currentTime + 0.02;
    for (let i = 0; i < 3; i++) {
      const t = start + i * 0.28;
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = "sine";
      osc.frequency.value = 988;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.3, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
      osc.connect(gain).connect(audio.destination);
      osc.start(t);
      osc.stop(t + 0.22);
    }
  }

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
      ping();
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

    unlockAudio();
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

  onDestroy(() => {
    clearTimer();
    void audio?.close();
  });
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
    <label class="sound" title="Play a ping when the timer finishes">
      <input
        type="checkbox"
        bind:checked={soundOn}
        onchange={() => {
          saveSound();
          if (soundOn) unlockAudio();
        }}
      />
      <span>Sound</span>
    </label>
  </div>
</section>

<style>
  .timer {
    display: grid;
    gap: 8px;
    padding: 8px;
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
  .sound {
    display: flex;
    align-items: center;
    gap: 3px;
    color: var(--text-secondary);
    white-space: nowrap;
  }
  .sound input {
    margin: 0;
  }
</style>
