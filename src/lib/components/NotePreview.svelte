<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { midiToNote, noteToStaffStep } from '$lib/music';

  let collapsed = $state(false);

  const LS = 8;
  const HS = LS / 2;
  const TREBLE_TOP = 10;
  const BASS_TOP = TREBLE_TOP + 48;
  const SVG_W = 150;
  const SVG_H = BASS_TOP + 4 * LS + 14;
  const NOTE_X = 106;
  const NOTE_RX = 4.5;
  const NOTE_RY = 3.2;
  const STEM_LEN = 22;
  const LEDGER_W = NOTE_RX * 2 + 7;

  const hoveredNote = $derived.by(() => {
    if (app.hoveredMidi === null) return null;
    return midiToNote(app.hoveredMidi);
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

  function accText(acc: string) {
    return acc === '#' ? '♯' : acc === 'b' ? '♭' : '';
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
</script>

<div class="preview-rail" class:collapsed>
  <button
    class="preview-toggle"
    onclick={() => { collapsed = !collapsed; }}
    aria-expanded={!collapsed}
    title={collapsed ? 'Show preview staff' : 'Hide preview staff'}
  >
    <svg class:closed={collapsed} width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M8 10l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
    <span class="section-label">Preview</span>
  </button>

  {#if !collapsed}
    <div class="preview-staff-panel">
      <span class="section-label">Staff</span>
      <svg class="preview-staff" width={SVG_W} height={SVG_H} viewBox={`0 0 ${SVG_W} ${SVG_H}`} role="img" aria-label="note preview staff">
        {#each [0,1,2,3,4] as i}
          <line x1="34" y1={lineY(TREBLE_TOP, i)} x2={SVG_W - 8} y2={lineY(TREBLE_TOP, i)} />
          <line x1="34" y1={lineY(BASS_TOP, i)} x2={SVG_W - 8} y2={lineY(BASS_TOP, i)} />
        {/each}

        <line class="barline" x1="34" y1={lineY(TREBLE_TOP, 0)} x2="34" y2={lineY(BASS_TOP, 4)} />

        <text class="clef" x="7" y={lineY(TREBLE_TOP, 4) + 7}>𝄞</text>
        <text class="clef" x="8" y={lineY(BASS_TOP, 4) + 7}>𝄢</text>
        <circle class="clef-dot" cx="27" cy={lineY(BASS_TOP, 1) + 1.6} r="1.8" />
        <circle class="clef-dot" cx="27" cy={lineY(BASS_TOP, 2) - 1.6} r="1.8" />

        {#if hoveredNote && trebleStep !== null && bassStep !== null}
          {@const trebleY = noteY(TREBLE_TOP, trebleStep)}
          {@const trebleUp = trebleStep < 4}
          {#each ledgerLines(trebleStep) as step}
            <line class="preview-note" x1={NOTE_X - LEDGER_W / 2} y1={noteY(TREBLE_TOP, step)} x2={NOTE_X + LEDGER_W / 2} y2={noteY(TREBLE_TOP, step)} />
          {/each}
          {#if hoveredNote.accidental}
            <text class="accidental" x={NOTE_X - 14} y={trebleY + 3.5}>{accText(hoveredNote.accidental)}</text>
          {/if}
          <ellipse class="notehead" cx={NOTE_X} cy={trebleY} rx={NOTE_RX} ry={NOTE_RY} transform={`rotate(-15,${NOTE_X},${trebleY})`} />
          {@const trebleStemX = trebleUp ? NOTE_X + NOTE_RX - 1 : NOTE_X - NOTE_RX + 1}
          <line class="preview-note" x1={trebleStemX} y1={trebleY} x2={trebleStemX} y2={trebleUp ? trebleY - STEM_LEN : trebleY + STEM_LEN} />

          {@const bassY = noteY(BASS_TOP, bassStep)}
          {@const bassUp = bassStep < 4}
          {#each ledgerLines(bassStep) as step}
            <line class="preview-note" x1={NOTE_X - LEDGER_W / 2} y1={noteY(BASS_TOP, step)} x2={NOTE_X + LEDGER_W / 2} y2={noteY(BASS_TOP, step)} />
          {/each}
          {#if hoveredNote.accidental}
            <text class="accidental" x={NOTE_X - 14} y={bassY + 3.5}>{accText(hoveredNote.accidental)}</text>
          {/if}
          <ellipse class="notehead" cx={NOTE_X} cy={bassY} rx={NOTE_RX} ry={NOTE_RY} transform={`rotate(-15,${NOTE_X},${bassY})`} />
          {@const bassStemX = bassUp ? NOTE_X + NOTE_RX - 1 : NOTE_X - NOTE_RX + 1}
          <line class="preview-note" x1={bassStemX} y1={bassY} x2={bassStemX} y2={bassUp ? bassY - STEM_LEN : bassY + STEM_LEN} />
        {:else}
          <text class="staff-placeholder" x={NOTE_X} y={SVG_H / 2 + 3}>hover key</text>
        {/if}
      </svg>
    </div>
  {/if}

  <div class="preview-details">
    {#if !collapsed}
      <span class="section-label">Next</span>
    {/if}
    <div class="preview-card">
      <span class="glyph" aria-hidden="true">{app.isRest ? '𝄺' : '♪'}</span>
      <span>{app.isRest ? 'rest' : 'note'} · {durationNames[app.selectedDuration]}{app.isDotted ? ' dotted' : ''}</span>
    </div>
    {#if !collapsed}
      <span class="preview-help">click key or staff to place</span>
    {/if}
  </div>

  {#if hoveredNote}
    <span class="tag tag-accent last-note">
      {hoveredNote.name}{accText(hoveredNote.accidental)}<sub>{hoveredNote.octave}</sub>
    </span>
  {/if}
</div>

<style>
  .preview-rail {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 116px;
    padding: 8px 14px;
    flex-shrink: 0;
    border-top: 1px solid var(--line);
    border-bottom: 1px solid var(--line);
    background: color-mix(in oklch, var(--surface-2) 72%, transparent);
  }

  .preview-rail.collapsed {
    min-height: 42px;
    padding-block: 5px;
  }

  .preview-toggle {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 30px;
    padding: 0 8px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    color: var(--ink-3);
    cursor: pointer;
  }

  .preview-toggle:hover {
    border-color: color-mix(in oklch, var(--muted) 55%, var(--line));
    color: var(--ink-2);
  }

  .preview-toggle svg {
    transition: transform 120ms ease;
  }

  .preview-toggle svg.closed {
    transform: rotate(-90deg);
  }

  .section-label {
    font-family: "JetBrains Mono", ui-monospace, monospace;
    font-size: 10px;
    line-height: 1;
    color: var(--muted);
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  .preview-staff-panel {
    display: grid;
    gap: 5px;
    width: 174px;
    flex: 0 0 auto;
    padding: 7px 9px 9px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    box-shadow: 0 1px 3px rgb(18 24 29 / 0.06);
  }

  .preview-staff {
    display: block;
    width: 100%;
    height: auto;
    overflow: visible;
  }

  .preview-staff line {
    stroke: var(--staff-line);
    stroke-width: 1.15;
  }

  .preview-staff .barline {
    stroke-width: 1.45;
  }

  .clef {
    fill: var(--ink);
    font-family: "Times New Roman", Georgia, serif;
    font-size: 40px;
    user-select: none;
  }

  .clef-dot {
    fill: var(--ink);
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

  .preview-details {
    display: grid;
    gap: 6px;
    min-width: 0;
  }

  .collapsed .preview-details {
    display: flex;
    align-items: center;
  }

  .preview-card {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-height: 30px;
    padding: 4px 9px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    color: var(--ink-2);
    font-family: "JetBrains Mono", ui-monospace, monospace;
    font-size: 11px;
  }

  .glyph {
    color: var(--ink);
    font-family: Georgia, serif;
    font-size: 18px;
    line-height: 1;
  }

  .preview-help {
    color: var(--ink-3);
    font-size: 12px;
  }

  .last-note {
    margin-left: auto;
  }

  @media (max-width: 640px) {
    .preview-help {
      display: none;
    }

    .preview-rail {
      gap: 8px;
      overflow-x: auto;
    }

    .preview-staff-panel {
      width: 166px;
    }
  }
</style>
