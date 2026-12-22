<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { locateNote } from '$lib/editor';
  import { notePitchLabel, staffLabel, type Duration } from '$lib/music';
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
  import Repeat from '@lucide/svelte/icons/repeat';

  interface Props {
    compact?: boolean;
  }

  let { compact = false }: Props = $props();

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
  const status = $derived.by(() => {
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

<div class="palette" class:compact role="toolbar" aria-label="Note input">
  <div class="group durations">
    {#each DURATIONS as duration (duration.value)}
      <button
        class="tool"
        class:on={app.selectedDuration === duration.value}
        onclick={() => app.run({ kind: 'duration', duration: duration.value })}
        title={`${duration.label} (${duration.key})`}
        aria-label={duration.label}
        aria-pressed={app.selectedDuration === duration.value}
      ><NoteIcon kind={duration.value} /></button>
    {/each}
    <button class="tool" class:on={app.isDotted} onclick={() => app.run({ kind: 'dot' })} title="Dot (.)" aria-label="Dotted" aria-pressed={app.isDotted}>
      <NoteIcon kind="dot" />
    </button>
    <button class="tool" class:on={app.isTriplet} onclick={() => app.run({ kind: 'triplet' })} title="Triplet (Ctrl+3)" aria-label="Triplet" aria-pressed={app.isTriplet}>
      <NoteIcon kind="triplet" />
    </button>
  </div>

  <div class="group">
    <button class="tool" onclick={() => app.run({ kind: 'rest' })} title="Rest (0)" aria-label="Enter rest">
      <NoteIcon kind="rest" />
    </button>
    <button class="tool" class:on={!!focusNote?.tie} onclick={() => app.run({ kind: 'tie' })} disabled={!hasFocusPitch} title="Tie (+)" aria-label="Tie">
      <NoteIcon kind="tie" />
    </button>
    <button class="tool" class:on={focusNote?.accidental === '#'} onclick={() => { app.run({ kind: 'accidental', accidental: '#' }); }} disabled={!hasFocusPitch} title="Sharp (#)" aria-label="Sharp"><NoteIcon kind="sharp" /></button>
    <button class="tool" class:on={focusNote?.accidental === 'b'} onclick={() => { app.run({ kind: 'accidental', accidental: 'b' }); }} disabled={!hasFocusPitch} title="Flat (-)" aria-label="Flat"><NoteIcon kind="flat" /></button>
    <button class="tool" class:on={focusNote?.accidental === 'n'} onclick={() => { app.run({ kind: 'accidental', accidental: 'n' }); }} disabled={!hasFocusPitch} title="Natural (=)" aria-label="Natural"><NoteIcon kind="natural" /></button>
    {#if !app.currentSheet.timeSignature}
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
    <button class="tool wide" class:on={app.chordMode} onclick={() => { app.run({ kind: 'chordMode' }); }} title="Chord: new notes stack on the last one (or Shift + letter)" aria-pressed={app.chordMode}>
      <Layers size={16} /><span>Chord</span>
    </button>
    <div class="segmented" role="group" aria-label="Voice">
      <button class:on={app.selectedVoice === 1} onclick={() => app.run({ kind: 'voice', voice: 1 })} title="Voice 1 (stems up when two voices share a staff)">V1</button>
      <button class:on={app.selectedVoice === 2} class="v2" onclick={() => app.run({ kind: 'voice', voice: 2 })} title="Voice 2 (stems down)">V2</button>
    </div>
    <button class="tool wide" class:on={app.inputMode} onclick={() => { app.toggleInputMode(); }} title="Tap on the staff to place notes (N)" aria-pressed={app.inputMode}>
      <Pencil size={16} /><span>Tap notes</span>
    </button>
    <button class="tool wide" class:on={app.lyricEditing} onclick={() => app.startLyrics()} title="Type lyrics (Ctrl+L)">
      <TypeIcon size={16} /><span>Lyrics</span>
    </button>
  </div>

  {#if app.measureSelected && !compact}
    <div class="group measure-tools">
      <button class="tool" onclick={() => void app.copyMeasureToClipboard()} title="Copy measure (Ctrl+C)" aria-label="Copy measure"><Copy size={16} /></button>
      <button class="tool" onclick={() => void app.pasteMeasureFromClipboard()} title="Paste measure (Ctrl+V)" aria-label="Paste measure"><ClipboardPaste size={16} /></button>
      <button class="tool" onclick={() => app.insertMeasureAt(app.cursorMeasureIndex)} title="Insert a measure before (Insert)" aria-label="Insert measure"><Plus size={16} /></button>
      <button class="tool" onclick={() => app.toggleRepeat('end')} title="Repeat sign at the end of this measure" aria-label="Toggle repeat"><Repeat size={16} /></button>
      <button class="tool danger" onclick={() => app.deleteMeasureAt(app.cursorMeasureIndex)} title="Delete this measure in all parts (Ctrl+Del)" aria-label="Delete measure"><Trash2 size={16} /></button>
    </div>
  {/if}

  <div class="pal-status" aria-live="polite">{status}</div>
</div>

{#if app.measureSelected && compact}
  <div class="palette compact measure-row" role="toolbar" aria-label="Measure">
    <span class="row-label">Measure {app.cursorMeasureIndex + 1}</span>
    <button class="tool" onclick={() => void app.copyMeasureToClipboard()} aria-label="Copy measure"><Copy size={16} /></button>
    <button class="tool" onclick={() => void app.pasteMeasureFromClipboard()} aria-label="Paste measure"><ClipboardPaste size={16} /></button>
    <button class="tool" onclick={() => app.insertMeasureAt(app.cursorMeasureIndex)} aria-label="Insert measure before"><Plus size={16} /></button>
    <button class="tool" onclick={() => app.toggleRepeat('end')} aria-label="Toggle repeat"><Repeat size={16} /></button>
    <button class="tool danger" onclick={() => app.deleteMeasureAt(app.cursorMeasureIndex)} aria-label="Delete measure"><Trash2 size={16} /></button>
  </div>
{/if}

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

  .row-label {
    flex: none;
    color: var(--ink-3);
    font: 600 11px Inter, sans-serif;
  }

  @media (pointer: coarse) {
    .tool {
      min-width: 40px;
      height: 40px;
    }

    .segmented {
      height: 36px;
    }
  }
</style>
