<script lang="ts">
  /**
   * Practice controls of Read mode on a phone, at the bottom where the thumb is: which part to
   * practise, how loud the others are, and a row to play, change the speed, loop and click.
   */
  import { app } from '$lib/state.svelte';
  import { bpmChoices, bpmRange, factorForBpm, nudgedBpm, practiceBpm } from '$lib/practice-speed';
  import { setPracticeSpeed, startPlayback, stopPlayback } from '$lib/playback';
  import { focusTargets, partKey, sameFocus, scoreParts, type OthersLevel } from '$lib/parts';
  import { tempoAt, verseCount } from '$lib/music';
  import Play from '@lucide/svelte/icons/play';
  import Square from '@lucide/svelte/icons/square';
  import SkipBack from '@lucide/svelte/icons/skip-back';
  import Repeat from '@lucide/svelte/icons/repeat';
  import Metronome from '@lucide/svelte/icons/metronome';
  import Eye from '@lucide/svelte/icons/eye';
  import EyeOff from '@lucide/svelte/icons/eye-off';
  import Minus from '@lucide/svelte/icons/minus';
  import Plus from '@lucide/svelte/icons/plus';

  const targets = $derived(focusTargets(app.currentSheet));
  const focused = $derived(app.playbackFocus !== 'all');
  const focusedLabel = $derived(targets.find(target => sameFocus(target.focus, app.playbackFocus))?.label ?? '');

  const LEVELS: Array<{ value: OthersLevel; label: string }> = [
    { value: 'mute', label: 'Mute' },
    { value: 'soft', label: 'Soft' },
    { value: 'full', label: 'Full' },
  ];

  /** One sheet open above the controls at a time. */
  let panel = $state<'speed' | 'page' | null>(null);

  const parts = $derived(scoreParts(app.currentSheet));
  const verses = $derived(Array.from({ length: verseCount(app.currentSheet) }, (_, index) => index + 1));
  const hidden = $derived(app.hiddenPartKeys);
  const hiddenVerses = $derived(app.hiddenVerseNumbers);
  const anyHidden = $derived(hidden.length > 0 || hiddenVerses.length > 0);
  const canHide = $derived(parts.length > 1 || verses.length > 1);

  /** The written tempo of the bar being played, or the one playback starts from. */
  const written = $derived(tempoAt(app.currentSheet, app.playingMeasureIndex ?? app.cursorMeasureIndex));
  const bpm = $derived(practiceBpm(written, app.tempoFactor));
  const range = $derived(bpmRange(written));
  const choices = $derived(bpmChoices(written));
  const asWritten = $derived(bpm === Math.round(written));
  const from = $derived(app.cursorMeasureIndex > 0 ? `from bar ${app.cursorMeasureIndex + 1}` : '');

  function play(): void {
    if (app.isPlaying) stopPlayback();
    else void startPlayback(app.cursorMeasureIndex);
  }

  function playFromStart(): void {
    void startPlayback(0);
  }

  function setBpm(next: number): void {
    setPracticeSpeed(factorForBpm(written, next));
  }

  function toggle(name: 'speed' | 'page'): void {
    panel = panel === name ? null : name;
  }
</script>

<section class="pd" aria-label="Practice">
  {#if panel === 'speed'}
    <div class="pd-sheet" role="group" aria-label="Speed">
      <div class="pd-stepper">
        <button class="pd-step" onclick={() => setBpm(nudgedBpm(written, bpm, -1))} disabled={bpm <= range.min} aria-label="Slower" title="Slower"><Minus size={20} /></button>
        <div class="pd-speed-now" aria-live="polite">
          <span class="pd-sheet-title">{bpm} bpm</span>
          <span class="pd-sheet-value">{asWritten ? 'as written' : `written ${Math.round(written)} bpm`}</span>
        </div>
        <button class="pd-step" onclick={() => setBpm(nudgedBpm(written, bpm, 1))} disabled={bpm >= range.max} aria-label="Faster" title="Faster"><Plus size={20} /></button>
        <button class="pd-done" onclick={() => { panel = null; }}>Done</button>
      </div>
      <div class="pd-speeds pd-one-row" role="group" aria-label="Speed choices">
        {#each choices as choice (choice)}
          {const on = $derived(bpm === choice)}
          <button class={['pd-choice', { on }]} onclick={() => setBpm(choice)} aria-pressed={on} aria-label={`${choice} bpm`}>{choice}</button>
        {/each}
      </div>
    </div>
  {:else if panel === 'page'}
    <div class="pd-sheet" role="group" aria-label="Show on the page">
      <div class="pd-sheet-head">
        <span class="pd-sheet-title">Show on the page</span>
        <span class="pd-sheet-value pd-grow">while reading</span>
        <button class="pd-done" onclick={() => { panel = null; }}>Done</button>
      </div>
      {#if parts.length > 1}
        <div class="pd-grid" role="group" aria-label="Parts on the page">
          {#each parts as part (partKey(part))}
            {const shown = $derived(!hidden.includes(partKey(part)))}
            <button class={['pd-choice pd-shows', { on: shown }]} onclick={() => app.togglePartHidden(partKey(part))} aria-pressed={shown}>{part.label}</button>
          {/each}
        </div>
      {/if}
      {#if verses.length > 1}
        <div class="pd-grid" role="group" aria-label="Verses on the page">
          {#each verses as verse (verse)}
            {const shown = $derived(!hiddenVerses.includes(verse))}
            <button class={['pd-choice pd-shows', { on: shown }]} onclick={() => app.toggleVerseHidden(verse)} aria-pressed={shown}>Verse {verse}</button>
          {/each}
        </div>
      {/if}
      <div class="pd-speeds">
        {#if verses.length > 1}
          <button class="pd-choice" onclick={() => app.showOnlyVerse(1)}>Only verse 1</button>
        {/if}
        <button class="pd-choice" onclick={() => app.showEverything()} disabled={!anyHidden}>Show everything</button>
      </div>
    </div>
  {/if}

  <div class="pd-parts" role="group" aria-label="Part to practise" style:--count={targets.length + 1}>
    <button class={['pd-part', { on: !focused }]} onclick={() => app.setPlaybackFocus('all')} aria-pressed={!focused}>
      <span class="pd-big">All</span><span class="pd-small">together</span>
    </button>
    {#each targets as target (target.key)}
      {const active = $derived(sameFocus(target.focus, app.playbackFocus))}
      <button
        class={['pd-part', { on: active }]}
        onclick={() => app.setPlaybackFocus(active ? 'all' : target.focus)}
        aria-pressed={active}
        aria-label={`Practise ${target.label}`}
      >
        <span class="pd-big">{target.shortLabel}</span><span class="pd-small">{target.label}</span>
      </button>
    {/each}
  </div>

  {#if focused}
    <div class="pd-others" role="group" aria-label="Other parts">
      <span class="pd-others-label">Others</span>
      <div class="pd-seg">
        {#each LEVELS as level (level.value)}
          <button
            class={{ on: app.othersLevel === level.value }}
            onclick={() => app.setOthersLevel(level.value)}
            aria-pressed={app.othersLevel === level.value}
            aria-label={`Other parts: ${level.label}`}
          >{level.label}</button>
        {/each}
      </div>
    </div>
  {:else}
    <p class="pd-hint">Tap a part to hear it on its own or louder</p>
  {/if}

  <div class="pd-transport" role="toolbar" aria-label="Playback">
    <button class="pd-tile" onclick={playFromStart} aria-label="Play from the start">
      <SkipBack size={19} /><span>Start</span>
    </button>
    <button class={['pd-play', { playing: app.isPlaying }]} onclick={play}>
      {#if app.isPlaying}<Square size={18} fill="currentColor" />{:else}<Play size={20} fill="currentColor" />{/if}
      <span class="pd-play-text">
        <span>{app.isPlaying ? 'Stop' : 'Play'}</span>
        {#if !app.isPlaying && from}<span class="pd-play-from">{from}</span>{:else if app.isPlaying && focusedLabel}<span class="pd-play-from">{focusedLabel}</span>{/if}
      </span>
    </button>
    <button class={['pd-tile pd-speed', { on: panel === 'speed', changed: !asWritten }]} onclick={() => toggle('speed')} aria-expanded={panel === 'speed'} aria-label={`Speed ${bpm} bpm`}>
      <span class="pd-speed-value">{bpm}</span><span>bpm</span>
    </button>
    <button class={['pd-tile', { on: app.loopPlayback }]} onclick={() => app.setLoopPlayback(!app.loopPlayback)} aria-pressed={app.loopPlayback}>
      <Repeat size={19} /><span>Loop</span>
    </button>
    <button class={['pd-tile', { on: app.metronome }]} onclick={() => app.setMetronome(!app.metronome)} aria-pressed={app.metronome} aria-label="Metronome click">
      <Metronome size={19} /><span>Click</span>
    </button>
    {#if canHide}
      <button class={['pd-tile', { on: panel === 'page', changed: anyHidden }]} onclick={() => toggle('page')} aria-expanded={panel === 'page'} aria-label="Parts and verses on the page">
        {#if anyHidden}<EyeOff size={19} />{:else}<Eye size={19} />{/if}<span>Show</span>
      </button>
    {/if}
  </div>
</section>

<style>
  .pd {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px 8px calc(8px + env(safe-area-inset-bottom));
    border-top: 1px solid var(--line);
    background: color-mix(in oklch, var(--surface) 92%, var(--bg));
    box-shadow: 0 -6px 18px rgb(0 0 0 / 0.05);
  }

  button {
    font-family: Inter, sans-serif;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }

  /* --- parts ------------------------------------------------------------- */

  .pd-parts {
    display: grid;
    grid-template-columns: repeat(var(--count), minmax(52px, 1fr));
    gap: 4px;
    padding: 3px;
    overflow-x: auto;
    border-radius: 14px;
    background: var(--surface-2);
    scrollbar-width: none;
  }

  .pd-part {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    min-width: 0;
    height: 50px;
    padding: 0 2px;
    border: 0;
    border-radius: 11px;
    background: transparent;
    color: var(--ink-2);
  }

  .pd-part.on {
    background: var(--ink);
    color: white;
    box-shadow: 0 2px 8px rgb(0 0 0 / 0.18);
  }

  .pd-big {
    font: 700 18px/1.1 Inter, sans-serif;
  }

  .pd-small {
    max-width: 100%;
    overflow: hidden;
    font: 500 10px/1.3 Inter, sans-serif;
    opacity: 0.75;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* --- the other parts --------------------------------------------------- */

  .pd-others {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .pd-others-label {
    flex: none;
    padding-left: 6px;
    color: var(--ink-2);
    font: 600 13px Inter, sans-serif;
  }

  .pd-seg {
    display: grid;
    flex: 1;
    grid-template-columns: repeat(3, 1fr);
    gap: 3px;
    padding: 3px;
    border-radius: 12px;
    background: var(--surface-2);
  }

  .pd-seg button {
    height: 40px;
    border: 0;
    border-radius: 9px;
    background: transparent;
    color: var(--ink-2);
    font-size: 14px;
    font-weight: 600;
  }

  .pd-seg button.on {
    background: var(--surface);
    color: var(--accent);
    box-shadow: 0 1px 4px rgb(0 0 0 / 0.14);
  }

  .pd-hint {
    margin: 0;
    padding: 2px 6px;
    color: var(--ink-3);
    font: 500 12px Inter, sans-serif;
    text-align: center;
  }

  /* --- playback row ------------------------------------------------------ */

  .pd-transport {
    display: flex;
    gap: 3px;
  }

  .pd-tile {
    display: flex;
    flex: 0 1 52px;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    min-width: 44px;
    height: 52px;
    padding: 0;
    border: 1px solid transparent;
    border-radius: 12px;
    background: transparent;
    color: var(--ink-2);
    font-size: 11px;
    font-weight: 600;
  }

  .pd-tile.on {
    border-color: color-mix(in oklch, var(--accent) 40%, var(--line));
    background: color-mix(in oklch, var(--accent) 12%, var(--surface));
    color: var(--accent);
  }

  .pd-speed {
    flex-basis: 60px;
    min-width: 54px;
    border-color: var(--line);
    background: var(--surface);
  }

  .pd-speed-value {
    font: 700 15px/1.1 'JetBrains Mono', monospace;
  }

  .pd-speed.changed .pd-speed-value {
    color: var(--accent);
  }

  .pd-play {
    display: flex;
    flex: 1 0 100px;
    align-items: center;
    justify-content: center;
    gap: 7px;
    min-width: 0;
    height: 52px;
    padding: 0 8px;
    border: 0;
    border-radius: 14px;
    background: var(--accent);
    color: white;
    box-shadow: 0 3px 10px color-mix(in oklch, var(--accent) 30%, transparent);
  }

  .pd-play.playing {
    background: var(--ink);
  }

  .pd-play-text {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    min-width: 0;
    font: 700 16px/1.15 Inter, sans-serif;
  }

  .pd-play-from {
    max-width: 100%;
    overflow: hidden;
    font-size: 11px;
    font-weight: 500;
    opacity: 0.85;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* --- sheets above the controls ----------------------------------------- */

  .pd-sheet {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px;
    border: 1px solid var(--line);
    border-radius: 14px;
    background: var(--surface);
  }

  .pd-sheet-head {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .pd-sheet-title {
    color: var(--ink);
    font: 700 15px Inter, sans-serif;
  }

  .pd-sheet-value {
    min-width: 0;
    overflow: hidden;
    color: var(--ink-3);
    font: 600 12px 'JetBrains Mono', monospace;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .pd-grow {
    flex: 1;
  }

  .pd-done {
    flex: none;
    height: 44px;
    padding: 0 12px;
    border: 0;
    border-radius: 10px;
    background: var(--surface-2);
    color: var(--ink);
    font-size: 14px;
    font-weight: 600;
  }

  .pd-stepper {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .pd-speed-now {
    display: flex;
    flex: 1;
    flex-direction: column;
    align-items: center;
    min-width: 0;
  }

  .pd-step {
    display: flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 52px;
    height: 46px;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--surface);
    color: var(--ink);
    font-size: 15px;
    font-weight: 600;
  }

  .pd-step:disabled {
    opacity: 0.4;
  }

  .pd-speeds {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .pd-one-row {
    flex-wrap: nowrap;
  }

  .pd-one-row .pd-choice {
    flex: 1 1 0;
    min-width: 0;
    padding: 0;
  }

  .pd-choice {
    display: inline-flex;
    flex: 1 0 auto;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-width: 58px;
    height: 44px;
    padding: 0 10px;
    border: 1px solid var(--line);
    border-radius: 999px;
    background: var(--surface);
    color: var(--ink-2);
    font-size: 14px;
    font-weight: 600;
  }

  .pd-choice.on {
    border-color: var(--ink);
    background: var(--ink);
    color: white;
  }

  .pd-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(72px, 1fr));
    gap: 6px;
  }

  .pd-grid .pd-choice {
    min-width: 0;
    padding: 0 6px;
  }

  .pd-choice:disabled {
    opacity: 0.45;
  }

  .pd-shows.on {
    border-color: color-mix(in oklch, var(--accent) 35%, var(--line));
    background: color-mix(in oklch, var(--accent) 9%, var(--surface));
    color: var(--ink);
  }

  .pd-shows:not(.on) {
    border-style: dashed;
    color: var(--ink-3);
    text-decoration: line-through;
  }

</style>
