<script lang="ts">
  import type { ChoirVoice, Sheet, Staff } from '$lib/music';
  import { CHOIR_VOICES, CHOIR_VOICE_LABELS, noteToMidiInKey } from '$lib/music';
  import { app } from '$lib/state.svelte';
  import { playMidi } from '$lib/audio';
  import OsmdStaffRenderer from '$lib/components/OsmdStaffRenderer.svelte';
  import LinkedStavesRenderer from '$lib/components/LinkedStavesRenderer.svelte';
  import Trash from '@lucide/svelte/icons/trash';
  import ArrowUp from '@lucide/svelte/icons/arrow-up';
  import ArrowDown from '@lucide/svelte/icons/arrow-down';
  import Volume2 from '@lucide/svelte/icons/volume-2';
  import Scissors from '@lucide/svelte/icons/scissors';
  import Rows2 from '@lucide/svelte/icons/rows-2';

  type StaffScrollAction = (
    node: HTMLDivElement,
    staffId: string
  ) => { update?: (staffId: string) => void; destroy?: () => void } | void;

  interface Props {
    staff: Staff;
    sheet: Sheet;
    staffCount: number;
    hasNextStaff: boolean;
    connToPrev: boolean;
    connToNext: boolean;
    linkedStaves?: Staff[];
    registerStaffScroll: StaffScrollAction;
    onStaffScroll: (staffId: string) => void;
  }

  let {
    staff,
    sheet,
    staffCount,
    hasNextStaff,
    connToPrev,
    connToNext,
    linkedStaves = [],
    registerStaffScroll,
    onStaffScroll,
  }: Props = $props();

  const inGroup = $derived(!!staff.groupId);
  const playSelected = $derived(app.playbackMode === 'selected' && app.resolvePlaybackStaffIds().includes(staff.id));
  const staffIndex = $derived(sheet.staves.findIndex(s => s.id === staff.id));
  const hasV2 = $derived(!!staff.voice2Clef || staff.measures.some(m => m.notes.some(n => n.voice === 2)));
  const voice1Label = $derived(staff.choirVoice ? CHOIR_VOICE_LABELS[staff.choirVoice] : 'Voice 1');
  const voice2Label = $derived(staff.voice2ChoirVoice ? CHOIR_VOICE_LABELS[staff.voice2ChoirVoice] : 'Voice 2');

  function selectStaff(): void {
    app.activeStaffId = staff.id;
    app.selectedNoteId = null;
    app.selectedMeasureId = null;
    app.selectedMeasureExplicit = false;
  }

  function selectNote(staffId: string, measureId: string, noteId: string): void {
    app.selectNote(staffId, measureId, noteId);
    const note = staff.measures.find(m => m.id === measureId)?.notes.find(n => n.id === noteId);
    if (note && !note.isRest) {
      playMidi(noteToMidiInKey(note.noteName, note.accidental, note.octave, sheet.keySignature));
    }
  }
</script>

<section
  class="staff-card fade-in max-[720px]:rounded-md"
  class:active={app.activeStaffId === staff.id}
  class:grouped={inGroup}
  class:group-first={inGroup && !connToPrev}
  class:group-last={inGroup && !connToNext}
  class:linked-system={linkedStaves.length > 1}
  style="margin-bottom: {hasNextStaff ? '0' : '8px'};"
>
  <header class="staff-identity">
    <label class="staff-role-select">
      <span class="voice-swatch" data-voice={staff.choirVoice ?? 'custom'}></span>
      <select
        aria-label="Choir voice"
        value={staff.choirVoice ?? ''}
        onchange={(event) => app.setStaffVoice(
          staff.id,
          (event.currentTarget.value || undefined) as ChoirVoice | undefined,
        )}
      >
        <option value="">Unassigned</option>
        {#each CHOIR_VOICES as voice}
          <option value={voice}>{CHOIR_VOICE_LABELS[voice]}</option>
        {/each}
      </select>
    </label>
    <span class="staff-clef-label">{staff.clef === 'bass' ? 'Bass clef' : 'Treble clef'}</span>
    {#if hasV2}
      <span class="voice-pair-separator">+</span>
      <span class="voice-pair-name">
        <span class="voice-swatch" data-voice={staff.voice2ChoirVoice ?? 'custom'}></span>
        {voice2Label}
      </span>
      <div class="voice-lane-switch" aria-label="Active notation voice">
        <button
          class:active={app.activeStaffId === staff.id && app.selectedVoice === 1}
          onclick={(event) => { event.stopPropagation(); app.activeStaffId = staff.id; app.setSelectedVoice(1); }}
          title={`Edit ${voice1Label} as Voice 1`}
        >V1</button>
        <button
          class:active={app.activeStaffId === staff.id && app.selectedVoice === 2}
          onclick={(event) => { event.stopPropagation(); app.activeStaffId = staff.id; app.setSelectedVoice(2); }}
          title={`Edit ${voice2Label} as Voice 2`}
        >V2</button>
      </div>
    {/if}
    <button
      class="staff-solo-button"
      class:active={playSelected}
      onclick={() => app.soloStaff(staff.id)}
      title={`Listen to ${staff.choirVoice ? CHOIR_VOICE_LABELS[staff.choirVoice] : 'this staff'} only`}
    >
      <Volume2 size={13} strokeWidth={1.9} />
      Solo
    </button>
  </header>
  <div class="staff-row">
    <div class="staff-action-strip">
      <button
        class="staff-icon-button"
        onclick={(e) => { e.stopPropagation(); app.moveStaff(staff.id, -1); }}
        disabled={staffIndex <= 0}
        title="Move staff up"
        aria-label="Move staff up"
      >
        <ArrowUp size={14} strokeWidth={1.9} />
      </button>
      <button
        class="staff-icon-button"
        onclick={(e) => { e.stopPropagation(); app.moveStaff(staff.id, 1); }}
        disabled={staffIndex < 0 || staffIndex >= staffCount - 1}
        title="Move staff down"
        aria-label="Move staff down"
      >
        <ArrowDown size={14} strokeWidth={1.9} />
      </button>
      <button
        class="staff-icon-button"
        onclick={(e) => { e.stopPropagation(); app.removeStaff(staff.id); }}
        title="Remove staff"
        aria-label="Remove staff"
      >
        <Trash size={14} strokeWidth={1.8} />
      </button>
      {#if staff.splitAt !== undefined}
        <button
          class="staff-icon-button"
          onclick={(e) => { e.stopPropagation(); app.splitStaff(staff.id); }}
          title="Split staff back into two (sequential)"
          aria-label="Split staff"
        >
          <Scissors size={14} strokeWidth={1.8} />
        </button>
      {/if}
      {#if hasV2}
        <button
          class="staff-icon-button"
          onclick={(e) => { e.stopPropagation(); app.splitStaffVoices(staff.id); }}
          title="Split Voice 1 and Voice 2 into separate staves"
          aria-label="Split voices"
        >
          <Rows2 size={14} strokeWidth={1.8} />
        </button>
      {/if}
    </div>

    <div
      class="staff-scroll-row overflow-x-auto overflow-y-visible cursor-pointer [scrollbar-color:var(--line)_transparent] [scrollbar-width:thin] [&::-webkit-scrollbar]:h-[5px] [&::-webkit-scrollbar]:w-[5px] [&::-webkit-scrollbar-thumb]:rounded-[3px] [&::-webkit-scrollbar-thumb]:bg-[var(--line)]"
      use:registerStaffScroll={staff.id}
      role="button"
      tabindex="0"
      onscroll={() => onStaffScroll(staff.id)}
      onclick={selectStaff}
      onkeydown={(e) => { if (e.key === 'Enter') app.activeStaffId = staff.id; }}
    >
      {#if linkedStaves.length > 1}
        <LinkedStavesRenderer {sheet} staves={linkedStaves} />
      {:else}
        <OsmdStaffRenderer
          {staff}
          {sheet}
          onNoteClick={selectNote}
          onMeasureClick={(staffId, measureId) => app.selectMeasure(staffId, measureId)}
        />
      {/if}
    </div>

  </div>
</section>

<style>
  .staff-card {
    position: relative;
    padding: 8px 10px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    box-shadow: 0 1px 2px rgb(18 24 29 / 0.04);
    transition: border-color 150ms, box-shadow 150ms, padding 150ms;
  }

  .staff-card:hover {
    border-color: color-mix(in oklch, var(--muted) 50%, var(--line));
  }

  .staff-card.active {
    border-color: color-mix(in oklch, var(--accent) 64%, var(--line));
    box-shadow: 0 0 0 1px color-mix(in oklch, var(--accent) 44%, transparent), 0 8px 24px rgb(18 24 29 / 0.07);
  }

  .staff-identity {
    display: flex;
    min-height: 32px;
    align-items: center;
    gap: 8px;
    padding: 0 9px;
    border-bottom: 1px solid var(--line);
    background: color-mix(in oklch, var(--surface-2) 38%, var(--surface));
  }

  .staff-role-select {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .staff-role-select select {
    appearance: none;
    padding: 0 14px 0 0;
    border: 0;
    outline: none;
    background: transparent;
    color: var(--ink);
    cursor: pointer;
    font: 720 11px/1 Inter, ui-sans-serif, system-ui, sans-serif;
  }

  .voice-swatch {
    width: 7px;
    height: 7px;
    border-radius: 99px;
    background: var(--muted);
  }

  .voice-swatch[data-voice="soprano"] { background: #2563eb; }
  .voice-swatch[data-voice="alto"] { background: #7c3aed; }
  .voice-swatch[data-voice="tenor"] { background: #d97706; }
  .voice-swatch[data-voice="bass"] { background: #059669; }

  .staff-clef-label {
    color: var(--ink-3);
    font: 10px "JetBrains Mono", ui-monospace, monospace;
  }

  .voice-pair-separator {
    color: var(--ink-3);
    font: 600 10px/1 Inter, ui-sans-serif, system-ui, sans-serif;
  }

  .voice-pair-name {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--ink-2);
    font: 700 11px/1 Inter, ui-sans-serif, system-ui, sans-serif;
  }

  .voice-lane-switch {
    display: inline-flex;
    gap: 2px;
    padding: 2px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--surface);
  }

  .voice-lane-switch button {
    min-width: 28px;
    height: 20px;
    padding: 0 6px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--ink-3);
    cursor: pointer;
    font: 700 9px/1 "JetBrains Mono", ui-monospace, monospace;
  }

  .voice-lane-switch button.active {
    background: color-mix(in oklch, var(--accent) 12%, var(--surface));
    color: var(--accent);
    box-shadow: 0 1px 3px rgb(18 24 29 / 0.08);
  }

  .staff-solo-button {
    display: inline-flex;
    min-height: 24px;
    align-items: center;
    gap: 5px;
    margin-left: auto;
    padding: 0 8px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--surface);
    color: var(--ink-3);
    cursor: pointer;
    font: 650 10px Inter, ui-sans-serif, system-ui, sans-serif;
  }

  .staff-solo-button:hover,
  .staff-solo-button.active {
    border-color: color-mix(in oklch, var(--accent) 50%, var(--line));
    color: var(--accent);
  }

  .staff-row {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: center;
    gap: 7px;
  }

  .staff-action-strip {
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    width: 32px;
    padding: 4px 0;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: color-mix(in oklch, var(--surface-2) 42%, var(--surface));
  }

  .staff-icon-button {
    display: inline-grid;
    width: 24px;
    height: 24px;
    place-items: center;
    padding: 0;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: var(--ink-3);
    cursor: pointer;
  }

  .staff-icon-button:hover,
  .staff-icon-button:focus-visible {
    background: color-mix(in oklch, var(--accent) 8%, var(--surface));
    color: var(--accent);
  }

  .staff-scroll-row {
    position: relative;
    min-width: 0;
    padding: 0 4px;
  }

  .staff-card.grouped {
    border-left: 3px solid color-mix(in oklch, var(--accent) 76%, transparent);
  }

  .staff-card.group-first {
    padding-top: 7px;
  }

  .staff-card.group-last {
    padding-bottom: 11px;
  }

  .staff-card.linked-system {
    border-left-width: 4px;
    border-left-color: color-mix(in oklch, var(--accent) 82%, transparent);
    box-shadow:
      inset 34px 0 0 color-mix(in oklch, var(--accent) 5%, transparent),
      0 1px 2px rgb(18 24 29 / 0.04);
  }

  @media (min-width: 721px) {
    .staff-card {
      padding: 0;
      overflow: hidden;
    }

    .staff-action-strip {
      align-self: stretch;
      justify-content: flex-start;
      width: 34px;
      padding: 6px 0;
      border-width: 0 1px 0 0;
      border-radius: 0;
      background: color-mix(in oklch, var(--surface-2) 48%, var(--surface));
    }

    .staff-icon-button {
      width: 24px;
      height: 24px;
    }

    .staff-scroll-row {
      width: 100%;
      padding: 0;
    }

    .staff-card.grouped {
      border-left-width: 3px;
    }

    .staff-card.group-first,
    .staff-card.group-last {
      padding-block: 0;
    }

  }

  @media (max-width: 720px) {
    .staff-identity {
      min-height: 30px;
      padding-inline: 5px;
    }

    .staff-card {
      padding: 7px 6px;
      border-radius: 6px;
    }

    .staff-row {
      grid-template-columns: auto minmax(0, 1fr);
      gap: 5px;
    }

    .staff-action-strip {
      gap: 2px;
      width: 30px;
      padding: 3px 0;
    }

    .staff-scroll-row {
      padding: 0 4px;
    }

  }
</style>
