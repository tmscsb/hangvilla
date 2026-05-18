<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { midiToNoteInKey, noteToMidiInKey, noteToStaffStep } from '$lib/music';
  import type { Accidental, NoteName } from '$lib/music';

  interface Props {
    embedded?: boolean;
  }

  let { embedded = false }: Props = $props();
  let collapsed = $state(true);

  const LS = 7;
  const HS = LS / 2;
  const TREBLE_TOP = 8;
  const BASS_TOP = TREBLE_TOP + 42;
  const SVG_W = 136;
  const SVG_H = BASS_TOP + 4 * LS + 8;
  const NOTE_X = 98;
  const NOTE_RX = 4.7;
  const NOTE_RY = 2.55;
  const STEM_LEN = 19;
  const LEDGER_W = NOTE_RX * 2 + 7;

  const hoveredNote = $derived.by(() => {
    if (app.hoveredMidi === null) return null;
    return midiToNoteInKey(app.hoveredMidi, app.currentSheet.keySignature);
  });

  const trebleStep = $derived.by(() => {
    if (!hoveredNote) return null;
    return noteToStaffStep(hoveredNote.name, hoveredNote.octave, 'treble');
  });

  const bassStep = $derived.by(() => {
    if (!hoveredNote) return null;
    return noteToStaffStep(hoveredNote.name, hoveredNote.octave, 'bass');
  });

  const durationNames: Record<string, string> = {
    '1': 'whole',
    '2': 'half',
    '4': 'quarter',
    '8': 'eighth',
    '16': '16th',
  };

  function displayAccidental(note: { name: NoteName; accidental: Accidental; octave: number }): Accidental {
    const writtenPitch = noteToMidiInKey(note.name, note.accidental, note.octave, app.currentSheet.keySignature);
    const keyPitch = noteToMidiInKey(note.name, '', note.octave, app.currentSheet.keySignature);
    if (writtenPitch === keyPitch) return '';
    return note.accidental;
  }

  function accText(acc: string) {
    return acc === '#' ? '♯' : acc === 'b' ? '♭' : acc === 'n' ? '♮' : '';
  }

  function lineY(top: number, i: number): number {
    return top + i * LS;
  }

  function noteY(top: number, step: number): number {
    return top + 4 * LS - step * HS;
  }

  function ledgerLines(step: number): number[] {
    const lines: number[] = [];
    for (let s = 10; s <= step; s += 2) lines.push(s);
    for (let s = -2; s >= step; s -= 2) lines.push(s);
    return lines;
  }

  function noteHeadRx(): number {
    return app.selectedDuration === '1' ? NOTE_RX * 1.14 : NOTE_RX;
  }

  function noteHeadRy(): number {
    return app.selectedDuration === '1' ? NOTE_RY * 1.08 : NOTE_RY;
  }

  function isOpenNote(): boolean {
    return app.selectedDuration === '1' || app.selectedDuration === '2';
  }
</script>

<div
  class="flex items-center gap-[10px] min-h-[94px] px-[14px] py-[7px] shrink-0 border-t border-b border-[var(--line)] bg-[color-mix(in_oklch,_var(--surface-2)_72%,_transparent)] max-[640px]:gap-2 max-[640px]:px-[10px] max-[640px]:overflow-x-hidden max-[640px]:justify-between"
  class:collapsed
  class:embedded
>
  <button
    class="inline-flex items-center gap-[6px] h-[30px] px-2 border border-[var(--line)] rounded-lg bg-[var(--surface)] text-[var(--ink-3)] cursor-pointer hover:border-[color-mix(in_oklch,_var(--muted)_55%,_var(--line))] hover:text-[var(--ink-2)]"
    onclick={() => { collapsed = !collapsed; }}
    aria-expanded={!collapsed}
    title={collapsed ? 'Show preview staff' : 'Hide preview staff'}
  >
    <svg class="transition-transform duration-[120ms] ease-[ease]" class:closed={collapsed} width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M8 10l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
    <span class="font-['JetBrains_Mono',ui-monospace,monospace] text-[10px] leading-none text-[var(--muted)] tracking-[0.08em] uppercase">Preview</span>
  </button>

  {#if !collapsed}
    <div class="grid gap-1 w-[158px] shrink-0 px-[9px] pt-[7px] pb-[8px] border border-[var(--line)] rounded-lg bg-[var(--surface)] shadow-[0_1px_3px_rgb(18_24_29_/_0.06)] max-[640px]:w-[152px] max-[360px]:w-[136px] max-[360px]:px-[7px]">
      <span class="font-['JetBrains_Mono',ui-monospace,monospace] text-[10px] leading-none text-[var(--muted)] tracking-[0.08em] uppercase">Staff</span>
      <svg class="preview-staff block w-full h-auto overflow-visible" width={SVG_W} height={SVG_H} viewBox={`0 0 ${SVG_W} ${SVG_H}`} role="img" aria-label="note preview staff">
        {#each [0,1,2,3,4] as i}
          <line x1="30" y1={lineY(TREBLE_TOP, i)} x2={SVG_W - 7} y2={lineY(TREBLE_TOP, i)} />
          <line x1="30" y1={lineY(BASS_TOP, i)} x2={SVG_W - 7} y2={lineY(BASS_TOP, i)} />
        {/each}

        <line class="barline" x1="30" y1={lineY(TREBLE_TOP, 0)} x2="30" y2={lineY(BASS_TOP, 4)} />

        <text class="clef" x="4" y={lineY(TREBLE_TOP, 3)}>&#xE050;</text>
        <text class="clef" x="4" y={lineY(BASS_TOP, 1)}>&#xE062;</text>

        {#if hoveredNote && trebleStep !== null && bassStep !== null}
          {@const trebleY = noteY(TREBLE_TOP, trebleStep)}
          {@const trebleUp = trebleStep < 4}
          {#each ledgerLines(trebleStep) as step}
            <line class="preview-note" x1={NOTE_X - LEDGER_W / 2} y1={noteY(TREBLE_TOP, step)} x2={NOTE_X + LEDGER_W / 2} y2={noteY(TREBLE_TOP, step)} />
          {/each}
          {@const hoveredAcc = displayAccidental(hoveredNote)}
          {#if hoveredAcc}
            <text class="accidental" x={NOTE_X - 14} y={trebleY + 3.5}>{accText(hoveredAcc)}</text>
          {/if}
          <ellipse class="notehead" class:open={isOpenNote()} cx={NOTE_X} cy={trebleY} rx={noteHeadRx()} ry={noteHeadRy()} transform={`rotate(-20,${NOTE_X},${trebleY})`} />
          {#if app.selectedDuration !== '1'}
            {@const trebleStemX = trebleUp ? NOTE_X + NOTE_RX - 0.7 : NOTE_X - NOTE_RX + 0.7}
            <line class="preview-note" x1={trebleStemX} y1={trebleY} x2={trebleStemX} y2={trebleUp ? trebleY - STEM_LEN : trebleY + STEM_LEN} />
          {/if}

          {@const bassY = noteY(BASS_TOP, bassStep)}
          {@const bassUp = bassStep < 4}
          {#each ledgerLines(bassStep) as step}
            <line class="preview-note" x1={NOTE_X - LEDGER_W / 2} y1={noteY(BASS_TOP, step)} x2={NOTE_X + LEDGER_W / 2} y2={noteY(BASS_TOP, step)} />
          {/each}
          {#if hoveredAcc}
            <text class="accidental" x={NOTE_X - 14} y={bassY + 3.5}>{accText(hoveredAcc)}</text>
          {/if}
          <ellipse class="notehead" class:open={isOpenNote()} cx={NOTE_X} cy={bassY} rx={noteHeadRx()} ry={noteHeadRy()} transform={`rotate(-20,${NOTE_X},${bassY})`} />
          {#if app.selectedDuration !== '1'}
            {@const bassStemX = bassUp ? NOTE_X + NOTE_RX - 0.7 : NOTE_X - NOTE_RX + 0.7}
            <line class="preview-note" x1={bassStemX} y1={bassY} x2={bassStemX} y2={bassUp ? bassY - STEM_LEN : bassY + STEM_LEN} />
          {/if}
        {:else}
          <text class="staff-placeholder" x={NOTE_X} y={SVG_H / 2 + 3}>hover key</text>
        {/if}
      </svg>
    </div>
  {/if}

  <div class="preview-details grid gap-[6px] min-w-0 max-[360px]:hidden" class:collapsed>
    {#if !collapsed}
      <span class="font-['JetBrains_Mono',ui-monospace,monospace] text-[10px] leading-none text-[var(--muted)] tracking-[0.08em] uppercase">Next</span>
    {/if}
    <div class="inline-flex items-center gap-2 min-h-[30px] px-[9px] py-1 border border-[var(--line)] rounded-lg bg-[var(--surface)] text-[var(--ink-2)] font-['JetBrains_Mono',ui-monospace,monospace] text-[11px]">
      <span class="text-[var(--ink)] font-[Georgia,serif] text-[18px] leading-none" aria-hidden="true">{app.isRest ? '𝄺' : '♪'}</span>
      <span>{app.isRest ? 'rest' : 'note'} · {durationNames[app.selectedDuration]}{app.isDotted ? ' dotted' : ''}</span>
    </div>
    {#if !collapsed}
      <span class="text-[var(--ink-3)] text-[12px] max-[640px]:hidden">click key or staff to place</span>
    {/if}
  </div>

  {#if hoveredNote}
    {@const hoveredAcc = displayAccidental(hoveredNote)}
    <span class="tag tag-accent ml-auto">
      {hoveredNote.name}{accText(hoveredAcc)}<sub>{hoveredNote.octave}</sub>
    </span>
  {/if}
</div>

<style>
  /* collapsed state changes layout of .preview-details */
  .preview-details.collapsed {
    display: flex;
    align-items: center;
  }

  /* collapsed changes min-height + padding of container */
  .collapsed {
    min-height: 42px !important;
    padding-block: 5px !important;
  }

  .embedded {
    min-height: 32px !important;
    padding: 0 !important;
    border: 0 !important;
    background: transparent !important;
    flex-shrink: 0;
  }

  .embedded.collapsed {
    min-height: 32px !important;
  }

  /* SVG staff lines */
  .preview-staff line {
    stroke: var(--staff-line);
    stroke-width: 1.15;
  }

  .preview-staff .barline {
    stroke-width: 1.45;
  }

  /* SVG text/shape classes */
  .clef {
    fill: var(--ink);
    font-family: Bravura, "Bravura Text", BravuraText, "Times New Roman", serif;
    font-size: 28px;
    user-select: none;
  }

  .preview-note {
    stroke: var(--accent);
    stroke-width: 1.25;
  }

  .notehead {
    fill: var(--accent);
    stroke: var(--accent);
    stroke-width: 1;
  }

  .notehead.open {
    fill: var(--surface);
    stroke-width: 1.15;
  }

  .accidental {
    fill: var(--accent);
    font-family: "Times New Roman", Georgia, serif;
    font-size: 10px;
    text-anchor: middle;
  }

  .staff-placeholder {
    fill: var(--ink-3);
    font-family: "JetBrains Mono", ui-monospace, monospace;
    font-size: 9px;
    text-anchor: middle;
  }

  /* toggle svg rotation */
  .closed {
    transform: rotate(-90deg);
  }
</style>
