<script lang="ts">
  import type { Staff, Sheet, Measure } from '$lib/music';
  import { noteToStaffStep, durationToBeats, getMeasureCapacity } from '$lib/music';
  import { app } from '$lib/state.svelte';

  interface Props {
    staff: Staff;
    sheet: Sheet;
    isFirst?: boolean;
    onNoteClick?: (staffId: string, measureId: string, noteId: string) => void;
    compact?: boolean;
  }

  let { staff, sheet, isFirst = false, onNoteClick, compact = false }: Props = $props();

  const LS = $derived(compact ? 9 : 12);       // line spacing
  const ST = $derived(compact ? 30 : 40);      // staff top
  const HS = $derived(LS / 2);                 // half step
  const BW = $derived(compact ? 28 : 38);      // beat width (quarter note)
  const NRX = $derived(compact ? 4.5 : 5.5);  // notehead rx
  const NRY = $derived(compact ? 3.2 : 4);    // notehead ry
  const SL = $derived(compact ? 26 : 32);     // stem length
  const BLW = 2;                     // barline width

  // Key signature layout
  const CLEF_END_X = $derived(compact ? 42 : 50);
  const KS_W = $derived(compact ? 9 : 14);    // px per accidental
  const TS_W = $derived(compact ? 22 : 32);   // time sig zone width
  const HW = $derived(CLEF_END_X + Math.abs(sheet.keySignature) * KS_W + TS_W);

  // Step positions for key signature accidentals (steps from bottom staff line)
  const SHARP_STEPS_TREBLE = [8, 5, 9, 6, 3, 7, 4];
  const FLAT_STEPS_TREBLE  = [4, 7, 3, 6, 2, 5, 1];
  const SHARP_STEPS_BASS   = [6, 3, 7, 4, 1, 5, 2];
  const FLAT_STEPS_BASS    = [2, 5, 1, 4, 0, 3, -1];

  const STAFF_H = $derived(ST + 4 * LS + (compact ? 28 : 38));
  const LW = $derived(NRX * 2 + 4);           // ledger line width

  function lY(i: number) { return ST + i * LS; }
  function botLine() { return lY(4); }
  function nY(step: number) { return botLine() - step * HS; }
  function up(step: number) { return step < 4; }

  function mW(m: Measure, first: boolean) {
    return getMeasureCapacity(sheet.timeSignature) * BW + (first ? HW : BLW + 6);
  }

  const totalW = $derived(
    staff.measures.reduce((acc, m, i) => acc + mW(m, isFirst && i === 0), 0) + BLW + 40
  );

  const endX = $derived(
    staff.measures.reduce((acc, m, i) => acc + mW(m, isFirst && i === 0), 0)
  );

  function noteX(measure: Measure, ni: number, mLeft: number, firstM: boolean): number {
    const offset = firstM ? HW : BLW + 6;
    let beats = 0;
    for (let i = 0; i < ni; i++) beats += durationToBeats(measure.notes[i].duration, measure.notes[i].dotted);
    return mLeft + offset + beats * BW + BW * 0.15;
  }

  function ledgerLines(step: number): number[] {
    const ls: number[] = [];
    for (let s = 10; s <= step; s += 2) ls.push(s);
    for (let s = -2; s >= step; s -= 2) ls.push(s);
    return ls;
  }

  function accText(acc: string): string {
    return acc === '#' ? '♯' : acc === 'b' ? '♭' : '';
  }

  // Simple rest paths
  function restPath(dur: string, nx: number, s: number): string | null {
    const mid = nY(4);
    switch (dur) {
      case '1': return `M ${nx-8} ${nY(6)-1} h16 v6 h-16 Z`;
      case '2': return `M ${nx-8} ${nY(5)} h16 v-6 h-16 Z`;
      case '4': return `M ${nx+3} ${mid-12} l-5 7 l7 7 l-7 10 l3 6`;
      case '8': return `M ${nx} ${mid-8} C ${nx+8} ${mid-14} ${nx+10} ${mid-4} ${nx+2} ${mid} L ${nx-3} ${mid+12}`;
      case '16': return `M ${nx} ${mid-8} C ${nx+8} ${mid-14} ${nx+10} ${mid-4} ${nx+2} ${mid} L ${nx+1} ${mid+5} C ${nx+9} ${mid} ${nx+11} ${mid+10} ${nx+3} ${mid+14} L ${nx-2} ${mid+18}`;
      default: return null;
    }
  }

  function handleNoteKeydown(e: KeyboardEvent, measureId: string, noteId: string) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    e.stopPropagation();
    onNoteClick?.(staff.id, measureId, noteId);
  }
</script>

<svg
  width={totalW}
  height={STAFF_H}
  style="display: block; cursor: pointer; overflow: visible;"
  role="img"
  aria-label="{staff.clef} clef staff"
>
  <!-- 5 staff lines -->
  {#each [0,1,2,3,4] as li}
    <line x1={0} y1={lY(li)} x2={totalW} y2={lY(li)}
      stroke="var(--staff-line)" stroke-width="1.1"/>
  {/each}

  <!-- Clef + time sig on first measure -->
  {#if isFirst}
    <text
      x={4} y={lY(4) + 7}
      font-size={compact ? 46 : 58}
      fill="var(--ink)"
      font-family="'Times New Roman', Georgia, serif"
      style="user-select: none;"
    >{staff.clef === 'treble' ? '𝄞' : '𝄢'}</text>

    {#if staff.clef === 'bass'}
      <circle cx={48} cy={lY(1)+2} r={2.5} fill="var(--ink)"/>
      <circle cx={48} cy={lY(2)-2} r={2.5} fill="var(--ink)"/>
    {/if}

    <!-- Key signature -->
    {#if sheet.keySignature !== 0}
      {@const count = Math.abs(sheet.keySignature)}
      {@const isSharp = sheet.keySignature > 0}
      {@const steps = isSharp
        ? (staff.clef === 'treble' ? SHARP_STEPS_TREBLE : SHARP_STEPS_BASS)
        : (staff.clef === 'treble' ? FLAT_STEPS_TREBLE  : FLAT_STEPS_BASS)}
      {#each Array(count) as _, i}
        <text
          x={CLEF_END_X + i * KS_W + KS_W * 0.5}
          y={nY(steps[i]) + (isSharp ? LS * 0.42 : LS * 0.55)}
          font-size={isSharp ? LS * 1.4 : LS * 1.55}
          fill="var(--ink)"
          text-anchor="middle"
          font-family="'Times New Roman', serif"
          style="user-select: none;"
        >{isSharp ? '♯' : '♭'}</text>
      {/each}
    {/if}

    <!-- Time signature stacked numbers -->
    <text x={HW - TS_W / 2} y={lY(1)+LS*0.9}
      font-size={LS*1.85} fill="var(--ink)"
      font-family="'Times New Roman', serif" text-anchor="middle" font-weight="bold"
      style="user-select:none;">{sheet.timeSignature[0]}</text>
    <text x={HW - TS_W / 2} y={lY(3)+LS*0.6}
      font-size={LS*1.85} fill="var(--ink)"
      font-family="'Times New Roman', serif" text-anchor="middle" font-weight="bold"
      style="user-select:none;">{sheet.timeSignature[1]}</text>
  {/if}

  <!-- Measures -->
  {#each staff.measures as measure, mi}
    {@const firstM = isFirst && mi === 0}
    {@const mLeft = staff.measures.slice(0, mi).reduce((a, m, i) => a + mW(m, isFirst && i === 0), 0)}

    <!-- Barline (not before very first measure) -->
    {#if mi > 0 || !isFirst}
      <line x1={mLeft} y1={lY(0)} x2={mLeft} y2={lY(4)}
        stroke="var(--ink)" stroke-width="1.2"/>
    {/if}

    <!-- Notes -->
    {#each measure.notes as note, ni}
      {@const nx = noteX(measure, ni, mLeft, firstM)}
      {@const step = noteToStaffStep(note.noteName, note.octave, staff.clef)}
      {@const noteYv = nY(step)}
      {@const stemUp = up(step)}
      {@const sel = app.selectedNoteId === note.id}
      {@const playing = app.playingNoteId === note.id}
      {@const col = (sel || playing) ? 'var(--accent)' : 'var(--ink)'}

      <g
        role="button"
        tabindex="0"
        onclick={(e) => { e.stopPropagation(); onNoteClick?.(staff.id, measure.id, note.id); }}
        onkeydown={(e) => handleNoteKeydown(e, measure.id, note.id)}
        style="cursor: pointer;"
        aria-label="{note.noteName}{note.accidental}{note.octave}"
      >
        {#if note.isRest}
          {@const rp = restPath(note.duration, nx, step)}
          {#if rp}
            {#if note.duration === '4' || note.duration === '8' || note.duration === '16'}
              <path d={rp} fill="none" stroke={col} stroke-width="1.8" stroke-linecap="round"/>
            {:else}
              <path d={rp} fill={col}/>
            {/if}
          {/if}
        {:else}
          <!-- Ledger lines -->
          {#each ledgerLines(step) as ls}
            <line x1={nx - LW/2} y1={nY(ls)} x2={nx + LW/2} y2={nY(ls)}
              stroke={col} stroke-width="1.2"/>
          {/each}

          <!-- Accidental -->
          {#if note.accidental}
            <text x={nx-NRX-7} y={noteYv+NRY}
              font-size={LS*1.3} fill={col} text-anchor="middle"
              font-family="'Times New Roman',serif" style="user-select:none;"
            >{accText(note.accidental)}</text>
          {/if}

          <!-- Notehead -->
          <ellipse
            cx={nx} cy={noteYv} rx={NRX} ry={NRY}
            transform={`rotate(-15,${nx},${noteYv})`}
            fill={note.duration === '1' || note.duration === '2' ? 'none' : col}
            stroke={col}
            stroke-width={note.duration === '1' ? 1.7 : 1.4}
          />

          <!-- Stem -->
          {#if note.duration !== '1'}
            {@const sx = stemUp ? nx + NRX - 1 : nx - NRX + 1}
            {@const sy2 = stemUp ? noteYv - SL : noteYv + SL}
            <line x1={sx} y1={noteYv} x2={sx} y2={sy2} stroke={col} stroke-width="1.3"/>

            <!-- Flag(s) -->
            {#if note.duration === '8' || note.duration === '16'}
              {#if stemUp}
                <path d={`M ${sx} ${sy2} C ${sx+13} ${sy2+9} ${sx+11} ${sy2+20} ${sx} ${sy2+24}`}
                  fill="none" stroke={col} stroke-width="1.4" stroke-linecap="round"/>
                {#if note.duration === '16'}
                  <path d={`M ${sx} ${sy2+11} C ${sx+13} ${sy2+20} ${sx+11} ${sy2+31} ${sx} ${sy2+35}`}
                    fill="none" stroke={col} stroke-width="1.4" stroke-linecap="round"/>
                {/if}
              {:else}
                <path d={`M ${sx} ${sy2} C ${sx+13} ${sy2-9} ${sx+11} ${sy2-20} ${sx} ${sy2-24}`}
                  fill="none" stroke={col} stroke-width="1.4" stroke-linecap="round"/>
                {#if note.duration === '16'}
                  <path d={`M ${sx} ${sy2-11} C ${sx+13} ${sy2-20} ${sx+11} ${sy2-31} ${sx} ${sy2-35}`}
                    fill="none" stroke={col} stroke-width="1.4" stroke-linecap="round"/>
                {/if}
              {/if}
            {/if}
          {/if}

          <!-- Dot -->
          {#if note.dotted}
            <circle cx={nx+NRX+5} cy={noteYv-2} r={2} fill={col}/>
          {/if}
        {/if}

        <!-- Invisible hit area -->
        <rect x={nx-13} y={noteYv-15} width={26} height={30} fill="transparent"/>
      </g>
    {/each}

    <!-- Cursor (blinking line at end of active staff) -->
    {#if mi === staff.measures.length - 1 && app.activeStaffId === staff.id}
      {@const cx = noteX(measure, measure.notes.length, mLeft, firstM)}
      <line x1={cx} y1={lY(0)-4} x2={cx} y2={lY(4)+4}
        stroke="var(--accent)" stroke-width="1.5" opacity="0.65" class="cursor-blink"/>
    {/if}
  {/each}

  <!-- Final double barline -->
  <line x1={endX} y1={lY(0)} x2={endX} y2={lY(4)} stroke="var(--ink)" stroke-width="1.2"/>
  <line x1={endX+4} y1={lY(0)} x2={endX+4} y2={lY(4)} stroke="var(--ink)" stroke-width="3.5"/>
</svg>
