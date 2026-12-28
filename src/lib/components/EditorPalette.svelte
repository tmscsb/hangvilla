<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { locateNote } from '$lib/editor';
  import { notePitchLabel, staffLabel, timeAt, type Duration } from '$lib/music';
  import NoteIcon from './NoteIcon.svelte';
  import ArrowUp from '@lucide/svelte/icons/arrow-up';
  import ArrowDown from '@lucide/svelte/icons/arrow-down';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import Delete from '@lucide/svelte/icons/delete';
  import Pencil from '@lucide/svelte/icons/pencil';
  import TypeIcon from '@lucide/svelte/icons/type';
  import Layers from '@lucide/svelte/icons/layers';
  import Plus from '@lucide/svelte/icons/plus';
  import Copy from '@lucide/svelte/icons/copy';
  import ClipboardPaste from '@lucide/svelte/icons/clipboard-paste';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import Scissors from '@lucide/svelte/icons/scissors';
  import Eraser from '@lucide/svelte/icons/eraser';
  import BoxSelect from '@lucide/svelte/icons/box-select';
  import X from '@lucide/svelte/icons/x';

  interface Props {
    compact?: boolean;
    /** Hardly any height: only the row that goes with what is open. */
    low?: boolean;
  }

  let { compact = false, low = false }: Props = $props();

  const DURATIONS: Array<{ value: Duration; label: string; key: string }> = [
    { value: '1', label: 'Whole', key: '7' },
    { value: '2', label: 'Half', key: '6' },
    { value: '4', label: 'Quarter', key: '5' },
    { value: '8', label: 'Eighth', key: '4' },
    { value: '16', label: 'Sixteenth', key: '3' },
  ];

  const focus = $derived(locateNote(app.currentSheet, app.focusNoteId));
  const focusNote = $derived(focus?.note ?? null);
  const hasFocusPitch = $derived(!!focusNote && !focusNote.isRest);
  /** The row for what is selected: always for bars; for one note only while more is being selected. */
  const showSelection = $derived(!app.lyricEditing && (app.measureSelected || app.selecting || !!app.selectedRun));
  const canCopy = $derived(app.measureSelected || !!app.selectedNoteId);
  const selectionLabel = $derived.by(() => {
    const run = app.selectedRun;
    if (run) return `${run.groups.length} notes`;
    const bars = app.selectedBars;
    if (bars) {
      const staves = bars.bottomStaff - bars.topStaff + 1;
      return `${bars.from === bars.to ? `Bar ${bars.from + 1}` : `Bars ${bars.from + 1}–${bars.to + 1}`}${staves > 1 ? ` · ${staves} staves` : ''}`;
    }
    return app.selectedNoteId ? 'Tap the last one' : 'Tap the first one';
  });
  const status = $derived.by(() => {
    if (app.selectedRun || (app.selectedBars && app.cursor.barRangeEnd) || app.selecting) return selectionLabel;
    const sheet = app.currentSheet;
    const staffIndex = sheet.staves.findIndex(staff => staff.id === app.activeStaffId);
    const staff = sheet.staves[staffIndex];
    const part = staff ? staffLabel(staff, staffIndex) : '—';
    if (app.selectedNoteId && focusNote) {
      const what = focusNote.isRest ? 'Rest' : notePitchLabel(focusNote);
      return `${what} · ${part} · m.${(focus?.measureIndex ?? 0) + 1}`;
    }
    if (app.measureSelected) return `${part} · measure ${app.cursorMeasureIndex + 1} selected`;
    return `${part} · m.${app.cursorMeasureIndex + 1}${app.selectedVoice === 2 ? ' · voice 2' : ''}`;
  });

</script>

{#if !(low && app.marksOpen)}
<div class={['palette', { compact }]} role="toolbar" aria-label="Note input">
  <div class="group durations">
    {#each DURATIONS as duration (duration.value)}
      <button
        class={['tool', { on: app.selectedDuration === duration.value }]}
        onclick={() => app.run({ kind: 'duration', duration: duration.value })}
        title={`${duration.label} (${duration.key})`}
        aria-label={duration.label}
        aria-pressed={app.selectedDuration === duration.value}
      ><NoteIcon kind={duration.value} /></button>
    {/each}
    <button class={['tool', { on: app.isDotted }]} onclick={() => app.run({ kind: 'dot' })} title="Dot (.)" aria-label="Dotted" aria-pressed={app.isDotted}>
      <NoteIcon kind="dot" />
    </button>
    <button class={['tool', { on: app.isTriplet }]} onclick={() => app.run({ kind: 'triplet' })} title="Triplet (Ctrl+3)" aria-label="Triplet" aria-pressed={app.isTriplet}>
      <NoteIcon kind="triplet" />
    </button>
  </div>

  <div class="group">
    <button class="tool" onclick={() => app.run({ kind: 'rest' })} title="Rest (0)" aria-label="Enter rest">
      <NoteIcon kind="rest" />
    </button>
    <button class={['tool', { on: !!focusNote?.tie }]} onclick={() => app.run({ kind: 'tie' })} disabled={!hasFocusPitch} title="Tie (+)" aria-label="Tie">
      <NoteIcon kind="tie" />
    </button>
    <button class={['tool', { on: focusNote?.accidental === '#' }]} onclick={() => { app.run({ kind: 'accidental', accidental: '#' }); }} disabled={!hasFocusPitch} title="Sharp (#)" aria-label="Sharp"><NoteIcon kind="sharp" /></button>
    <button class={['tool', { on: focusNote?.accidental === 'b' }]} onclick={() => { app.run({ kind: 'accidental', accidental: 'b' }); }} disabled={!hasFocusPitch} title="Flat (-)" aria-label="Flat"><NoteIcon kind="flat" /></button>
    <button class={['tool', { on: focusNote?.accidental === 'n' }]} onclick={() => { app.run({ kind: 'accidental', accidental: 'n' }); }} disabled={!hasFocusPitch} title="Natural (=)" aria-label="Natural"><NoteIcon kind="natural" /></button>
    {#if !timeAt(app.currentSheet, focus?.measureIndex ?? app.cursorMeasureIndex)}
      <button class="tool wide" onclick={() => app.run({ kind: 'barline' })} title="End the measure here (|)"><span>Bar line</span></button>
    {/if}
  </div>

  <div class="group">
    <button class="tool" onclick={() => { app.run({ kind: 'transpose', semitones: 1 }); }} disabled={!hasFocusPitch} title="Up a semitone (↑)" aria-label="Pitch up"><ArrowUp size={17} /></button>
    <button class="tool" onclick={() => { app.run({ kind: 'transpose', semitones: -1 }); }} disabled={!hasFocusPitch} title="Down a semitone (↓)" aria-label="Pitch down"><ArrowDown size={17} /></button>
    <button class="tool" onclick={() => { app.run({ kind: 'move', direction: -1 }); }} title="Previous note (←)" aria-label="Previous note"><ArrowLeft size={17} /></button>
    <button class="tool" onclick={() => { app.run({ kind: 'move', direction: 1 }); }} title="Next note (→)" aria-label="Next note"><ArrowRight size={17} /></button>
    <button class="tool" onclick={() => app.run({ kind: 'backspace' })} title="Delete (Del / Backspace)" aria-label="Delete note"><Delete size={17} /></button>
  </div>

  <div class="group">
    <button class={['tool wide', { on: app.chordMode }]} onclick={() => { app.run({ kind: 'chordMode' }); }} title="Chord: new notes stack on the last one (or Shift + letter)" aria-pressed={app.chordMode}>
      <Layers size={16} /><span>Chord</span>
    </button>
    <div class="segmented" role="group" aria-label="Voice">
      <button class={{ on: app.selectedVoice === 1 }} onclick={() => app.run({ kind: 'voice', voice: 1 })} title="Voice 1 (stems up when two voices share a staff)">V1</button>
      <button class={['v2', { on: app.selectedVoice === 2 }]} onclick={() => app.run({ kind: 'voice', voice: 2 })} title="Voice 2 (stems down)">V2</button>
    </div>
    <button class={['tool wide', { on: app.inputMode }]} onclick={() => { app.toggleInputMode(); }} title="Tap on the staff to place notes (N)" aria-pressed={app.inputMode}>
      <Pencil size={16} /><span>Tap notes</span>
    </button>
    <button class={['tool wide', { on: app.lyricEditing }]} onclick={() => app.startLyrics()} title="Type lyrics (Ctrl+L)">
      <TypeIcon size={16} /><span>Lyrics</span>
    </button>
  </div>

  {#if !compact}
    <div class="group">
      <button class={['tool wide', { on: app.selecting }]} aria-pressed={app.selecting} onclick={() => app.setSelecting(!app.selecting)} title="Tap another note or bar to select everything up to it (Shift+click, Shift+arrows)">
        <BoxSelect size={16} /><span>Select more</span>
      </button>
      <button class={['tool wide', { on: app.marksOpen }]} aria-pressed={app.marksOpen} onclick={() => app.setMarksOpen(!app.marksOpen)} title="Dynamics, slurs, fermatas, words, repeats, endings, and another key, time or tempo from a bar on (M)">
        <NoteIcon kind="mf" size={18} /><span>Marks</span>
      </button>
    </div>
    {#if showSelection}
      <div class="group">{@render selectionTools()}</div>
    {/if}
  {/if}

  <div class="pal-status" aria-live="polite">{status}</div>
</div>
{/if}

{#if showSelection && compact}
  <div class="palette compact measure-row" role="toolbar" aria-label="Selection">
    <span class="row-label">{selectionLabel}</span>
    {@render selectionTools()}
  </div>
{/if}

{#snippet selectionTools()}
  <button class="tool" disabled={!canCopy} onclick={() => void app.copyToClipboard()} title="Copy (Ctrl+C)" aria-label="Copy"><Copy size={16} /></button>
  <button class="tool" disabled={!canCopy} onclick={() => void app.cutToClipboard()} title="Cut (Ctrl+X)" aria-label="Cut"><Scissors size={16} /></button>
  <button class="tool" disabled={!canCopy} onclick={() => void app.pasteFromClipboard()} title="Paste (Ctrl+V)" aria-label="Paste"><ClipboardPaste size={16} /></button>
  {#if app.measureSelected}
    <button class="tool" onclick={() => app.insertMeasureAt(app.barsInHand.from)} title="Insert a measure before (Insert)" aria-label="Insert measure before"><Plus size={16} /></button>
    <button class="tool" onclick={() => app.run({ kind: 'delete' })} title="Empty these measures (Del)" aria-label="Empty the selected measures"><Eraser size={16} /></button>
    <button class="tool danger" onclick={() => app.deleteBars()} title="Delete these measures in all parts (Ctrl+Del)" aria-label="Delete the selected measures in all parts"><Trash2 size={16} /></button>
  {/if}
  <button class="tool" onclick={() => app.clearSelection()} title="Clear the selection (Esc)" aria-label="Clear the selection"><X size={16} /></button>
{/snippet}

<style>
  .palette {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
    padding: 6px 10px;
  }

  .palette.compact {
    flex-wrap: nowrap;
    gap: 6px;
    overflow-x: auto;
    padding: 6px 8px;
    scrollbar-width: none;
  }

  .palette.compact::-webkit-scrollbar {
    display: none;
  }

  .group {
    display: flex;
    flex: none;
    align-items: center;
    gap: 2px;
    padding: 2px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--surface);
  }

  .tool {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-width: 34px;
    height: 34px;
    padding: 0 6px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--ink-2);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }

  .tool:hover:not(:disabled) {
    background: var(--surface-2);
    color: var(--ink);
  }

  .tool.on {
    background: var(--accent);
    color: white;
  }

  .tool:disabled {
    opacity: 0.32;
    cursor: default;
  }

  .tool.danger:hover {
    color: #b91c1c;
  }

  .segmented {
    display: flex;
    height: 30px;
    margin: 0 2px;
    overflow: hidden;
    border: 1px solid var(--line);
    border-radius: 7px;
  }

  .segmented button {
    min-width: 32px;
    border: 0;
    background: transparent;
    color: var(--ink-3);
    font: 700 11px Inter, sans-serif;
    cursor: pointer;
  }

  .segmented button.on {
    background: var(--ink);
    color: white;
  }

  .segmented button.v2.on {
    background: #7c3aed;
  }

  .pal-status {
    flex: 1 1 140px;
    min-width: 0;
    overflow: hidden;
    color: var(--ink-3);
    font: 500 11px 'JetBrains Mono', monospace;
    text-align: right;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .compact .pal-status {
    flex: none;
    padding-right: 6px;
    text-align: left;
  }

  .measure-row {
    border-top: 1px dashed var(--line);
  }

  /* All of it fits on a phone: the label takes two lines before a button is pushed off. */
  .palette.measure-row {
    gap: 2px;
  }

  .measure-row .tool {
    flex: 0 1 46px;
    min-width: 36px;
    padding: 0;
  }

  .row-label {
    flex: 1 1 0;
    min-width: 60px;
    color: var(--ink-3);
    font: 600 11px/1.25 Inter, sans-serif;
  }

  @media (pointer: coarse) {
    .tool {
      min-width: 40px;
      height: 40px;
    }

    .segmented {
      height: 40px;
    }

    .segmented button {
      min-width: 40px;
      font-size: 13px;
    }

    .measure-row .tool {
      min-width: 36px;
    }

    .row-label,
    .pal-status {
      font-size: 12px;
    }
  }
</style>
