<script lang="ts">
  /**
   * The note tools of a phone, all of them in sight. Three rows of the same height whatever is
   * selected, so the score never moves under the finger: what is open (words, marks, keys…), note
   * lengths, and what can be done to the note, or to the bars, in hand. On its side there is
   * hardly any height: the lengths and the note tools share a row.
   */
  import { app } from '$lib/state.svelte';
  import { locateNote } from '$lib/editor';
  import { barsLabel, timeAt, type Duration } from '$lib/music';
  import NoteIcon from './NoteIcon.svelte';
  import ArrowUp from '@lucide/svelte/icons/arrow-up';
  import ArrowDown from '@lucide/svelte/icons/arrow-down';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import BoxSelect from '@lucide/svelte/icons/box-select';
  import ClipboardPaste from '@lucide/svelte/icons/clipboard-paste';
  import Copy from '@lucide/svelte/icons/copy';
  import Delete from '@lucide/svelte/icons/delete';
  import Eraser from '@lucide/svelte/icons/eraser';
  import Layers from '@lucide/svelte/icons/layers';
  import Pencil from '@lucide/svelte/icons/pencil';
  import Piano from '@lucide/svelte/icons/piano';
  import Plus from '@lucide/svelte/icons/plus';
  import Scissors from '@lucide/svelte/icons/scissors';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import TypeIcon from '@lucide/svelte/icons/type';
  import X from '@lucide/svelte/icons/x';

  interface Props {
    /** A phone on its side. */
    low: boolean;
    keysShown: boolean;
    onToggleKeys: () => void;
  }

  let { low, keysShown, onToggleKeys }: Props = $props();

  const DURATIONS: Array<{ value: Duration; label: string }> = [
    { value: '1', label: 'Whole' },
    { value: '2', label: 'Half' },
    { value: '4', label: 'Quarter' },
    { value: '8', label: 'Eighth' },
    { value: '16', label: 'Sixteenth' },
  ];

  const focus = $derived(locateNote(app.currentSheet, app.focusNoteId));
  const focusNote = $derived(focus?.note ?? null);
  const pitched = $derived(!!focusNote && !focusNote.isRest);
  const free = $derived(!timeAt(app.currentSheet, focus?.measureIndex ?? app.cursorMeasureIndex));

  /** Bars or several notes in hand, or being chosen: their tools take the place of the note's. */
  const many = $derived(app.measureSelected || app.selecting || !!app.selectedRun);
  const canCopy = $derived(app.measureSelected || !!app.selectedNoteId);
  const label = $derived.by(() => {
    if (app.selectedRun) return `${app.selectedRun.groups.length} notes`;
    const bars = app.selectedBars;
    if (!bars) return app.selectedNoteId ? 'Tap the last' : 'Tap the first';
    return barsLabel(app.currentSheet, bars.from, bars.to);
  });
</script>

<div class={['phone-tools', { low }]}>
  <div class="pt-row pt-tabs" role="toolbar" aria-label="Editing">
    <button class={{ on: keysShown }} onclick={onToggleKeys} aria-pressed={keysShown} aria-label="Note keys"><Piano size={17} /><span>Keys</span></button>
    <button onclick={() => app.startLyrics()} aria-label="Type the words"><TypeIcon size={17} /><span>Words</span></button>
    <button class={{ on: app.marksOpen }} onclick={() => app.setMarksOpen(!app.marksOpen)} aria-pressed={app.marksOpen} aria-label="Dynamics, slurs, repeats and other marks"><NoteIcon kind="mf" size={17} /><span>Marks</span></button>
    <button class={{ on: app.selecting }} onclick={() => app.setSelecting(!app.selecting)} aria-pressed={app.selecting} aria-label="Select several notes or bars"><BoxSelect size={17} /><span>Select</span></button>
    <button class={{ on: app.inputMode }} onclick={() => app.toggleInputMode()} aria-pressed={app.inputMode} aria-label="Tap on the staff to write notes"><Pencil size={17} /><span>Tap in</span></button>
    <button class={{ on: app.chordMode }} onclick={() => app.run({ kind: 'chordMode' })} aria-pressed={app.chordMode} aria-label="Chord: new notes go on top of the last one"><Layers size={17} /><span>Chord</span></button>
    <button class={{ voice2: app.selectedVoice === 2 }} onclick={() => app.run({ kind: 'voice', voice: app.selectedVoice === 2 ? 1 : 2 })} aria-label={`Voice ${app.selectedVoice} of the staff. Tap to change`}><b>{app.selectedVoice}</b><span>Voice</span></button>
  </div>

  {#if !app.marksOpen}
    <div class="pt-lower">
      <div class="pt-row" role="toolbar" aria-label="Note length">
        {#each DURATIONS as duration (duration.value)}
          {const on = $derived(app.selectedDuration === duration.value)}
          <button class={{ on }} onclick={() => app.run({ kind: 'duration', duration: duration.value })} aria-label={duration.label} aria-pressed={on}><NoteIcon kind={duration.value} /></button>
        {/each}
        <button class={{ on: app.isDotted }} onclick={() => app.run({ kind: 'dot' })} aria-label="Dotted" aria-pressed={app.isDotted}><NoteIcon kind="dot" /></button>
        <button class={{ on: app.isTriplet }} onclick={() => app.run({ kind: 'triplet' })} aria-label="Triplet" aria-pressed={app.isTriplet}><NoteIcon kind="triplet" /></button>
        <button onclick={() => app.run({ kind: 'rest' })} aria-label="Enter rest"><NoteIcon kind="rest" /></button>
        {#if free}
          <button onclick={() => app.run({ kind: 'barline' })} aria-label="End the bar here"><NoteIcon kind="doubleBar" /></button>
        {/if}
      </div>

      {#if many}
        <div class="pt-row pt-selection" role="toolbar" aria-label="Selection">
          <span class="pt-label" aria-live="polite">{label}</span>
          <button disabled={!canCopy} onclick={() => void app.copyToClipboard()} aria-label="Copy"><Copy size={18} /></button>
          <button disabled={!canCopy} onclick={() => void app.cutToClipboard()} aria-label="Cut"><Scissors size={18} /></button>
          <button disabled={!canCopy} onclick={() => void app.pasteFromClipboard()} aria-label="Paste"><ClipboardPaste size={18} /></button>
          {#if app.measureSelected}
            <button onclick={() => app.insertMeasureAt(app.barsInHand.from)} aria-label="Insert a bar before"><Plus size={18} /></button>
            <button onclick={() => app.run({ kind: 'delete' })} aria-label="Empty the selected bars"><Eraser size={18} /></button>
            <button class="danger" onclick={() => app.deleteBars()} aria-label="Delete the selected bars in all parts"><Trash2 size={18} /></button>
          {:else}
            <button disabled={!pitched} onclick={() => app.run({ kind: 'transpose', semitones: 1 })} aria-label="Pitch up"><ArrowUp size={18} /></button>
            <button disabled={!pitched} onclick={() => app.run({ kind: 'transpose', semitones: -1 })} aria-label="Pitch down"><ArrowDown size={18} /></button>
            <button disabled={!canCopy} onclick={() => app.run({ kind: 'delete' })} aria-label="Delete the selected notes"><Delete size={18} /></button>
          {/if}
          <button onclick={() => { app.setSelecting(false); app.clearSelection(); }} aria-label="Clear the selection"><X size={18} /></button>
        </div>
      {:else}
        <div class="pt-row" role="toolbar" aria-label="The note">
          <button disabled={!pitched} onclick={() => app.run({ kind: 'transpose', semitones: 1 })} aria-label="Pitch up"><ArrowUp size={18} /></button>
          <button disabled={!pitched} onclick={() => app.run({ kind: 'transpose', semitones: -1 })} aria-label="Pitch down"><ArrowDown size={18} /></button>
          <button class={{ on: focusNote?.accidental === '#' }} disabled={!pitched} onclick={() => app.run({ kind: 'accidental', accidental: '#' })} aria-label="Sharp"><NoteIcon kind="sharp" /></button>
          <button class={{ on: focusNote?.accidental === 'b' }} disabled={!pitched} onclick={() => app.run({ kind: 'accidental', accidental: 'b' })} aria-label="Flat"><NoteIcon kind="flat" /></button>
          <button class={{ on: focusNote?.accidental === 'n' }} disabled={!pitched} onclick={() => app.run({ kind: 'accidental', accidental: 'n' })} aria-label="Natural"><NoteIcon kind="natural" /></button>
          <button class={{ on: !!focusNote?.tie }} disabled={!pitched} onclick={() => app.run({ kind: 'tie' })} aria-label="Tie"><NoteIcon kind="tie" /></button>
          <button onclick={() => app.run({ kind: 'move', direction: -1 })} aria-label="Previous note"><ArrowLeft size={18} /></button>
          <button onclick={() => app.run({ kind: 'move', direction: 1 })} aria-label="Next note"><ArrowRight size={18} /></button>
          <button onclick={() => app.run({ kind: 'backspace' })} aria-label="Delete note"><Delete size={18} /></button>
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .phone-tools {
    display: grid;
    gap: 4px;
    padding: 4px 6px;
  }

  .pt-lower {
    display: grid;
    gap: 4px;
    min-width: 0;
  }

  .pt-row {
    display: flex;
    gap: 3px;
    min-width: 0;
  }

  button {
    display: grid;
    flex: 1 1 0;
    min-width: 0;
    height: 40px;
    place-items: center;
    align-content: center;
    padding: 0;
    border: 1px solid var(--line);
    border-radius: 9px;
    background: var(--surface);
    color: var(--ink);
    touch-action: manipulation;
    -webkit-tap-highlight-color: transparent;
  }

  button:active:not(:disabled) {
    background: var(--surface-2);
  }

  button:disabled {
    color: color-mix(in oklch, var(--ink-3) 55%, transparent);
  }

  button.on {
    border-color: var(--accent);
    background: var(--accent);
    color: white;
  }

  button.danger {
    color: #b91c1c;
  }

  /* What is open: a sign over its name, like the play bar's. */
  .pt-tabs button {
    gap: 1px;
    height: 42px;
    border-color: transparent;
    background: transparent;
    color: var(--ink-2);
    font: 600 11.5px/1.1 Inter, sans-serif;
  }

  .pt-tabs button.on {
    border-color: color-mix(in oklch, var(--accent) 40%, var(--line));
    background: color-mix(in oklch, var(--accent) 10%, var(--surface));
    color: var(--accent);
  }

  .pt-tabs b {
    font: 700 15px/17px 'JetBrains Mono', monospace;
  }

  .pt-tabs button.voice2 {
    color: #7c3aed;
  }

  .pt-selection {
    align-items: center;
  }

  .pt-label::first-letter {
    text-transform: uppercase;
  }

  .pt-label {
    display: block;
    flex: 1.7 1 0;
    min-width: 0;
    color: var(--ink-2);
    font: 600 12.5px/1.15 Inter, sans-serif;
  }

  .low {
    gap: 3px;
    padding: 2px 6px 3px;
  }

  .low .pt-lower {
    grid-template-columns: minmax(0, 8fr) minmax(0, 9fr);
    gap: 8px;
  }

  .low button {
    height: 38px;
  }

  .low .pt-tabs button {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 34px;
  }
</style>
