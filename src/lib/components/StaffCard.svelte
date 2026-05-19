<script lang="ts">
  import type { Sheet, Staff } from '$lib/music';
  import { noteToMidiInKey } from '$lib/music';
  import { app } from '$lib/state.svelte';
  import { playMidi } from '$lib/audio';
  import StaffRenderer from '$lib/components/StaffRenderer.svelte';
  import Trash from '@lucide/svelte/icons/trash';
  import ArrowUp from '@lucide/svelte/icons/arrow-up';
  import ArrowDown from '@lucide/svelte/icons/arrow-down';
  import Volume2 from '@lucide/svelte/icons/volume-2';
  import VolumeX from '@lucide/svelte/icons/volume-x';
  import Scissors from '@lucide/svelte/icons/scissors';
  import GitBranch from '@lucide/svelte/icons/git-branch';

  type ScreenSize = 'mobile' | 'tablet' | 'desktop';
  type StaffScrollAction = (
    node: HTMLDivElement,
    staffId: string
  ) => { update?: (staffId: string) => void; destroy?: () => void } | void;

  interface Props {
    staff: Staff;
    sheet: Sheet;
    screenSize: ScreenSize;
    staffCount: number;
    hasNextStaff: boolean;
    connToPrev: boolean;
    connToNext: boolean;
    registerStaffScroll: StaffScrollAction;
    onStaffScroll: (staffId: string) => void;
  }

  let {
    staff,
    sheet,
    screenSize,
    staffCount,
    hasNextStaff,
    connToPrev,
    connToNext,
    registerStaffScroll,
    onStaffScroll,
  }: Props = $props();

  const inGroup = $derived(!!staff.groupId);
  const playSelected = $derived(app.isPlaybackStaffSelected(staff.id));
  const staffIndex = $derived(sheet.staves.findIndex(s => s.id === staff.id));
  const hasV2 = $derived(staff.measures.some(m => m.notes.some(n => n.voice === 2)));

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
  style="margin-bottom: {hasNextStaff ? '0' : '8px'};"
>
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
        class="staff-icon-button staff-play-btn"
        class:active={playSelected}
        onclick={(e) => { e.stopPropagation(); app.togglePlaybackStaff(staff.id); }}
        title={playSelected ? 'Remove staff from selected playback' : 'Add staff to selected playback'}
        aria-label={playSelected ? 'Remove staff from selected playback' : 'Add staff to selected playback'}
        aria-pressed={playSelected}
      >
        {#if playSelected}
          <Volume2 size={14} strokeWidth={1.9} />
        {:else}
          <VolumeX size={14} strokeWidth={1.9} />
        {/if}
      </button>
      <button
        class="staff-icon-button"
        onclick={(e) => { e.stopPropagation(); app.removeStaff(staff.id); }}
        disabled={staffCount <= 1}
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
          <GitBranch size={14} strokeWidth={1.8} />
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
      <StaffRenderer
        {staff}
        {sheet}
        {screenSize}
        isFirst={true}
        onNoteClick={selectNote}
        onMeasureClick={(staffId, measureId) => app.selectMeasure(staffId, measureId)}
      />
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

  .staff-icon-button.active {
    background: color-mix(in oklch, var(--accent) 10%, var(--surface));
    color: var(--accent);
  }

  .staff-scroll-row {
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

  .staff-play-btn.active {
    background: color-mix(in oklch, var(--accent) 10%, var(--surface));
    color: var(--accent);
  }

  @media (min-width: 721px) {
    .staff-card {
      padding: 0;
      overflow: hidden;
    }

    .staff-row {
      display: block;
    }

    .staff-action-strip {
      position: absolute;
      top: 2px;
      left: 7px;
      z-index: 2;
      flex-direction: row;
      width: auto;
      height: 28px;
      padding: 2px;
      gap: 2px;
      background: color-mix(in oklch, var(--surface) 88%, transparent);
      box-shadow: 0 1px 3px rgb(18 24 29 / 0.08);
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
