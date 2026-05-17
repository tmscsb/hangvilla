<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { midiToNote, noteToStaffStep } from '$lib/music';

  const LS = 9;
  const HS = LS / 2;
  const T1 = 10;        // treble staff top y
  // T2 chosen so same pitch lands at same y on both staves:
  // T2 - T1 = (bassStep - trebleStep) * HS for middle C = 12 * 4.5 = 54
  const T2 = T1 + 54;   // bass staff top y
  const SVG_H = T2 + 4 * LS + 20;
  const SVG_W = 110;
  const CX = 70;
  const NRX = 4.5;
  const NRY = 3;
  const STEM_LEN = 22;
  const LW = NRX * 2 + 6;

  function lY1(i: number) { return T1 + i * LS; }
  function lY2(i: number) { return T2 + i * LS; }
  function nY1(step: number) { return T1 + 4 * LS - step * HS; }
  function nY2(step: number) { return T2 + 4 * LS - step * HS; }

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

  function ledgerLines(s: number): number[] {
    const lines: number[] = [];
    for (let ls = 10; ls <= s; ls += 2) lines.push(ls);
    for (let ls = -2; ls >= s; ls -= 2) lines.push(ls);
    return lines;
  }

  function accText(acc: string) {
    return acc === '#' ? '♯' : acc === 'b' ? '♭' : '';
  }

  const durationNames: Record<string, string> = {
    '1': 'whole', '2': 'half', '4': 'quarter', '8': 'eighth', '16': '16th'
  };

  let open = $state(true);
</script>

<div style="flex-shrink: 0;">
  <!-- Collapse bar -->
  <button
    onclick={() => { open = !open; }}
    style="
      width: 100%; display: flex; align-items: center; gap: 8px;
      padding: 4px 16px;
      background: oklch(93% 0.016 83 / 0.72);
      backdrop-filter: blur(14px);
      -webkit-backdrop-filter: blur(14px);
      border: none;
      border-top: 1px solid oklch(80% 0.018 83 / 0.45);
      border-bottom: {open ? 'none' : '1px solid oklch(80% 0.018 83 / 0.45)'};
      cursor: pointer; text-align: left;
    "
    aria-expanded={open}
    title="{open ? 'Collapse' : 'Expand'} preview"
  >
    <span style="font-size: 10px; font-family: 'JetBrains Mono', monospace; letter-spacing: 0.08em; color: var(--muted); opacity: 0.7; text-transform: uppercase;">
      {open ? '▴' : '▾'} preview
    </span>
    {#if !open && hoveredNote}
      <span style="font-size: 12px; color: var(--accent); font-family: 'Crimson Pro', serif; font-weight: 600; margin-left: 4px;">
        {hoveredNote.name}{hoveredNote.accidental === '#' ? '♯' : hoveredNote.accidental === 'b' ? '♭' : ''}<sub style="font-size:9px;">{hoveredNote.octave}</sub>
      </span>
    {/if}
  </button>

{#if open}
<div
  class="flex items-center gap-3 px-4"
  style="
    height: {SVG_H + 10}px;
    background: oklch(93% 0.016 83 / 0.72);
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
    border-bottom: 1px solid oklch(80% 0.018 83 / 0.45);
  "
>
  <!-- Mini grand staff -->
  <svg width={SVG_W} height={SVG_H} class="shrink-0" style="overflow: visible;">
    <!-- Treble staff lines -->
    {#each [0,1,2,3,4] as li}
      <line x1={26} y1={lY1(li)} x2={SVG_W - 6} y2={lY1(li)}
        stroke="var(--staff-line)" stroke-width="0.9"/>
    {/each}

    <!-- Bass staff lines -->
    {#each [0,1,2,3,4] as li}
      <line x1={26} y1={lY2(li)} x2={SVG_W - 6} y2={lY2(li)}
        stroke="var(--staff-line)" stroke-width="0.9"/>
    {/each}

    <!-- Barline connecting both staves -->
    <line x1={26} y1={lY1(0)} x2={26} y2={lY2(4)}
      stroke="var(--staff-line)" stroke-width="1.2"/>

    <!-- Treble clef -->
    <text x={4} y={lY1(4) + 7} font-size={43} fill="var(--ink)"
      font-family="'Times New Roman', Georgia, serif"
      style="user-select: none;">𝄞</text>

    <!-- Bass clef -->
    <text x={5} y={lY2(4) + 7} font-size={43} fill="var(--ink)"
      font-family="'Times New Roman', Georgia, serif"
      style="user-select: none;">𝄢</text>
    <circle cx={21} cy={lY2(1) + 2} r={2} fill="var(--ink)"/>
    <circle cx={21} cy={lY2(2) - 2} r={2} fill="var(--ink)"/>

    {#if hoveredNote && trebleStep !== null && bassStep !== null}
      <!-- Treble note -->
      {@const tY = nY1(trebleStep)}
      {@const tUp = trebleStep < 4}
      {#each ledgerLines(trebleStep) as ls}
        <line x1={CX - LW/2} y1={nY1(ls)} x2={CX + LW/2} y2={nY1(ls)}
          stroke="var(--accent)" stroke-width="1"/>
      {/each}
      {#if hoveredNote.accidental}
        <text x={CX - 12} y={tY + 4} font-size={10} fill="var(--accent)"
          text-anchor="middle" font-family="'Times New Roman',serif"
        >{accText(hoveredNote.accidental)}</text>
      {/if}
      <ellipse cx={CX} cy={tY} rx={NRX} ry={NRY}
        transform={`rotate(-15,${CX},${tY})`}
        fill="var(--accent)" stroke="var(--accent)" stroke-width="1"/>
      {@const tsx = tUp ? CX + NRX - 1 : CX - NRX + 1}
      <line x1={tsx} y1={tY} x2={tsx} y2={tUp ? tY - STEM_LEN : tY + STEM_LEN}
        stroke="var(--accent)" stroke-width="1.2"/>

      <!-- Bass note -->
      {@const bY = nY2(bassStep)}
      {@const bUp = bassStep < 4}
      {#each ledgerLines(bassStep) as ls}
        <line x1={CX - LW/2} y1={nY2(ls)} x2={CX + LW/2} y2={nY2(ls)}
          stroke="var(--accent)" stroke-width="1"/>
      {/each}
      {#if hoveredNote.accidental}
        <text x={CX - 12} y={bY + 4} font-size={10} fill="var(--accent)"
          text-anchor="middle" font-family="'Times New Roman',serif"
        >{accText(hoveredNote.accidental)}</text>
      {/if}
      <ellipse cx={CX} cy={bY} rx={NRX} ry={NRY}
        transform={`rotate(-15,${CX},${bY})`}
        fill="var(--accent)" stroke="var(--accent)" stroke-width="1"/>
      {@const bsx = bUp ? CX + NRX - 1 : CX - NRX + 1}
      <line x1={bsx} y1={bY} x2={bsx} y2={bUp ? bY - STEM_LEN : bY + STEM_LEN}
        stroke="var(--accent)" stroke-width="1.2"/>
    {:else}
      <text x={CX} y={SVG_H / 2 + 4} text-anchor="middle" font-size={9}
        fill="var(--muted)" font-family="'Crimson Pro',serif" font-style="italic"
      >hover key</text>
    {/if}
  </svg>

  <!-- Note name -->
  <div class="flex-1 min-w-0">
    {#if hoveredNote}
      <div class="font-serif font-semibold" style="font-size: 18px; color: var(--accent); line-height: 1.1;">
        {hoveredNote.name}{accText(hoveredNote.accidental)}<sub style="font-size:11px; color: var(--muted);">{hoveredNote.octave}</sub>
      </div>
      <div style="font-size: 10px; color: var(--muted); font-family: 'JetBrains Mono', monospace; margin-top: 2px;">
        midi {app.hoveredMidi}
      </div>
    {:else}
      <div style="font-size: 12px; color: var(--muted); font-style: italic;">—</div>
    {/if}
  </div>

  <!-- Tool info -->
  <div class="text-right flex-shrink-0">
    <div style="font-size: 11px; color: var(--muted); font-style: italic; font-family: 'Crimson Pro', serif;">
      {app.isRest ? 'rest' : 'note'} · {durationNames[app.selectedDuration]}{app.isDotted ? '.' : ''}
    </div>
    <div style="font-size: 10px; color: var(--muted); font-family: 'JetBrains Mono', monospace; margin-top: 2px;">
      click to add
    </div>
  </div>
</div>
{/if}
</div>
