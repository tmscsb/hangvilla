<script lang="ts">
  /**
   * The play bar of a phone held upright, at the bottom in Read and Edit alike: who sings on the
   * first row, playback on the second. Every control has its name on it; the two that open a panel
   * (speed, show) carry a ▴, and the panel floats above the bar with its title and a close button.
   */
  import { app } from '$lib/state.svelte';
  import { bpmChoices, bpmRange, factorForBpm, nudgedBpm, practiceBpm } from '$lib/practice-speed';
  import { playFromBeginning, setPracticeSpeed, startPlayback, stopPlayback } from '$lib/playback';
  import { focusTargets, partKey, sameFocus, scoreParts, type OthersLevel } from '$lib/parts';
  import { barsLabel, tempoAt, verseCount } from '$lib/music';
  import Play from '@lucide/svelte/icons/play';
  import Square from '@lucide/svelte/icons/square';
  import SkipBack from '@lucide/svelte/icons/skip-back';
  import Repeat from '@lucide/svelte/icons/repeat';
  import Metronome from '@lucide/svelte/icons/metronome';
  import Eye from '@lucide/svelte/icons/eye';
  import EyeOff from '@lucide/svelte/icons/eye-off';
  import Minus from '@lucide/svelte/icons/minus';
  import Plus from '@lucide/svelte/icons/plus';
  import X from '@lucide/svelte/icons/x';
  import ChevronUp from '@lucide/svelte/icons/chevron-up';

  interface Props {
    /** Editing on a short screen: only the playback row, the score needs the height. */
    short?: boolean;
  }

  let { short = false }: Props = $props();

  const targets = $derived(focusTargets(app.currentSheet));
  const focused = $derived(app.playbackFocus !== 'all');

  const LEVELS: Array<{ value: OthersLevel; label: string }> = [
    { value: 'mute', label: 'Mute' },
    { value: 'soft', label: 'Soft' },
    { value: 'full', label: 'Full' },
  ];
  const othersLabel = $derived(LEVELS.find(level => level.value === app.othersLevel)?.label ?? 'Soft');

  function nextOthersLevel(): void {
    const index = LEVELS.findIndex(level => level.value === app.othersLevel);
    app.setOthersLevel(LEVELS[(index + 1) % LEVELS.length].value);
  }

  /** Reading: parts and verses can be taken off the page for a while (the score is not changed). */
  const reading = $derived(app.mode === 'view');
  const parts = $derived(scoreParts(app.currentSheet));
  const verses = $derived(Array.from({ length: verseCount(app.currentSheet) }, (_, index) => index + 1));
  const hidden = $derived(app.hiddenPartKeys);
  const hiddenVerses = $derived(app.hiddenVerseNumbers);
  const anyHidden = $derived(hidden.length > 0 || hiddenVerses.length > 0);
  const canHide = $derived(reading && (parts.length > 1 || verses.length > 1));

  /** One panel open above the bar at a time. */
  let panel = $state<'speed' | 'page' | null>(null);
  $effect(() => {
    if (panel === 'page' && !canHide) panel = null;
  });

  function toggle(name: 'speed' | 'page'): void {
    panel = panel === name ? null : name;
  }

  /** The written tempo of the bar being played, or the one playback starts from. */
  const startBar = $derived(barsLabel(app.currentSheet, app.cursorMeasureIndex));
  const written = $derived(tempoAt(app.currentSheet, app.playingMeasureIndex ?? app.cursorMeasureIndex));
  const bpm = $derived(practiceBpm(written, app.tempoFactor));
  const range = $derived(bpmRange(written));
  const choices = $derived(bpmChoices(written));
  const asWritten = $derived(bpm === Math.round(written));

  function setBpm(next: number): void {
    setPracticeSpeed(factorForBpm(written, next));
  }

  const sliderBpm = (event: Event) => Number((event.currentTarget as HTMLInputElement).value);

  function play(): void {
    if (app.isPlaying) stopPlayback();
    else void startPlayback(app.cursorMeasureIndex);
  }

</script>

<section class="ppb" aria-label="Playback and practice">
  {#if panel === 'speed'}
    <div class="ppb-panel" role="group" aria-label="Speed">
      <div class="ppb-panel-head">
        <span class="ppb-panel-title">Speed</span>
        <span class="ppb-panel-note">{asWritten ? 'as written' : `written ${Math.round(written)} bpm`}</span>
        <button class="ppb-close" onclick={() => { panel = null; }} aria-label="Close"><X size={18} /></button>
      </div>
      <div class="ppb-speed-row">
        <button class="ppb-step" onclick={() => setBpm(nudgedBpm(written, bpm, -1))} disabled={bpm <= range.min} aria-label="Slower"><Minus size={18} /></button>
        <input
          type="range"
          min={range.min}
          max={range.max}
          step="1"
          value={bpm}
          oninput={(event) => { app.setTempoFactor(factorForBpm(written, sliderBpm(event))); }}
          onchange={(event) => { setBpm(sliderBpm(event)); }}
          aria-label="Practice speed in bpm"
          aria-valuetext={`${bpm} bpm`}
        />
        <button class="ppb-step" onclick={() => setBpm(nudgedBpm(written, bpm, 1))} disabled={bpm >= range.max} aria-label="Faster"><Plus size={18} /></button>
        <span class="ppb-bpm-now">{bpm} bpm</span>
      </div>
      <div class="ppb-choices" role="group" aria-label="Speed choices">
        {#each choices as choice (choice)}
          <button class={['ppb-choice', { on: bpm === choice }]} onclick={() => setBpm(choice)} aria-pressed={bpm === choice}>{choice}</button>
        {/each}
      </div>
    </div>
  {:else if panel === 'page'}
    <div class="ppb-panel" role="group" aria-label="Show on the page">
      <div class="ppb-panel-head">
        <span class="ppb-panel-title">Show on the page</span>
        <span class="ppb-panel-note">while reading</span>
        <button class="ppb-close" onclick={() => { panel = null; }} aria-label="Close"><X size={18} /></button>
      </div>
      {#if parts.length > 1}
        <div class="ppb-choices" role="group" aria-label="Parts on the page">
          {#each parts as part (partKey(part))}
            {const shown = $derived(!hidden.includes(partKey(part)))}
            <button class={['ppb-choice', 'ppb-shows', { on: shown }]} onclick={() => app.togglePartHidden(partKey(part))} aria-pressed={shown}>{part.label}</button>
          {/each}
        </div>
      {/if}
      {#if verses.length > 1}
        <div class="ppb-choices" role="group" aria-label="Verses on the page">
          {#each verses as verse (verse)}
            {const shown = $derived(!hiddenVerses.includes(verse))}
            <button class={['ppb-choice', 'ppb-shows', { on: shown }]} onclick={() => app.toggleVerseHidden(verse)} aria-pressed={shown}>Verse {verse}</button>
          {/each}
        </div>
      {/if}
      <div class="ppb-choices">
        {#if verses.length > 1}
          <button class="ppb-choice" onclick={() => app.showOnlyVerse(1)}>Only verse 1</button>
        {/if}
        <button class="ppb-choice" onclick={() => app.showEverything()} disabled={!anyHidden}>Show everything</button>
      </div>
    </div>
  {/if}

  {#if !short}
  <div class="ppb-row ppb-parts-row">
    <div class="ppb-parts" role="group" aria-label="Part to practise">
      <button class={{ on: !focused }} onclick={() => app.setPlaybackFocus('all')} aria-pressed={!focused} title="Everyone at full volume">All</button>
      {#each targets as target (target.key)}
        {const active = $derived(sameFocus(target.focus, app.playbackFocus))}
        <button
          class={{ on: active }}
          onclick={() => app.setPlaybackFocus(active ? 'all' : target.focus)}
          aria-pressed={active}
          aria-label={`Practise ${target.label}`}
          title={`Practise ${target.label}`}
        >{target.shortLabel}</button>
      {/each}
    </div>
    {#if focused}
      <button class="ppb-others" onclick={nextOthersLevel} aria-label={`Other parts: ${othersLabel}. Tap to change`} title="How loud the other parts are: tap to change">
        <span class="ppb-others-label">others</span><span class="ppb-others-value">{othersLabel}</span>
      </button>
    {/if}
  </div>

  {/if}
  <div class="ppb-row ppb-transport" role="toolbar" aria-label="Playback">
    <button class="ppb-tile" onclick={playFromBeginning} aria-label="Play from the start">
      <SkipBack size={18} /><span>Start</span>
    </button>
    <button class={['ppb-play', { playing: app.isPlaying }]} onclick={play} title={app.isPlaying ? 'Stop' : `Play from ${startBar}`}>
      {#if app.isPlaying}<Square size={16} fill="currentColor" />{:else}<Play size={18} fill="currentColor" />{/if}
      <span class="ppb-play-name">{app.isPlaying ? 'Stop' : 'Play'}{#if !app.isPlaying && app.cursorMeasureIndex > 0}<small>{startBar}</small>{/if}</span>
    </button>
    <button class={['ppb-tile', { open: panel === 'speed', changed: !asWritten }]} onclick={() => toggle('speed')} aria-expanded={panel === 'speed'} aria-label={`Speed: ${bpm} bpm`}>
      <b class="ppb-tile-value">{bpm}</b><span>bpm <ChevronUp class="ppb-caret" size={12} /></span>
    </button>
    <button class={['ppb-tile', { on: app.loopPlayback }]} onclick={() => app.setLoopPlayback(!app.loopPlayback)} aria-pressed={app.loopPlayback}>
      <Repeat size={18} /><span>Loop</span>
    </button>
    <button class={['ppb-tile', { on: app.metronome }]} onclick={() => app.setMetronome(!app.metronome)} aria-pressed={app.metronome} aria-label="Metronome click">
      <Metronome size={18} /><span>Click</span>
    </button>
    {#if canHide}
      <button class={['ppb-tile', { open: panel === 'page', changed: anyHidden }]} onclick={() => toggle('page')} aria-expanded={panel === 'page'} aria-label="Parts and verses on the page">
        {#if anyHidden}<EyeOff size={18} />{:else}<Eye size={18} />{/if}<span>Show <ChevronUp class="ppb-caret" size={12} /></span>
      </button>
    {/if}
  </div>
</section>

<style>
  .ppb {
    position: relative;
    display: grid;
    gap: 6px;
    padding: 6px 8px calc(6px + env(safe-area-inset-bottom));
    border-top: 1px solid var(--line);
    background: color-mix(in oklch, var(--surface) 92%, var(--bg));
  }

  button {
    font-family: Inter, sans-serif;
    cursor: pointer;
    touch-action: manipulation;
    -webkit-tap-highlight-color: transparent;
  }

  .ppb-row {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  /* Who sings: one segmented control, the part being practised in ink. */
  .ppb-parts {
    display: flex;
    flex: 1;
    min-width: 0;
    height: 40px;
    padding: 3px;
    border-radius: 12px;
    background: var(--surface-2);
  }

  .ppb-parts button {
    flex: 1;
    min-width: 0;
    border: 0;
    border-radius: 9px;
    background: transparent;
    color: var(--ink-2);
    font-size: 14px;
    font-weight: 700;
  }

  .ppb-parts button.on {
    background: var(--ink);
    color: white;
  }

  .ppb-others {
    display: grid;
    flex: none;
    width: 62px;
    height: 40px;
    place-content: center;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--surface);
    color: var(--ink);
    line-height: 1.1;
  }

  .ppb-others-label {
    color: var(--ink-3);
    font-size: 11px;
    font-weight: 500;
  }

  .ppb-others-value {
    font-size: 13px;
    font-weight: 700;
  }

  /* Playback: each tile an icon (or the speed) over its name. */
  .ppb-transport {
    gap: 2px;
  }

  .ppb-tile {
    display: grid;
    flex: 1 1 0;
    min-width: 0;
    height: 44px;
    place-items: center;
    align-content: center;
    gap: 1px;
    border: 1px solid transparent;
    border-radius: 10px;
    background: transparent;
    color: var(--ink-2);
    line-height: 1.1;
  }

  .ppb-tile span {
    display: inline-flex;
    align-items: center;
    gap: 1px;
    font-size: 12px;
    font-weight: 600;
  }

  .ppb-tile-value {
    font: 700 15px/1 'JetBrains Mono', monospace;
    color: var(--ink);
  }

  .ppb-tile.changed .ppb-tile-value {
    color: var(--accent);
  }

  .ppb-tile.on {
    border-color: color-mix(in oklch, var(--accent) 40%, var(--line));
    background: color-mix(in oklch, var(--accent) 10%, var(--surface));
    color: var(--accent);
  }

  .ppb-tile.open {
    border-color: var(--ink-3);
    background: var(--surface);
    color: var(--ink);
  }

  .ppb-tile :global(.ppb-caret) {
    transition: transform 120ms;
  }

  .ppb-tile.open :global(.ppb-caret) {
    transform: rotate(180deg);
  }

  .ppb-play {
    display: inline-flex;
    flex: 1.5 1 0;
    min-width: 0;
    height: 44px;
    align-items: center;
    justify-content: center;
    gap: 6px;
    margin: 0 4px;
    border: 0;
    border-radius: 999px;
    background: var(--accent);
    color: white;
    font-size: 15px;
    font-weight: 700;
    box-shadow: 0 3px 10px color-mix(in oklch, var(--accent) 28%, transparent);
  }

  .ppb-play-name {
    display: grid;
    line-height: 1.1;
    text-align: left;
    white-space: nowrap;
  }

  .ppb-play-name small {
    font-size: 11px;
    font-weight: 600;
  }

  .ppb-play.playing {
    background: var(--ink);
  }

  /* A panel floats above the bar, over the score; the bar itself does not move. */
  .ppb-panel {
    position: absolute;
    right: 8px;
    bottom: calc(100% + 8px);
    left: 8px;
    z-index: 20;
    display: grid;
    gap: 10px;
    padding: 10px 12px 12px;
    border: 1px solid var(--line);
    border-radius: 14px;
    background: var(--surface);
    box-shadow: 0 12px 34px rgb(0 0 0 / 0.18);
  }

  .ppb-panel-head {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .ppb-panel-title {
    color: var(--ink);
    font: 700 15px Inter, sans-serif;
  }

  .ppb-panel-note {
    flex: 1;
    color: var(--ink-3);
    font: 500 13px Inter, sans-serif;
  }

  .ppb-close {
    display: grid;
    width: 40px;
    height: 40px;
    place-items: center;
    margin: -4px -6px -4px 0;
    border: 0;
    border-radius: 10px;
    background: transparent;
    color: var(--ink-2);
  }

  .ppb-speed-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .ppb-speed-row input {
    flex: 1;
    min-width: 0;
    height: 40px;
    accent-color: var(--accent);
  }

  .ppb-step {
    display: grid;
    flex: none;
    width: 44px;
    height: 44px;
    place-items: center;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--surface);
    color: var(--ink);
  }

  .ppb-step:disabled {
    opacity: 0.35;
  }

  .ppb-bpm-now {
    min-width: 58px;
    color: var(--ink);
    font: 700 14px 'JetBrains Mono', monospace;
    text-align: right;
  }

  .ppb-choices {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .ppb-choice {
    flex: 1 0 auto;
    min-width: 44px;
    height: 40px;
    padding: 0 12px;
    border: 1px solid var(--line);
    border-radius: 999px;
    background: var(--surface);
    color: var(--ink-2);
    font-size: 14px;
    font-weight: 600;
  }

  .ppb-choice.on {
    border-color: var(--ink);
    background: var(--ink);
    color: white;
  }

  .ppb-choice:disabled {
    opacity: 0.4;
  }

  .ppb-shows:not(.on) {
    border-style: dashed;
    color: var(--ink-3);
    text-decoration: line-through;
  }
</style>
