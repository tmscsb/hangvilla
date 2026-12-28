<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { bpmRange, factorForBpm, nudgedBpm, practiceBpm } from '$lib/practice-speed';
  import type { OthersLevel } from '$lib/parts';
  import { setPracticeSpeed, startPlayback, stopPlayback } from '$lib/playback';
  import { focusTargets, partKey, sameFocus, scoreParts } from '$lib/parts';
  import { tempoAt, verseCount } from '$lib/music';
  import Eye from '@lucide/svelte/icons/eye';
  import EyeOff from '@lucide/svelte/icons/eye-off';
  import Play from '@lucide/svelte/icons/play';
  import Square from '@lucide/svelte/icons/square';
  import SkipBack from '@lucide/svelte/icons/skip-back';
  import Repeat from '@lucide/svelte/icons/repeat';
  import Metronome from '@lucide/svelte/icons/metronome';
  import Minus from '@lucide/svelte/icons/minus';
  import Plus from '@lucide/svelte/icons/plus';

  interface Props {
    compact?: boolean;
    /** At the bottom of the screen (reading on a phone): what opens, opens upwards, towards the score. */
    bottom?: boolean;
  }

  let { compact = false, bottom = false }: Props = $props();

  type Chip = { key: string; label: string; title: string; active: boolean; select: () => void };

  const chips = $derived.by<Chip[]>(() => {
    const focus = app.playbackFocus;
    return focusTargets(app.currentSheet).map(target => {
      const active = sameFocus(target.focus, focus);
      return {
        key: target.key,
        label: compact ? target.shortLabel : target.label,
        title: `Practise ${target.label}`,
        active,
        select: () => app.setPlaybackFocus(active ? 'all' : target.focus),
      };
    });
  });

  /** Reading: parts can be taken off the page for a while (the score is not changed). */
  const parts = $derived(app.mode === 'view' ? scoreParts(app.currentSheet) : []);
  const hidden = $derived(app.hiddenPartKeys);
  const verses = $derived(app.mode === 'view' ? Array.from({ length: verseCount(app.currentSheet) }, (_, index) => index + 1) : []);
  const hiddenVerses = $derived(app.hiddenVerseNumbers);
  const anyHidden = $derived(hidden.length > 0 || hiddenVerses.length > 0);
  const canHide = $derived(parts.length > 1 || verses.length > 1);
  let choosingParts = $state(false);

  /** A phone held upright: speed, loop and click fold behind one button, so nothing runs off the edge. */
  let barWidth = $state(0);
  const narrow = $derived(compact && barWidth > 0 && barWidth < 560);
  let extrasOpen = $state(false);

  const LEVELS: Array<{ value: OthersLevel; label: string }> = [
    { value: 'mute', label: 'Mute' },
    { value: 'soft', label: 'Soft' },
    { value: 'full', label: 'Full' },
  ];

  function play(): void {
    if (app.isPlaying) stopPlayback();
    else void startPlayback(app.cursorMeasureIndex);
  }

  function playFromStart(): void {
    if (app.isPlaying) stopPlayback();
    void startPlayback(0);
  }

  /** The written tempo of the bar being played, or the one playback starts from. */
  const written = $derived(tempoAt(app.currentSheet, app.playingMeasureIndex ?? app.cursorMeasureIndex));
  const bpm = $derived(practiceBpm(written, app.tempoFactor));
  const range = $derived(bpmRange(written));
  const sliderBpm = (event: Event) => Number((event.currentTarget as HTMLInputElement).value);

  function nudge(direction: 1 | -1): void {
    setPracticeSpeed(factorForBpm(written, nudgedBpm(written, bpm, direction)));
  }
</script>

<div class={['bar', { compact, narrow, bottom }]} bind:clientWidth={barWidth} role="toolbar" aria-label="Playback and practice">
  <button class={['play', { playing: app.isPlaying }]} onclick={play} title={app.isPlaying ? 'Stop (Space)' : `Play from measure ${app.cursorMeasureIndex + 1} (Space)`}>
    {#if app.isPlaying}<Square size={15} fill="currentColor" />{:else}<Play size={16} fill="currentColor" />{/if}
    {#if !compact}<span>{app.isPlaying ? 'Stop' : `Play${app.cursorMeasureIndex > 0 ? ` from m.${app.cursorMeasureIndex + 1}` : ''}`}</span>{/if}
  </button>
  <button class="icon" onclick={playFromStart} title="Play from the beginning" aria-label="Play from the beginning"><SkipBack size={16} /></button>

  <div class="sep"></div>

  <div class="chips" role="group" aria-label="Part to practise">
    <button class={['chip', { on: app.playbackFocus === 'all' }]} onclick={() => app.setPlaybackFocus('all')} title="Everyone at full volume">All</button>
    {#each chips as chip (chip.key)}
      <button class={['chip', { on: chip.active }]} onclick={chip.select} title={chip.title}>{chip.label}</button>
    {/each}
  </div>

  {#if app.playbackFocus !== 'all'}
    <div class="chips others" role="group" aria-label="Other parts">
      <span class="muted-label">others</span>
      {#each LEVELS as level (level.value)}
        <button class={['chip small', { on: app.othersLevel === level.value }]} onclick={() => app.setOthersLevel(level.value)}>{level.label}</button>
      {/each}
    </div>
  {/if}

  {#if canHide && !narrow}
    <div class="sep"></div>
    {@render showButton()}
    {#if choosingParts}{@render showChoices()}{/if}
  {/if}

  {#if narrow}
    <button
      class={['pb-speed', { on: extrasOpen, busy: app.loopPlayback || app.metronome || anyHidden }]}
      onclick={() => { extrasOpen = !extrasOpen; }}
      title={canHide ? 'Speed, loop, click and what shows on the page' : 'Speed, loop and click'}
      aria-label={`Speed ${bpm} bpm, loop and click`}
      aria-expanded={extrasOpen}
    ><b>{bpm}</b><span>bpm</span></button>
    {#if extrasOpen}
      <div class="pb-extras" role="group" aria-label="Speed, loop and click">
        <div class="pb-tempo">
          <button class="icon pb-step" onclick={() => nudge(-1)} disabled={bpm <= range.min} aria-label="Slower" title="Slower"><Minus size={18} /></button>
          {@render slider()}
          <button class="icon pb-step" onclick={() => nudge(1)} disabled={bpm >= range.max} aria-label="Faster" title="Faster"><Plus size={18} /></button>
          <span class="bpm">{bpm} bpm</span>
        </div>
        <div class="pb-toggles">
          {@render toggles()}
          {#if canHide}{@render showButton()}{/if}
        </div>
      </div>
      {#if canHide && choosingParts}
        <div class="pb-shows">{@render showChoices()}</div>
      {/if}
    {/if}
  {:else}
    <div class="sep"></div>
    {@render speedControls()}
  {/if}
</div>

{#snippet speedControls()}
  <label class="tempo" title={`Practice speed, written ${Math.round(written)} bpm (double-click: as written)`}>
    {#if !compact}<span class="muted-label">Speed</span>{/if}
    {@render slider()}
    <span class="bpm">{bpm} bpm</span>
  </label>
  {@render toggles()}
{/snippet}

{#snippet slider()}
  <input
    type="range"
    min={range.min}
    max={range.max}
    step="1"
    value={bpm}
    oninput={(event) => { app.setTempoFactor(factorForBpm(written, sliderBpm(event))); }}
    onchange={(event) => { setPracticeSpeed(factorForBpm(written, sliderBpm(event))); }}
    ondblclick={() => setPracticeSpeed(1)}
    aria-label="Practice speed in bpm"
    aria-valuetext={`${bpm} bpm`}
  />
{/snippet}

{#snippet toggles()}
  <button class={['icon', { on: app.loopPlayback, labelled: !compact || narrow }]} onclick={() => { app.setLoopPlayback(!app.loopPlayback); }} title="Play it again and again" aria-label="Loop" aria-pressed={app.loopPlayback}><Repeat size={16} />{#if !compact || narrow}<span>Loop</span>{/if}</button>
  <button class={['icon', { on: app.metronome, labelled: !compact || narrow }]} onclick={() => { app.setMetronome(!app.metronome); }} title="Metronome click" aria-label="Metronome" aria-pressed={app.metronome}><Metronome size={16} />{#if !compact || narrow}<span>Click</span>{/if}</button>
{/snippet}

{#snippet showButton()}
  <button
    class={['icon', { on: anyHidden, labelled: !compact || narrow }]}
    onclick={() => { choosingParts = !choosingParts; }}
    title={anyHidden ? 'Some parts or verses are hidden' : 'Show or hide parts and verses on the page'}
    aria-label="Show or hide parts and verses"
    aria-expanded={choosingParts}
  >{#if anyHidden}<EyeOff size={16} />{:else}<Eye size={16} />{/if}{#if !compact || narrow}<span>Show</span>{/if}</button>
{/snippet}

{#snippet showChoices()}
  {#if parts.length > 1}
    <div class="chips" role="group" aria-label="Parts on the page">
      {#each parts as part (partKey(part))}
        {const shown = $derived(!hidden.includes(partKey(part)))}
        <button
          class={['chip shows', { on: shown }]}
          onclick={() => app.togglePartHidden(partKey(part))}
          title={shown ? `Hide ${part.label}` : `Show ${part.label}`}
          aria-pressed={shown}
        >{compact && !narrow ? part.shortLabel : part.label}</button>
      {/each}
    </div>
  {/if}
  {#if verses.length > 1}
    <div class="chips" role="group" aria-label="Verses on the page">
      <span class="muted-label verse-label">verse</span>
      {#each verses as verse (verse)}
        {const shown = $derived(!hiddenVerses.includes(verse))}
        <button
          class={['chip shows', { on: shown }]}
          onclick={() => app.toggleVerseHidden(verse)}
          ondblclick={() => app.showOnlyVerse(verse)}
          title={`${shown ? 'Hide' : 'Show'} verse ${verse} (double-click: only this verse)`}
          aria-label={`Verse ${verse}`}
          aria-pressed={shown}
        >{verse}</button>
      {/each}
      {#if hiddenVerses.length !== verses.length - 1 || hiddenVerses.includes(1)}
        <button class="chip small" onclick={() => app.showOnlyVerse(1)} title="Only the first verse">1st only</button>
      {/if}
    </div>
  {/if}
  {#if anyHidden}
    <button class="chip small" onclick={() => app.showEverything()}>Show all</button>
  {/if}
{/snippet}

<style>
  .bar {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    padding: 6px 12px;
    overflow-x: auto;
    scrollbar-width: none;
  }

  .bar::-webkit-scrollbar {
    display: none;
  }

  .bar > * {
    flex: none;
  }

  .play {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    height: 34px;
    padding: 0 14px;
    border: 0;
    border-radius: 999px;
    background: var(--accent);
    color: white;
    font: 600 13px Inter, sans-serif;
    cursor: pointer;
    box-shadow: 0 3px 10px color-mix(in oklch, var(--accent) 28%, transparent);
  }

  .compact .play {
    width: 38px;
    height: 38px;
    justify-content: center;
    padding: 0;
  }

  .play.playing {
    background: var(--ink);
  }

  .icon {
    display: grid;
    width: 34px;
    height: 34px;
    place-items: center;
    border: 1px solid transparent;
    border-radius: 8px;
    background: transparent;
    color: var(--ink-2);
    cursor: pointer;
  }

  .icon.labelled {
    display: inline-flex;
    width: auto;
    gap: 6px;
    padding: 0 10px;
    font: 600 12px Inter, sans-serif;
  }

  .icon:hover {
    background: var(--surface-2);
  }

  .icon.on {
    border-color: color-mix(in oklch, var(--accent) 40%, var(--line));
    background: color-mix(in oklch, var(--accent) 10%, var(--surface));
    color: var(--accent);
  }

  .sep {
    width: 1px;
    height: 22px;
    background: var(--line);
  }

  .chips {
    display: flex;
    align-items: center;
    gap: 3px;
  }

  .chip {
    min-width: 32px;
    height: 30px;
    padding: 0 9px;
    border: 1px solid var(--line);
    border-radius: 999px;
    background: var(--surface);
    color: var(--ink-2);
    font: 600 12px Inter, sans-serif;
    cursor: pointer;
  }

  .chip.small {
    min-width: 0;
    height: 26px;
    padding: 0 8px;
    font-size: 11px;
  }

  .chip.on {
    border-color: var(--ink);
    background: var(--ink);
    color: white;
  }

  .chip.shows:not(.on) {
    border-style: dashed;
    color: var(--ink-3);
    text-decoration: line-through;
  }

  .muted-label,
  .bpm {
    color: var(--ink-3);
    font: 600 11px 'JetBrains Mono', monospace;
  }

  .muted-label {
    min-width: 34px;
    text-align: right;
  }

  .others .muted-label,
  .muted-label.verse-label {
    min-width: 0;
    margin-right: 2px;
  }

  .tempo {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .tempo input {
    width: 96px;
    accent-color: var(--accent);
  }

  .compact .tempo input {
    width: 76px;
  }

  /* A phone held upright (see narrow): one row of fingertip-sized buttons, the rest below. */
  .narrow {
    flex-wrap: wrap;
    gap: 5px;
    padding: 5px 8px;
    overflow: visible;
  }

  .narrow > .sep {
    display: none;
  }

  .narrow .play,
  .narrow .icon {
    width: 40px;
    height: 40px;
  }

  .narrow .icon.labelled {
    width: auto;
  }

  .narrow .chip {
    min-width: 36px;
    height: 36px;
    padding: 0 8px;
    font-size: 13px;
  }

  .narrow .chip.small {
    height: 34px;
    padding: 0 12px;
    font-size: 13px;
  }

  .narrow .others {
    order: 2;
    flex: 1 0 100%;
    gap: 4px;
  }

  .narrow .others .muted-label {
    font-size: 12px;
  }

  .pb-speed {
    display: grid;
    min-width: 44px;
    height: 40px;
    margin-left: auto;
    place-content: center;
    padding: 0 4px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--surface);
    color: var(--ink);
    line-height: 1.05;
    cursor: pointer;
  }

  .pb-speed b {
    font: 700 14px 'JetBrains Mono', monospace;
  }

  .pb-speed span {
    color: var(--ink-3);
    font: 600 10px Inter, sans-serif;
  }

  .pb-speed.busy {
    border-color: color-mix(in oklch, var(--accent) 45%, var(--line));
  }

  .pb-speed.on {
    border-color: var(--ink);
    background: var(--ink);
    color: white;
  }

  .pb-speed.on span {
    color: rgb(255 255 255 / 0.7);
  }

  /* Opened from the bpm button: the speed on one line, the switches on the next. */
  .pb-extras {
    display: grid;
    order: 3;
    flex: 1 0 100%;
    gap: 6px;
    padding: 2px 0;
  }

  .pb-tempo,
  .pb-toggles {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .pb-tempo input {
    flex: 1;
    min-width: 0;
    height: 36px;
    accent-color: var(--accent);
  }

  .pb-tempo .bpm {
    min-width: 54px;
    font-size: 12px;
    text-align: right;
  }

  .pb-step {
    border-color: var(--line);
    background: var(--surface);
  }

  .pb-toggles .icon.labelled {
    flex: 1;
    justify-content: center;
    border-color: var(--line);
    font-size: 13px;
  }

  .pb-toggles .icon.labelled.on {
    border-color: color-mix(in oklch, var(--accent) 40%, var(--line));
  }

  .pb-shows {
    display: flex;
    order: 4;
    flex: 1 0 100%;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }

  .pb-shows .chip {
    padding: 0 12px;
  }

  /* At the bottom of the screen, what opens goes up, towards the score; the main row stays put. */
  .bottom .others {
    order: -1;
  }

  .bottom .pb-extras {
    order: -2;
  }

  .bottom .pb-shows {
    order: -3;
  }

  @media (pointer: coarse) {
    .chip {
      height: 34px;
    }

    .icon {
      width: 38px;
      height: 38px;
    }
  }
</style>
