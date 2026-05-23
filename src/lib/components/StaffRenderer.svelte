<script lang="ts">
  import type { Staff, Sheet, Measure, Note, Accidental, Duration } from '$lib/music';
  import { noteToStaffStep, staffStepToNote, durationToBeats, getMeasureCapacity, midiToNoteInKey, noteToMidiInKey, getBeamGroupBeats, BEAT_EPS, getNoteOnsetBeatsForVoice, getChordRange, measureUsedBeatsForVoice } from '$lib/music';
  import { app } from '$lib/state.svelte';
  import { playMidi } from '$lib/audio';

  interface Props {
    staff: Staff;
    sheet: Sheet;
    isFirst?: boolean;
    onNoteClick?: (staffId: string, measureId: string, noteId: string) => void;
    onMeasureClick?: (staffId: string, measureId: string) => void;
    compact?: boolean;
    screenSize?: 'mobile' | 'tablet' | 'desktop';
  }

  let { staff, sheet, isFirst = false, onNoteClick, onMeasureClick, compact = false, screenSize = 'desktop' }: Props = $props();

  const isMobile = $derived(screenSize === 'mobile');
  type NoteDragState = {
    pointerId: number;
    measureId: string;
    noteId: string;
    voice: 1 | 2;
    startY: number;
    baseStep: number;
    lastStep: number;
    accidental: '#' | 'b' | '';
    dragging: boolean;
  };
  let noteDrag = $state<NoteDragState | null>(null);
  let suppressClickNoteId = $state<string | null>(null);

  const lineSpacingByDensity = { tight: 8, normal: 10, loose: 12 } as const;
  const beatWidthByDensity = { tight: 26, normal: 30, loose: 34 } as const;
  const hasGrandStaff = $derived(!!staff.voice2Clef);
  const LS = $derived(compact ? 9 : lineSpacingByDensity[app.staffDensity]);
  const ST = $derived(compact ? 38 : Math.round(4.2 * LS));     // staff top
  const GRAND_GAP = $derived(compact ? Math.round(5 * LS) : Math.round(6 * LS));
  const ST2 = $derived(ST + (4 * LS) + GRAND_GAP);
  const HS = $derived(LS / 2);                                  // half step
  const BW = $derived(isMobile ? 22 : compact ? 24 : beatWidthByDensity[app.staffDensity]); // beat width (quarter note)
  const NRX = $derived(compact ? 5.1 : 6.3);                   // notehead rx
  const NRY = $derived(compact ? 2.8 : 3.45);                  // notehead ry
  const SL = $derived(compact ? 26 : 32);                      // stem length
  const BLW = 2;                                                // barline width
  const STEM_W = $derived(compact ? 1.0 : 1.4);                // stem thickness
  const REPEAT_W = $derived(compact ? 10 : 12);

  // Header geometry: clef, key signature, time signature, then playable measure space.
  const CLEF_END_X = $derived(Math.round(4.4 * LS));
  const KS_W = $derived(Math.round(LS * 0.95));
  const TS_W = $derived(Math.round(LS * 1.7));
  const KEY_TS_GAP = $derived(Math.round(LS * 0.8));
  const POST_TS_GAP = $derived(Math.round(LS * 2.0));
  const TIME_X = $derived(CLEF_END_X + Math.abs(sheet.keySignature) * KS_W + KEY_TS_GAP + TS_W / 2);
  const HW = $derived(TIME_X + TS_W / 2 + POST_TS_GAP);

  // Step positions for key signature accidentals (steps from bottom staff line)
  const SHARP_STEPS_TREBLE = [8, 5, 9, 6, 3, 7, 4];
  const FLAT_STEPS_TREBLE  = [4, 7, 3, 6, 2, 5, 1];
  const SHARP_STEPS_BASS   = [6, 3, 7, 4, 1, 5, 2];
  const FLAT_STEPS_BASS    = [2, 5, 1, 4, 0, 3, -1];

  const STAFF_H = $derived((hasGrandStaff ? ST2 : ST) + 4 * LS + (compact ? 24 : Math.round(3 * LS)));
  const LW = $derived(NRX * 2 + 4);           // ledger line width

  function voiceClef(voice: 1 | 2): 'treble' | 'bass' {
    return voice === 2 && staff.voice2Clef ? staff.voice2Clef : staff.clef;
  }

  function displayVoice(note: Pick<Note, 'voice'>): 1 | 2 {
    return (note.voice ?? 1) as 1 | 2;
  }

  function activeDisplayVoice(): 1 | 2 {
    return hasGrandStaff && app.selectedVoice === 2 ? 2 : 1;
  }

  function lY(i: number, voice: 1 | 2 = 1) {
    const top = voice === 2 && hasGrandStaff ? ST2 : ST;
    return top + i * LS;
  }

  function botLine(voice: 1 | 2 = 1) { return lY(4, voice); }
  function nY(step: number, voice: 1 | 2 = 1) { return botLine(voice) - step * HS; }
  function systemTopY(): number { return lY(0, 1); }
  function systemBottomY(): number { return lY(4, hasGrandStaff ? 2 : 1); }
  function up(step: number) { return step < 4; }
  function noteHeadRx(duration: Duration): number { return duration === '1' ? NRX * 1.14 : NRX; }
  function noteHeadRy(duration: Duration): number { return duration === '1' ? NRY * 1.08 : NRY; }
  function isOpenNote(duration: Duration): boolean { return duration === '1' || duration === '2'; }
  function openNoteFill(duration: Duration, color: string): string { return isOpenNote(duration) ? 'var(--surface)' : color; }
  function stemXFor(x: number, stemUp: boolean): number { return stemUp ? x + NRX - 0.7 : x - NRX + 0.7; }

  function noteOffset(m: Measure, first: boolean): number {
    return (first ? HW : BLW + 6) + (m.repeatStart ? REPEAT_W : 0);
  }

  function mW(m: Measure, first: boolean) {
    return getMeasureCapacity(sheet.timeSignature) * BW
      + (first ? HW : BLW + 6)
      + (m.repeatStart ? REPEAT_W : 0)
      + (m.repeatEnd ? REPEAT_W : 0);
  }

  const totalW = $derived(
    staff.measures.reduce((acc, m, i) => acc + mW(m, isFirst && i === 0), 0) + (previewAddsMeasure() ? mW({ id: 'preview', notes: [] }, false) : 0) + BLW + 40
  );

  const endX = $derived(
    staff.measures.reduce((acc, m, i) => acc + mW(m, isFirst && i === 0), 0) + (previewAddsMeasure() ? mW({ id: 'preview', notes: [] }, false) : 0)
  );

  const cursorMeasureId = $derived.by(() => {
    if (app.activeStaffId !== staff.id) return null;
    const activeMid = app.activeMeasureId;
    const selected = activeMid && staff.measures.some(m => m.id === activeMid) ? activeMid : null;
    return selected ?? staff.measures[staff.measures.length - 1]?.id ?? null;
  });

  const lastMeasureId = $derived(staff.measures[staff.measures.length - 1]?.id ?? null);

  const previewNote = $derived.by(() => {
    if (app.activeStaffId !== staff.id) return null;
    if (app.isRest) return { rest: true as const, note: null };
    if (app.hoveredMidi === null) return null;
    return { rest: false as const, note: midiToNoteInKey(app.hoveredMidi, sheet.keySignature) };
  });

  function noteX(measure: Measure, ni: number, mLeft: number, firstM: boolean): number {
    const voice = (measure.notes[ni]?.voice ?? 1) as 1 | 2;
    const onset = getNoteOnsetBeatsForVoice(measure.notes, ni, voice);
    return mLeft + noteOffset(measure, firstM) + onset * BW + BW * 0.15;
  }

  function repeatStartX(mLeft: number, firstM: boolean): number {
    return firstM ? mLeft + HW : mLeft;
  }

  function repeatEndX(measureRight: number): number {
    return measureRight - REPEAT_W;
  }

  function ledgerLines(step: number): number[] {
    const ls: number[] = [];
    for (let s = 10; s <= step; s += 2) ls.push(s);
    for (let s = -2; s >= step; s -= 2) ls.push(s);
    return ls;
  }

  function displayAccidental(note: Pick<Note, 'noteName' | 'accidental' | 'octave'>): Accidental {
    const writtenPitch = noteToMidiInKey(note.noteName, note.accidental, note.octave, sheet.keySignature);
    const keyPitch = noteToMidiInKey(note.noteName, '', note.octave, sheet.keySignature);
    if (writtenPitch === keyPitch) return '';
    return note.accidental;
  }

  function accText(acc: string): string {
    return acc === '#' ? '♯' : acc === 'b' ? '♭' : acc === 'n' ? '♮' : '';
  }

  function accFontSize(acc: Accidental): number {
    if (acc === 'b') return LS * 1.45;
    if (acc === 'n') return LS * 1.35;
    return LS * 1.3;
  }

  // Simple rest paths
  function restPath(dur: string, nx: number, voice: 1 | 2): string | null {
    const mid = nY(4, voice);
    switch (dur) {
      case '1': return `M ${nx-8} ${nY(6, voice)-1} h16 v6 h-16 Z`;
      case '2': return `M ${nx-8} ${nY(5, voice)} h16 v-6 h-16 Z`;
      case '4': return `M ${nx+3} ${mid-12} l-5 7 l7 7 l-7 10 l3 6`;
      case '8': return `M ${nx} ${mid-8} C ${nx+8} ${mid-14} ${nx+10} ${mid-4} ${nx+2} ${mid} L ${nx-3} ${mid+12}`;
      case '16': return `M ${nx} ${mid-8} C ${nx+8} ${mid-14} ${nx+10} ${mid-4} ${nx+2} ${mid} L ${nx+1} ${mid+5} C ${nx+9} ${mid} ${nx+11} ${mid+10} ${nx+3} ${mid+14} L ${nx-2} ${mid+18}`;
      default: return null;
    }
  }

  function restDotY(voice: 1 | 2): number {
    return nY(5, voice);
  }

  function keySigSteps(clef: 'treble' | 'bass', isSharp: boolean): number[] {
    if (isSharp) return clef === 'treble' ? SHARP_STEPS_TREBLE : SHARP_STEPS_BASS;
    return clef === 'treble' ? FLAT_STEPS_TREBLE : FLAT_STEPS_BASS;
  }

  function handleNoteKeydown(e: KeyboardEvent, measureId: string, noteId: string) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    e.stopPropagation();
    onNoteClick?.(staff.id, measureId, noteId);
  }

  function handleNoteClick(e: MouseEvent, measureId: string, noteId: string) {
    e.stopPropagation();
    if (suppressClickNoteId) {
      const suppress = suppressClickNoteId;
      suppressClickNoteId = null;
      if (suppress === noteId) return;
    }
    onNoteClick?.(staff.id, measureId, noteId);
  }

  function handleNotePointerDown(e: PointerEvent, measureId: string, note: Note, step: number) {
    if (note.isRest) return;
    e.stopPropagation();
    const target = e.currentTarget as SVGGElement;
    target.setPointerCapture(e.pointerId);
    noteDrag = {
      pointerId: e.pointerId,
      measureId,
      noteId: note.id,
      voice: displayVoice(note),
      startY: e.clientY,
      baseStep: step,
      lastStep: step,
      accidental: note.accidental === '#' || note.accidental === 'b' ? note.accidental : '',
      dragging: false,
    };
  }

  function handleNotePointerMove(e: PointerEvent) {
    const drag = noteDrag;
    if (!drag || drag.pointerId !== e.pointerId) return;

    const targetStep = drag.baseStep + Math.round((drag.startY - e.clientY) / HS);
    if (!drag.dragging) {
      if (targetStep === drag.baseStep) return;
      e.preventDefault();
      if (app.activeStaffId !== staff.id || app.selectedNoteId !== drag.noteId) {
        app.selectNote(staff.id, drag.measureId, drag.noteId);
      }
      app.beginHistoryBatch();
      noteDrag = { ...drag, dragging: true };
    } else {
      e.preventDefault();
    }

    const activeDrag = noteDrag;
    if (!activeDrag || targetStep === activeDrag.lastStep) return;
    const pitch = staffStepToNote(targetStep, voiceClef(activeDrag.voice));
    app.setNotePitch(staff.id, activeDrag.measureId, activeDrag.noteId, pitch.name, activeDrag.accidental, pitch.octave);
    playMidi(noteToMidiInKey(pitch.name, activeDrag.accidental, pitch.octave, sheet.keySignature), 0.45);
    noteDrag = { ...activeDrag, lastStep: targetStep };
  }

  function finishNoteDrag(e: PointerEvent) {
    const drag = noteDrag;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const target = e.currentTarget as SVGGElement;
    if (target.hasPointerCapture(e.pointerId)) target.releasePointerCapture(e.pointerId);
    if (drag.dragging) {
      app.endHistoryBatch();
      suppressClickNoteId = drag.noteId;
    }
    noteDrag = null;
  }

  function cancelNoteDrag(e: PointerEvent) {
    const drag = noteDrag;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const target = e.currentTarget as SVGGElement;
    if (target.hasPointerCapture(e.pointerId)) target.releasePointerCapture(e.pointerId);
    if (drag.dragging) app.endHistoryBatch();
    noteDrag = null;
  }

  function cursorX(measure: Measure, mLeft: number, firstM: boolean): number {
    const selectedNoteIndex = app.selectedNoteId ? measure.notes.findIndex(n => n.id === app.selectedNoteId) : -1;
    const selectedNoteX = selectedNoteIndex >= 0 ? noteX(measure, selectedNoteIndex, mLeft, firstM) : null;
    if (selectedNoteX !== null) return selectedNoteX;
    const voice = app.selectedVoice;
    const onset = measureUsedBeatsForVoice(measure.notes, voice);
    return mLeft + noteOffset(measure, firstM) + onset * BW + BW * 0.15;
  }

  function virtualPreviewX(): number {
    return noteX({ id: 'preview', notes: [] }, 0, previewMeasureLeft(), false);
  }

  function previewMeasureLeft(): number {
    return staff.measures.reduce((a, m, i) => a + mW(m, isFirst && i === 0), 0);
  }

  function previewAddsMeasure(): boolean {
    if (app.activeStaffId !== staff.id) return false;
    if (app.selectedNoteId || app.selectedMeasureExplicit) return false;
    if (cursorMeasureId !== lastMeasureId) return false;
    const measure = staff.measures.find(m => m.id === cursorMeasureId);
    if (!measure) return false;
    const cap = getMeasureCapacity(sheet.timeSignature);
    const voice = app.selectedVoice;
    const used = measureUsedBeatsForVoice(measure.notes, voice);
    const need = durationToBeats(app.selectedDuration, app.isDotted);
    return used > 0 && used + need > cap + 0.001;
  }

  type BeamStem = {
    stemUp: boolean;
    stemX: number;
    stemEndY: number;
    beamed: boolean;
  };

  type BeamGroup = {
    noteIds: string[];
    x1: number;
    x2: number;
    y: number;
    secondary: Array<{ x1: number; x2: number; y: number }>;
    hooks: Array<{ x1: number; x2: number; y: number }>;
  };

  function beamable(note: Note): note is Note & { duration: '8' | '16' } {
    return !note.chord && !note.isRest && !note.dotted && (note.duration === '8' || note.duration === '16');
  }

  function beamSlot(startBeat: number): number {
    const groupBeats = getBeamGroupBeats(sheet.timeSignature);
    return Math.floor((startBeat + BEAT_EPS) / groupBeats);
  }

  function staysInBeamSlot(startBeat: number, beats: number): boolean {
    const groupBeats = getBeamGroupBeats(sheet.timeSignature);
    const slotStart = beamSlot(startBeat) * groupBeats;
    return startBeat + beats <= slotStart + groupBeats + BEAT_EPS;
  }

  function buildBeamLayout(measure: Measure, mLeft: number, firstM: boolean): { groups: BeamGroup[]; stems: Map<string, BeamStem> } {
    const groups: BeamGroup[] = [];
    const stems = new Map<string, BeamStem>();
    let current: Array<{ note: Note & { duration: '8' | '16' }; index: number }> = [];
    let currentSlot: number | null = null;
    let beat = 0;

    function flush() {
      if (current.length < 2) {
        current = [];
        currentSlot = null;
        return;
      }

      const avgStep = current.reduce((sum, item) => sum + noteToStaffStep(item.note.noteName, item.note.octave, staff.clef), 0) / current.length;
      const stemUp = avgStep < 4;
      const prepared = current.map((item) => {
        const x = noteX(measure, item.index, mLeft, firstM);
        const step = noteToStaffStep(item.note.noteName, item.note.octave, staff.clef);
        const y = nY(step, 1);
        return {
          item,
          x,
          y,
          stemX: stemXFor(x, stemUp),
        };
      });
      const beamY = stemUp
        ? Math.min(...prepared.map(n => n.y - SL))
        : Math.max(...prepared.map(n => n.y + SL));
      const secondY = beamY + (stemUp ? 6 : -6);

      const noteIds = prepared.map(n => n.item.note.id);
      for (const n of prepared) {
        const range = getChordRange(measure.notes, n.item.index);
        for (let i = range.start; i <= range.end; i++) {
          const chordNote = measure.notes[i];
          const x = noteX(measure, i, mLeft, firstM);
          stems.set(chordNote.id, {
            stemUp,
            stemX: stemXFor(x, stemUp),
            stemEndY: beamY,
            beamed: true,
          });
        }
      }

      const secondary: BeamGroup['secondary'] = [];
      const hooks: BeamGroup['hooks'] = [];
      let runStart = -1;
      for (let i = 0; i <= prepared.length; i++) {
        const is16 = i < prepared.length && prepared[i].item.note.duration === '16';
        if (is16 && runStart < 0) runStart = i;
        if ((!is16 || i === prepared.length) && runStart >= 0) {
          const runEnd = i - 1;
          if (runEnd > runStart) {
            secondary.push({ x1: prepared[runStart].stemX, x2: prepared[runEnd].stemX, y: secondY });
          } else {
            const hook = compact ? 7 : 9;
            const only = prepared[runStart];
            if (runStart === 0 && prepared[runStart + 1]) {
              hooks.push({ x1: only.stemX, x2: only.stemX + hook, y: secondY });
            } else {
              hooks.push({ x1: only.stemX - hook, x2: only.stemX, y: secondY });
            }
          }
          runStart = -1;
        }
      }

      groups.push({
        noteIds,
        x1: prepared[0].stemX,
        x2: prepared[prepared.length - 1].stemX,
        y: beamY,
        secondary,
        hooks,
      });
      current = [];
      currentSlot = null;
    }

    measure.notes.forEach((note, index) => {
      if ((note.voice ?? 1) === 2) return;
      if (note.chord) return;
      const beats = durationToBeats(note.duration, note.dotted);
      if (!beamable(note) || !staysInBeamSlot(beat, beats)) {
        flush();
        beat += beats;
        return;
      }

      const slot = beamSlot(beat);
      if (currentSlot !== null && currentSlot !== slot) flush();
      currentSlot = slot;
      current.push({ note, index });
      beat += beats;
    });
    flush();

    return { groups, stems };
  }
</script>

<svg
  width={totalW}
  height={STAFF_H}
  style="display: block; cursor: pointer; overflow: visible;"
  role="img"
  aria-label={hasGrandStaff ? 'Grand staff' : `${staff.clef} clef staff`}
>
  {#snippet renderSheetPreview(px: number)}
    {@const previewVoice = activeDisplayVoice()}
    <g class="sheet-preview" opacity="0.42" pointer-events="none">
      {#if previewNote?.rest}
        {@const rp = restPath(app.selectedDuration, px, previewVoice)}
        {#if rp}
          {#if app.selectedDuration === '4' || app.selectedDuration === '8' || app.selectedDuration === '16'}
            <path d={rp} fill="none" stroke="var(--accent)" stroke-width="1.8" stroke-linecap="round"/>
          {:else}
              <path d={rp} fill="var(--accent)"/>
          {/if}
        {/if}
        {#if app.isDotted}
          <circle cx={px+NRX+7} cy={restDotY(previewVoice)} r={2} fill="var(--accent)"/>
        {/if}
      {:else if previewNote?.note}
        {@const pStep = noteToStaffStep(previewNote.note.name, previewNote.note.octave, voiceClef(previewVoice))}
        {@const py = nY(pStep, previewVoice)}
        {@const pUp = previewVoice === 2 ? false : up(pStep)}
        {#each ledgerLines(pStep) as ls}
          <line x1={px - LW/2} y1={nY(ls, previewVoice)} x2={px + LW/2} y2={nY(ls, previewVoice)}
            stroke="var(--accent)" stroke-width="1.4"/>
        {/each}
        {@const previewAcc = displayAccidental({ noteName: previewNote.note.name, accidental: previewNote.note.accidental, octave: previewNote.note.octave })}
        {#if previewAcc}
          <text x={px-NRX-7} y={py+NRY}
            font-size={accFontSize(previewAcc)} fill="var(--accent)" text-anchor="middle"
            font-family="'Times New Roman',serif" style="user-select:none;"
          >{accText(previewAcc)}</text>
        {/if}
        <ellipse
          cx={px} cy={py} rx={noteHeadRx(app.selectedDuration)} ry={noteHeadRy(app.selectedDuration)}
          transform={`rotate(-20,${px},${py})`}
          fill={openNoteFill(app.selectedDuration, 'var(--accent)')}
          stroke="var(--accent)"
          stroke-width={app.selectedDuration === '1' ? 1.7 : 1.4}
        />
        {#if app.selectedDuration !== '1'}
          {@const psx = stemXFor(px, pUp)}
          {@const psy2 = pUp ? py - SL : py + SL}
          <line x1={psx} y1={py} x2={psx} y2={psy2} stroke="var(--accent)" stroke-width={STEM_W}/>
        {/if}
        {#if app.isDotted}
          <circle cx={px+NRX+5} cy={py-2} r={2} fill="var(--accent)"/>
        {/if}
      {/if}
    </g>
  {/snippet}

  <!-- 5 staff lines -->
  {#each [1, ...(hasGrandStaff ? [2] : [])] as staffVoice}
    {#each [0,1,2,3,4] as li}
      <line x1={0} y1={lY(li, staffVoice as 1 | 2)} x2={totalW} y2={lY(li, staffVoice as 1 | 2)}
        stroke="var(--staff-line)" stroke-width="0.9"
        vector-effect="non-scaling-stroke"/>
    {/each}
  {/each}

  <!-- Clef on first measure. Bravura SMuFL font anchors clef baseline on its referenced staff line. -->
  {#if isFirst}
    {#if voiceClef(1) === 'treble'}
      <!-- SMuFL U+E050: G-clef. Baseline on G4 = lY(3). -->
      <text
        x={6} y={lY(3, 1)}
        font-size={4 * LS}
        font-family="Bravura, 'Bravura Text', BravuraText, 'Times New Roman', serif"
        fill="var(--ink)"
        style="user-select:none;"
      >&#xE050;</text>
    {:else}
      <!-- SMuFL U+E062: F-clef. Baseline on F3 = lY(1). -->
      <text
        x={6} y={lY(1, 1)}
        font-size={4 * LS}
        font-family="Bravura, 'Bravura Text', BravuraText, 'Times New Roman', serif"
        fill="var(--ink)"
        style="user-select:none;"
      >&#xE062;</text>
    {/if}

    {#if hasGrandStaff}
      {#if voiceClef(2) === 'treble'}
        <text
          x={6} y={lY(3, 2)}
          font-size={4 * LS}
          font-family="Bravura, 'Bravura Text', BravuraText, 'Times New Roman', serif"
          fill="var(--ink)"
          style="user-select:none;"
        >&#xE050;</text>
      {:else}
        <text
          x={6} y={lY(1, 2)}
          font-size={4 * LS}
          font-family="Bravura, 'Bravura Text', BravuraText, 'Times New Roman', serif"
          fill="var(--ink)"
          style="user-select:none;"
        >&#xE062;</text>
      {/if}
    {/if}

    <!-- Key signature: SMuFL U+E262 sharp / U+E260 flat. Baseline sits on the relevant staff step. -->
    {#if sheet.keySignature !== 0}
      {@const count = Math.abs(sheet.keySignature)}
      {@const isSharp = sheet.keySignature > 0}
      {@const topSteps = keySigSteps(voiceClef(1), isSharp)}
      {#each Array(count) as _, i}
        <text
          x={CLEF_END_X + i * KS_W + KS_W * 0.5}
          y={nY(topSteps[i], 1)}
          font-size={4 * LS}
          fill="var(--ink)"
          text-anchor="middle"
          font-family="Bravura, 'Bravura Text', BravuraText, serif"
          style="user-select: none;"
        >{isSharp ? '\u{E262}' : '\u{E260}'}</text>
      {/each}
      {#if hasGrandStaff}
        {@const bottomSteps = keySigSteps(voiceClef(2), isSharp)}
        {#each Array(count) as _, i}
          <text
            x={CLEF_END_X + i * KS_W + KS_W * 0.5}
            y={nY(bottomSteps[i], 2)}
            font-size={4 * LS}
            fill="var(--ink)"
            text-anchor="middle"
            font-family="Bravura, 'Bravura Text', BravuraText, serif"
            style="user-select: none;"
          >{isSharp ? '\u{E262}' : '\u{E260}'}</text>
        {/each}
      {/if}
    {/if}

    <!-- Time signature: SMuFL U+E080..U+E089. Top digit on B4 (lY(2) - LS), bottom on D4 (lY(2) + LS). -->
    {@const tsNum = sheet.timeSignature[0]}
    {@const tsDen = sheet.timeSignature[1]}
    <text x={TIME_X} y={lY(1, 1)}
      font-size={4 * LS} fill="var(--ink)"
      font-family="Bravura, 'Bravura Text', BravuraText, serif" text-anchor="middle"
      style="user-select:none;">{String.fromCodePoint(0xE080 + tsNum)}</text>
    <text x={TIME_X} y={lY(3, 1)}
      font-size={4 * LS} fill="var(--ink)"
      font-family="Bravura, 'Bravura Text', BravuraText, serif" text-anchor="middle"
      style="user-select:none;">{String.fromCodePoint(0xE080 + tsDen)}</text>
    {#if hasGrandStaff}
      <text x={TIME_X} y={lY(1, 2)}
        font-size={4 * LS} fill="var(--ink)"
        font-family="Bravura, 'Bravura Text', BravuraText, serif" text-anchor="middle"
        style="user-select:none;">{String.fromCodePoint(0xE080 + tsNum)}</text>
      <text x={TIME_X} y={lY(3, 2)}
        font-size={4 * LS} fill="var(--ink)"
        font-family="Bravura, 'Bravura Text', BravuraText, serif" text-anchor="middle"
        style="user-select:none;">{String.fromCodePoint(0xE080 + tsDen)}</text>
    {/if}
  {/if}

  <!-- Measures -->
  {#each staff.measures as measure, mi}
    {@const firstM = isFirst && mi === 0}
    {@const mLeft = staff.measures.slice(0, mi).reduce((a, m, i) => a + mW(m, isFirst && i === 0), 0)}
    {@const prevMeasure = mi > 0 ? staff.measures[mi - 1] : null}

    <!-- Barline (not before very first measure) -->
    {#if (mi > 0 || !isFirst) && !prevMeasure?.repeatEnd && !measure.repeatStart}
      <line x1={mLeft} y1={systemTopY()} x2={mLeft} y2={systemBottomY()}
        stroke="var(--ink)" stroke-width="1.2"
        vector-effect="non-scaling-stroke"/>
    {/if}

    {@const measureRight = mLeft + mW(measure, firstM)}
    {@const measureBodyX = mLeft + noteOffset(measure, firstM) - (measure.repeatStart ? REPEAT_W : 0)}
    {@const measureBodyW = Math.max(18, measureRight - measureBodyX - 4)}
    {@const measureSelected = app.activeStaffId === staff.id && app.selectedMeasureExplicit && app.selectedMeasureId === measure.id && !app.selectedNoteId}

    {#if measure.repeatStart}
      {@const rx = repeatStartX(mLeft, firstM)}
      <g aria-label="Start repeat">
        <line x1={rx} y1={systemTopY()} x2={rx} y2={systemBottomY()} stroke="var(--ink)" stroke-width="3" vector-effect="non-scaling-stroke"/>
        <line x1={rx + 4} y1={systemTopY()} x2={rx + 4} y2={systemBottomY()} stroke="var(--ink)" stroke-width="1.1" vector-effect="non-scaling-stroke"/>
        <circle cx={rx + 8.5} cy={nY(5, 1)} r={1.8} fill="var(--ink)"/>
        <circle cx={rx + 8.5} cy={nY(3, 1)} r={1.8} fill="var(--ink)"/>
        {#if hasGrandStaff}
          <circle cx={rx + 8.5} cy={nY(5, 2)} r={1.8} fill="var(--ink)"/>
          <circle cx={rx + 8.5} cy={nY(3, 2)} r={1.8} fill="var(--ink)"/>
        {/if}
      </g>
    {/if}

    <rect
      role="button"
      tabindex="0"
      x={measureBodyX}
      y={systemTopY() - (compact ? 7 : 9)}
      width={measureBodyW}
      height={(systemBottomY() - systemTopY()) + (compact ? 14 : 18)}
      rx={compact ? 4 : 6}
      class="measure-hit"
      class:measure-selected={measureSelected}
      onclick={(e) => { e.stopPropagation(); onMeasureClick?.(staff.id, measure.id); }}
      onkeydown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        e.stopPropagation();
        onMeasureClick?.(staff.id, measure.id);
      }}
      aria-label="Select measure"
    />

    <!-- Notes -->
    {@const beamLayout = buildBeamLayout(measure, mLeft, firstM)}
    {#each measure.notes as note, ni}
      {@const nx = noteX(measure, ni, mLeft, firstM)}
      {@const noteVoice = displayVoice(note)}
      {@const step = noteToStaffStep(note.noteName, note.octave, voiceClef(noteVoice))}
      {@const noteYv = nY(step, noteVoice)}
      {@const hitY = note.isRest ? nY(4, noteVoice) : noteYv}
      {@const beamStem = beamLayout.stems.get(note.id)}
      {@const stemUp = noteVoice === 2 ? false : (beamStem?.stemUp ?? up(step))}
      {@const sel = app.selectedNoteId === note.id}
      {@const playing = app.playingNoteId === note.id || app.playingNoteIds.includes(note.id)}
      {@const baseCol = noteVoice === 2 ? 'oklch(50% 0.14 25)' : 'var(--ink)'}
      {@const selAccent = noteVoice === 2 ? 'oklch(62% 0.22 25)' : 'var(--accent)'}
      {@const col = (sel || playing) ? selAccent : baseCol}

      <g
        role="button"
        tabindex="0"
        onclick={(e) => handleNoteClick(e, measure.id, note.id)}
        onkeydown={(e) => handleNoteKeydown(e, measure.id, note.id)}
        onpointerdown={(e) => handleNotePointerDown(e, measure.id, note, step)}
        onpointermove={handleNotePointerMove}
        onpointerup={finishNoteDrag}
        onpointercancel={cancelNoteDrag}
        style="cursor: pointer; touch-action: none;"
        aria-label={note.isRest ? 'Rest' : `${note.noteName}${note.accidental}${note.octave}`}
        class:playing={playing && !sel}
      >
        {#if note.isRest}
          {@const rp = restPath(note.duration, nx, noteVoice)}
          {#if rp}
            {#if note.duration === '4' || note.duration === '8' || note.duration === '16'}
              <path d={rp} fill="none" stroke={col} stroke-width="1.8" stroke-linecap="round"/>
            {:else}
              <path d={rp} fill={col}/>
            {/if}
          {/if}
          {#if note.dotted}
            <circle cx={nx+NRX+7} cy={restDotY(noteVoice)} r={2} fill={col}/>
          {/if}
        {:else}
          <!-- Ledger lines -->
          {#each ledgerLines(step) as ls}
            <line x1={nx - LW/2} y1={nY(ls, noteVoice)} x2={nx + LW/2} y2={nY(ls, noteVoice)}
              stroke={col} stroke-width="1.4"/>
          {/each}

          <!-- Accidental -->
          {@const noteAcc = displayAccidental(note)}
          {#if noteAcc}
            <text x={nx-NRX-7} y={noteYv+NRY}
              font-size={accFontSize(noteAcc)} fill={col} text-anchor="middle"
              font-family="'Times New Roman',serif" style="user-select:none;"
            >{accText(noteAcc)}</text>
          {/if}

          <!-- Selected halo -->
          {#if sel}
          <ellipse
            class="selection-halo"
            cx={nx} cy={noteYv}
            rx={noteHeadRx(note.duration) + 5} ry={noteHeadRy(note.duration) + 5}
            fill={`color-mix(in oklch, ${selAccent} 22%, transparent)`}
          />
          {/if}

          <!-- Notehead -->
          <ellipse
            cx={nx} cy={noteYv} rx={noteHeadRx(note.duration)} ry={noteHeadRy(note.duration)}
            transform={`rotate(-20,${nx},${noteYv})`}
            fill={openNoteFill(note.duration, col)}
            stroke={col}
            stroke-width={note.duration === '1' ? 1.7 : 1.4}
          />

          <!-- Stem -->
          {#if note.duration !== '1'}
            {@const sx = beamStem?.stemX ?? stemXFor(nx, stemUp)}
            {@const sy2 = beamStem?.stemEndY ?? (stemUp ? noteYv - SL : noteYv + SL)}
            <line x1={sx} y1={noteYv} x2={sx} y2={sy2} stroke={col} stroke-width={STEM_W}/>

            <!-- Flag(s) -->
            {#if (note.duration === '8' || note.duration === '16') && !beamStem?.beamed}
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

        <!-- Invisible hit area (larger for better touch) -->
        <rect x={nx-16} y={hitY-19} width={32} height={38} fill="transparent" class="note-hit"/>
      </g>
    {/each}

    <!-- Beams: eighth notes get one beam, sixteenth-note runs get second beam/hooks inside each beat group. -->
    {#each beamLayout.groups as beam}
      {@const beamActive = beam.noteIds.some(id => app.selectedNoteId === id || app.playingNoteId === id || app.playingNoteIds.includes(id))}
      {@const beamCol = beamActive ? 'var(--accent)' : 'var(--ink)'}
      <line x1={beam.x1} y1={beam.y} x2={beam.x2} y2={beam.y}
        stroke={beamCol} stroke-width={compact ? 3.2 : 4.2} stroke-linecap="butt"/>
      {#each beam.secondary as seg}
        <line x1={seg.x1} y1={seg.y} x2={seg.x2} y2={seg.y}
          stroke={beamCol} stroke-width={compact ? 2.6 : 3.4} stroke-linecap="butt"/>
      {/each}
      {#each beam.hooks as hook}
        <line x1={hook.x1} y1={hook.y} x2={hook.x2} y2={hook.y}
          stroke={beamCol} stroke-width={compact ? 2.6 : 3.4} stroke-linecap="butt"/>
      {/each}
    {/each}

    {#if measure.repeatEnd}
      {@const rx = repeatEndX(measureRight)}
      <g aria-label="End repeat">
        <circle cx={rx - 4.5} cy={nY(5, 1)} r={1.8} fill="var(--ink)"/>
        <circle cx={rx - 4.5} cy={nY(3, 1)} r={1.8} fill="var(--ink)"/>
        {#if hasGrandStaff}
          <circle cx={rx - 4.5} cy={nY(5, 2)} r={1.8} fill="var(--ink)"/>
          <circle cx={rx - 4.5} cy={nY(3, 2)} r={1.8} fill="var(--ink)"/>
        {/if}
        <line x1={rx} y1={systemTopY()} x2={rx} y2={systemBottomY()} stroke="var(--ink)" stroke-width="1.1" vector-effect="non-scaling-stroke"/>
        <line x1={rx + 4} y1={systemTopY()} x2={rx + 4} y2={systemBottomY()} stroke="var(--ink)" stroke-width="3" vector-effect="non-scaling-stroke"/>
      </g>
    {/if}

    <!-- Cursor (blinking line at selected insertion point) -->
    {#if measure.id === cursorMeasureId}
      {@const cx = previewAddsMeasure() ? virtualPreviewX() : cursorX(measure, mLeft, firstM)}
      {@const cursorVoice = activeDisplayVoice()}
      <line x1={cx} y1={lY(0, cursorVoice)-4} x2={cx} y2={lY(4, cursorVoice)+4}
        stroke="var(--accent)" stroke-width="2" opacity="0.75" class="cursor-blink"
        style="filter: drop-shadow(0 0 4px color-mix(in oklch, var(--accent) 35%, transparent));"/>
      {#if previewNote && !previewAddsMeasure()}
        {@render renderSheetPreview(cx)}
      {/if}
    {/if}
  {/each}

  {#if previewAddsMeasure()}
    {@const nextLeft = previewMeasureLeft()}
    <line x1={nextLeft} y1={systemTopY()} x2={nextLeft} y2={systemBottomY()}
      stroke="var(--ink)" stroke-width="1.2"
      vector-effect="non-scaling-stroke"/>
    {#if previewNote}
      {@render renderSheetPreview(virtualPreviewX())}
    {/if}
  {/if}

  <!-- Final double barline -->
  {#if !staff.measures[staff.measures.length - 1]?.repeatEnd}
    <line x1={endX} y1={systemTopY()} x2={endX} y2={systemBottomY()} stroke="var(--ink)" stroke-width="1.1"
      vector-effect="non-scaling-stroke"/>
    <line x1={endX+4} y1={systemTopY()} x2={endX+4} y2={systemBottomY()} stroke="var(--ink)" stroke-width="3"
      vector-effect="non-scaling-stroke"/>
  {/if}

</svg>

<style>
  .cursor-blink {
    animation: blink 1s step-end infinite;
  }

  @keyframes blink {
    0%, 100% { opacity: 0.75; }
    50% { opacity: 0; }
  }

  .playing {
    animation: pulse-note 400ms ease-in-out infinite alternate;
  }

  .measure-hit {
    fill: transparent;
    stroke: transparent;
    stroke-width: 1.2;
    cursor: pointer;
    outline: none;
  }

  .measure-hit:hover,
  .measure-hit:focus-visible {
    fill: color-mix(in oklch, var(--accent) 8%, transparent);
    stroke: color-mix(in oklch, var(--accent) 34%, transparent);
  }

  .measure-hit.measure-selected {
    fill: color-mix(in oklch, var(--accent) 13%, transparent);
    stroke: color-mix(in oklch, var(--accent) 62%, transparent);
  }

  @keyframes pulse-note {
    from { opacity: 0.6; }
    to   { opacity: 1.0; }
  }
</style>
