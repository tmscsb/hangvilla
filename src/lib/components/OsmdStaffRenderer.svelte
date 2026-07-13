<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { app } from '$lib/state.svelte';
  import { buildStaffMusicXml } from '$lib/musicxml';
  import {
    createEmptyMeasure,
    durationToBeats,
    getMeasureCapacity,
    measureUsedBeatsForVoice,
    midiToNoteInKey,
    noteToStaffStep,
    noteToMidiInKey,
    staffStepToNote,
    type Duration,
    type Measure,
    type Note,
    type Sheet,
    type Staff,
  } from '$lib/music';
  import { playMidi } from '$lib/audio';

  interface Props {
    staff: Staff;
    sheet: Sheet;
    onNoteClick?: (staffId: string, measureId: string, noteId: string) => void;
    onMeasureClick?: (staffId: string, measureId: string) => void;
  }

  type DomRectBox = {
    left: number;
    top: number;
    width: number;
    height: number;
    centerX: number;
    centerY: number;
  };

  type MeasureOverlay = {
    id: string;
    measureId: string;
    measureIndex: number;
    rect: DomRectBox;
    virtual: boolean;
  };

  type NoteOverlay = {
    id: string;
    measureId: string;
    measureIndex: number;
    voice: 1 | 2;
    isRest: boolean;
    rect: DomRectBox;
    timingX: number;
  };

  type PaddingOverlay = {
    measureId: string;
    measureIndex: number;
    voice: 1 | 2;
    timingX: number;
  };

  type RenderedMeasureGroup = {
    voice: 1 | 2;
    onset: number;
    notes: Note[];
    padding?: boolean;
  };

  type RenderMeasure = {
    measure: Measure;
    sourceMeasureId: string;
    virtual: boolean;
  };

  type NoteDragState = {
    pointerId: number;
    measureId: string;
    noteId: string;
    measureIndex: number;
    startY: number;
    baseStep: number;
    lastStep: number;
    accidental: '#' | 'b' | '';
    dragging: boolean;
  };

  let {
    staff,
    sheet,
    onNoteClick,
    onMeasureClick,
  }: Props = $props();

  let wrapperEl = $state<HTMLDivElement | null>(null);
  let hostEl = $state<HTMLDivElement | null>(null);
  let loading = $state(true);
  let renderError = $state<string | null>(null);
  let measureOverlays = $state<MeasureOverlay[]>([]);
  let noteOverlays = $state<NoteOverlay[]>([]);
  let paddingOverlays = $state<PaddingOverlay[]>([]);
  let noteDrag = $state<NoteDragState | null>(null);
  let suppressClickNoteId = $state<string | null>(null);
  let hoverMeasure = $state<MeasureOverlay | null>(null);
  let renderedMeasures: RenderMeasure[] = [];
  const previewNote = $derived.by(() => {
    if (app.activeStaffId !== staff.id && !hoverMeasure) return null;
    if (app.isRest) return { rest: true as const, note: null };
    if (app.hoveredMidi === null) return null;
    return { rest: false as const, note: midiToNoteInKey(app.hoveredMidi, sheet.keySignature) };
  });

  let osmd: any = null;
  let resizeObserver: ResizeObserver | null = null;
  let renderVersion = 0;
  const STEP_DRAG_PX = 6;
  const REST_SPLIT_CANDIDATES: Array<{ duration: Duration; dotted: boolean; beats: number }> = [
    { duration: '1', dotted: true, beats: 6 },
    { duration: '1', dotted: false, beats: 4 },
    { duration: '2', dotted: true, beats: 3 },
    { duration: '2', dotted: false, beats: 2 },
    { duration: '4', dotted: true, beats: 1.5 },
    { duration: '4', dotted: false, beats: 1 },
    { duration: '8', dotted: true, beats: 0.75 },
    { duration: '8', dotted: false, beats: 0.5 },
    { duration: '16', dotted: true, beats: 0.375 },
    { duration: '16', dotted: false, beats: 0.25 },
  ];
  const renderSignature = $derived.by(() => JSON.stringify({
    title: sheet.title,
    keySignature: sheet.keySignature,
    timeSignature: sheet.timeSignature,
    tempo: sheet.tempo,
    staff,
    activeStaffId: app.activeStaffId,
    selectedDuration: app.selectedDuration,
    selectedVoice: app.selectedVoice,
    isDotted: app.isDotted,
  }));

  $effect(() => {
    renderSignature;
    hostEl;
    void renderOsmd();
  });

  onMount(() => {
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        queueLayoutRefresh();
      });
      if (wrapperEl) resizeObserver.observe(wrapperEl);
      if (hostEl) resizeObserver.observe(hostEl);
    }

    return () => {
      resizeObserver?.disconnect();
      resizeObserver = null;
    };
  });

  function queueLayoutRefresh(): void {
    window.requestAnimationFrame(() => {
      updateOverlayLayout();
    });
  }

  async function renderOsmd(): Promise<void> {
    if (!hostEl || typeof window === 'undefined') return;

    const currentVersion = ++renderVersion;
    loading = true;
    renderError = null;

    try {
      const { OpenSheetMusicDisplay } = await import('opensheetmusicdisplay');
      renderedMeasures = buildRenderMeasures(staff);
      const renderStaff = { ...staff, measures: renderedMeasures.map((entry) => entry.measure) };
      const renderData = buildStaffMusicXml(sheet, renderStaff);

      if (!osmd) {
        osmd = new OpenSheetMusicDisplay(hostEl, {
          autoResize: false,
          backend: 'svg',
          disableCursor: true,
          drawComposer: false,
          drawCredits: false,
          drawLyricist: false,
          drawMeasureNumbers: false,
          drawPartAbbreviations: false,
          drawPartNames: false,
          drawSubtitle: false,
          drawTitle: false,
          drawingParameters: 'compacttight',
          pageFormat: 'Endless',
          renderSingleHorizontalStaffline: true,
          stretchLastSystemLine: false,
        });
      }

      await osmd.load(renderData.xml);
      if (currentVersion !== renderVersion) return;
      osmd.render();
      await tick();

      const svgEl = hostEl.querySelector('svg');
      if (svgEl) {
        svgEl.setAttribute('role', 'img');
        svgEl.classList.add('osmd-svg');
      }

      updateOverlayLayout(renderedMeasures);
      loading = false;
    } catch (error) {
      if (currentVersion !== renderVersion) return;
      renderError = (error as Error).message || 'OSMD render failed';
      measureOverlays = [];
      noteOverlays = [];
      paddingOverlays = [];
      loading = false;
    }
  }

  function updateOverlayLayout(renderEntries = renderedMeasures.length ? renderedMeasures : buildRenderMeasures(staff)): void {
    if (!wrapperEl || !hostEl || !osmd?.GraphicSheet) return;

    const svgEl = hostEl.querySelector('svg');
    if (!(svgEl instanceof SVGSVGElement)) return;

    const wrapperRect = wrapperEl.getBoundingClientRect();
    const svgRect = svgEl.getBoundingClientRect();
    const viewBox = svgEl.viewBox.baseVal;
    const scaleX = viewBox.width ? svgRect.width / viewBox.width : 1;
    const scaleY = viewBox.height ? svgRect.height / viewBox.height : 1;
    const measureList = osmd.GraphicSheet?.MeasureList as any[][] | undefined;
    if (!measureList) return;

    const nextMeasures: MeasureOverlay[] = [];
    const nextNotes: NoteOverlay[] = [];
    const nextPadding: PaddingOverlay[] = [];

    for (let measureIndex = 0; measureIndex < renderEntries.length; measureIndex++) {
      const graphicalMeasure = measureList[measureIndex]?.[0];
      const renderEntry = renderEntries[measureIndex];
      if (!graphicalMeasure || !renderEntry) continue;
      const measureEl = svgEl.querySelector(`.vf-measure[id="${measureIndex + 1}"]`);

      const graphicMeasureRect = toDomRect(
        graphicalMeasure.PositionAndShape?.BoundingRectangle,
        wrapperRect,
        svgRect,
        viewBox,
        scaleX,
        scaleY,
      );
      const domMeasureRect = measureEl ? domNodeToOverlayRect(measureEl, wrapperRect) : null;
      const measureRect = domMeasureRect ?? graphicMeasureRect;
      if (measureRect) {
        nextMeasures.push({
          id: `${renderEntry.sourceMeasureId}:${measureIndex}`,
          measureId: renderEntry.sourceMeasureId,
          measureIndex,
          rect: expandRect(measureRect, 4, 8, 6),
          virtual: renderEntry.virtual,
        });
      }

      const sourceMeasure = renderEntry.measure;
      const renderedGroups = measureEl ? Array.from(measureEl.querySelectorAll<SVGGElement>('.vf-stavenote')) : [];
      const displayGroups = sourceMeasure ? buildRenderedMeasureGroups(sourceMeasure) : [];

      for (let groupIndex = 0; groupIndex < Math.min(renderedGroups.length, displayGroups.length); groupIndex++) {
        const renderedGroup = renderedGroups[groupIndex];
        const group = displayGroups[groupIndex];
        if (!renderedGroup || !group) continue;
        if (group.padding || group.notes.length === 0) {
          const rect = domNodeToOverlayRect(renderedGroup, wrapperRect);
          if (rect) {
            nextPadding.push({
              measureId: renderEntry.sourceMeasureId,
              measureIndex,
              voice: group.voice,
              timingX: rect.centerX,
            });
          }
          continue;
        }

        const onlyNote = group.notes.length === 1 ? group.notes[0] : undefined;
        if (onlyNote) {
          const rect = onlyNote.isRest
            ? domNodeToOverlayRect(renderedGroup, wrapperRect)
            : noteheadRectForGroup(renderedGroup, wrapperRect) ?? domNodeToOverlayRect(renderedGroup, wrapperRect);
          if (!rect) continue;
          nextNotes.push({
            id: onlyNote.id,
            measureId: renderEntry.sourceMeasureId,
            measureIndex,
            voice: group.voice,
            isRest: onlyNote.isRest,
            rect: expandRect(rect, 10, 14, 10),
            timingX: rect.centerX,
          });
          continue;
        }

        const noteheads = Array.from(renderedGroup.querySelectorAll<SVGGElement>('.vf-notehead'))
          .map((el) => ({ el, rect: domNodeToOverlayRect(el, wrapperRect) }))
          .filter((entry): entry is { el: SVGGElement; rect: DomRectBox } => !!entry.rect)
          .sort((left, right) => left.rect.top - right.rect.top);
        const orderedNotes = [...group.notes].sort((left, right) => {
          return noteToMidiInKey(right.noteName, right.accidental, right.octave, sheet.keySignature)
            - noteToMidiInKey(left.noteName, left.accidental, left.octave, sheet.keySignature);
        });

        if (noteheads.length >= orderedNotes.length) {
          for (let noteIndex = 0; noteIndex < orderedNotes.length; noteIndex++) {
            const note = orderedNotes[noteIndex];
            const notehead = noteheads[noteIndex];
            if (!note || !notehead) continue;
            nextNotes.push({
              id: note.id,
              measureId: renderEntry.sourceMeasureId,
              measureIndex,
              voice: group.voice,
              isRest: note.isRest,
              rect: expandRect(notehead.rect, 10, 14, 8),
              timingX: Math.min(...noteheads.map((entry) => entry.rect.centerX)),
            });
          }
          continue;
        }

        const groupRect = domNodeToOverlayRect(renderedGroup, wrapperRect);
        if (!groupRect) continue;
        for (const note of group.notes) {
          nextNotes.push({
            id: note.id,
            measureId: renderEntry.sourceMeasureId,
            measureIndex,
            voice: group.voice,
            isRest: note.isRest,
            rect: expandRect(groupRect, 10, 14, 8),
            timingX: groupRect.centerX,
          });
        }
      }
    }

    measureOverlays = nextMeasures;
    noteOverlays = nextNotes;
    paddingOverlays = nextPadding;
  }

  function toDomRect(
    rect: { x: number; y: number; width: number; height: number } | undefined,
    wrapperRect: DOMRect,
    svgRect: DOMRect,
    viewBox: DOMRectReadOnly | SVGRect,
    scaleX: number,
    scaleY: number,
  ): DomRectBox | null {
    if (!rect || !Number.isFinite(rect.x) || !Number.isFinite(rect.y)) return null;
    const width = Math.max(2, rect.width * scaleX);
    const height = Math.max(2, rect.height * scaleY);
    const left = (svgRect.left - wrapperRect.left) + ((rect.x - viewBox.x) * scaleX);
    const top = (svgRect.top - wrapperRect.top) + ((rect.y - viewBox.y) * scaleY);

    return {
      left,
      top,
      width,
      height,
      centerX: left + width / 2,
      centerY: top + height / 2,
    };
  }

  function expandRect(rect: DomRectBox, minWidth: number, minHeight: number, padding: number): DomRectBox {
    const width = Math.max(minWidth, rect.width + padding);
    const height = Math.max(minHeight, rect.height + padding);
    const left = rect.centerX - (width / 2);
    const top = rect.centerY - (height / 2);
    return {
      left,
      top,
      width,
      height,
      centerX: rect.centerX,
      centerY: rect.centerY,
    };
  }

  function getNoteById(noteId: string): Note | null {
    for (const measure of staff.measures) {
      const note = measure.notes.find((candidate) => candidate.id === noteId);
      if (note) return note;
    }
    return null;
  }

  function effectiveClef(measureIndex: number): Staff['clef'] {
    if (staff.splitAt !== undefined && staff.splitClef && measureIndex >= staff.splitAt) {
      return staff.splitClef;
    }
    return staff.clef;
  }

  function shouldRenderTrailingMeasure(targetStaff = staff): boolean {
    if (app.activeStaffId !== targetStaff.id) return false;
    if (app.selectedNoteId || app.selectedMeasureExplicit) return false;
    const lastMeasure = targetStaff.measures[targetStaff.measures.length - 1];
    if (!lastMeasure) return false;
    const used = measureUsedBeatsForVoice(lastMeasure.notes, app.selectedVoice);
    const need = durationToBeats(app.selectedDuration, app.isDotted);
    return used > 0 && used + need > getMeasureCapacity(sheet.timeSignature) + 0.001;
  }

  function buildRenderMeasures(targetStaff: Staff): RenderMeasure[] {
    const entries = targetStaff.measures.map((measure) => ({
      measure,
      sourceMeasureId: measure.id,
      virtual: false,
    }));
    const lastMeasure = targetStaff.measures[targetStaff.measures.length - 1];
    if (lastMeasure && shouldRenderTrailingMeasure(targetStaff)) {
      entries.push({
        measure: createEmptyMeasure(),
        sourceMeasureId: lastMeasure.id,
        virtual: true,
      });
    }
    return entries;
  }

  function midiForMeasureClick(clientY: number, overlay: MeasureOverlay): number | null {
    if (!wrapperEl) return null;

    const localY = clientY - wrapperEl.getBoundingClientRect().top;
    const lineInset = Math.min(12, Math.max(6, overlay.rect.height * 0.14));
    const topLineY = overlay.rect.top + lineInset;
    const bottomLineY = overlay.rect.top + overlay.rect.height - lineInset;
    const halfStepPx = Math.max(4, (bottomLineY - topLineY) / 8);
    const step = Math.round((bottomLineY - localY) / halfStepPx);
    const pitch = staffStepToNote(step, effectiveClef(overlay.measureIndex));
    return noteToMidiInKey(pitch.name, '', pitch.octave, sheet.keySignature);
  }

  function handleMeasureSelect(event: MouseEvent, overlay: MeasureOverlay): void {
    event.stopPropagation();
    if (!app.recordMode) {
      onMeasureClick?.(staff.id, overlay.measureId);
      return;
    }

    app.selectMeasure(staff.id, overlay.measureId);
    if (app.isRest) {
      app.addRest(staff.id);
      return;
    }

    const midi = midiForMeasureClick(event.clientY, overlay);
    if (midi === null) return;
    app.recordNoteByMidi(staff.id, midi, performance.now(), { replaceSelection: false });
    playMidi(midi, 0.45);
  }

  function displayAccidental(note: { name: string; accidental: '#' | 'b' | '' | 'n'; octave: number }): '#' | 'b' | '' | 'n' {
    const writtenPitch = noteToMidiInKey(note.name as Note['noteName'], note.accidental, note.octave, sheet.keySignature);
    const keyPitch = noteToMidiInKey(note.name as Note['noteName'], '', note.octave, sheet.keySignature);
    if (writtenPitch === keyPitch) return '';
    return note.accidental;
  }

  function accText(acc: string): string {
    return acc === '#' ? '♯' : acc === 'b' ? '♭' : acc === 'n' ? '♮' : '';
  }

  function ledgerLines(step: number): number[] {
    const lines: number[] = [];
    for (let s = 10; s <= step; s += 2) lines.push(s);
    for (let s = -2; s >= step; s -= 2) lines.push(s);
    return lines;
  }

  function measureLineMetrics(rect: DomRectBox): { bottomLineY: number; halfStepPx: number } {
    const lineInset = Math.min(12, Math.max(6, rect.height * 0.14));
    const topLineY = rect.top + lineInset;
    const bottomLineY = rect.top + rect.height - lineInset;
    return {
      bottomLineY,
      halfStepPx: Math.max(4, (bottomLineY - topLineY) / 8),
    };
  }

  function noteYForStep(rect: DomRectBox, step: number): number {
    const metrics = measureLineMetrics(rect);
    return metrics.bottomLineY - step * metrics.halfStepPx;
  }

  function handleNoteClick(event: MouseEvent, overlay: NoteOverlay): void {
    event.stopPropagation();
    if (suppressClickNoteId) {
      const suppressed = suppressClickNoteId;
      suppressClickNoteId = null;
      if (suppressed === overlay.id) return;
    }
    onNoteClick?.(staff.id, overlay.measureId, overlay.id);
  }

  function handleNoteKeydown(event: KeyboardEvent, overlay: NoteOverlay): void {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    onNoteClick?.(staff.id, overlay.measureId, overlay.id);
  }

  function handleNotePointerDown(event: PointerEvent, overlay: NoteOverlay): void {
    const note = getNoteById(overlay.id);
    if (!note || note.isRest) return;

    event.stopPropagation();
    const target = event.currentTarget as HTMLButtonElement;
    target.setPointerCapture(event.pointerId);

    const clef = effectiveClef(overlay.measureIndex);
    const step = noteToStaffStep(note.noteName, note.octave, clef);
    noteDrag = {
      pointerId: event.pointerId,
      measureId: overlay.measureId,
      noteId: overlay.id,
      measureIndex: overlay.measureIndex,
      startY: event.clientY,
      baseStep: step,
      lastStep: step,
      accidental: note.accidental === '#' || note.accidental === 'b' ? note.accidental : '',
      dragging: false,
    };
  }

  function handleNotePointerMove(event: PointerEvent): void {
    const drag = noteDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;

    const nextStep = drag.baseStep + Math.round((drag.startY - event.clientY) / STEP_DRAG_PX);
    if (!drag.dragging) {
      if (nextStep === drag.baseStep) return;
      event.preventDefault();
      if (app.activeStaffId !== staff.id || app.selectedNoteId !== drag.noteId) {
        onNoteClick?.(staff.id, drag.measureId, drag.noteId);
      }
      app.beginHistoryBatch();
      noteDrag = { ...drag, dragging: true };
    } else {
      event.preventDefault();
    }

    const activeDrag = noteDrag;
    if (!activeDrag || nextStep === activeDrag.lastStep) return;

    const clef = effectiveClef(activeDrag.measureIndex);
    const pitch = staffStepToNote(nextStep, clef);
    app.setNotePitch(staff.id, activeDrag.measureId, activeDrag.noteId, pitch.name, activeDrag.accidental, pitch.octave);
    playMidi(noteToMidiInKey(pitch.name, activeDrag.accidental, pitch.octave, sheet.keySignature), 0.45);
    noteDrag = { ...activeDrag, lastStep: nextStep };
  }

  function finishNoteDrag(event: PointerEvent): void {
    const drag = noteDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;

    const target = event.currentTarget as HTMLButtonElement;
    if (target.hasPointerCapture(event.pointerId)) {
      target.releasePointerCapture(event.pointerId);
    }

    if (drag.dragging) {
      app.endHistoryBatch();
      suppressClickNoteId = drag.noteId;
    }
    noteDrag = null;
  }

  function cancelNoteDrag(event: PointerEvent): void {
    const drag = noteDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;

    const target = event.currentTarget as HTMLButtonElement;
    if (target.hasPointerCapture(event.pointerId)) {
      target.releasePointerCapture(event.pointerId);
    }

    if (drag.dragging) app.endHistoryBatch();
    noteDrag = null;
  }

  function noteOverlayClass(overlay: NoteOverlay): string {
    const selected = app.activeStaffId === staff.id && app.selectedNoteId === overlay.id;
    const playing = app.playingNoteIds.includes(overlay.id);
    return [
      'osmd-note-hit',
      selected ? 'selected' : '',
      playing ? 'playing' : '',
      overlay.isRest ? 'rest' : '',
    ].filter(Boolean).join(' ');
  }

  function measureOverlayClass(overlay: MeasureOverlay): string {
    const insertionMeasureId = app.activeMeasureId && staff.measures.some((measure) => measure.id === app.activeMeasureId)
      ? app.activeMeasureId
      : staff.measures[staff.measures.length - 1]?.id;
    const usesTrailing = shouldRenderTrailingMeasure(staff);
    const selected =
      (
        !overlay.virtual
        &&
        app.activeStaffId === staff.id
        && app.selectedMeasureExplicit
        && app.selectedMeasureId === overlay.measureId
        && !app.selectedNoteId
      )
      || (app.recordMode && hoverMeasure?.id === overlay.id)
      || (
        app.recordMode
        && app.activeStaffId === staff.id
        && !app.selectedNoteId
        && insertionMeasureId === overlay.measureId
        && overlay.virtual === usesTrailing
      );
    return ['osmd-measure-hit', selected ? 'selected' : ''].filter(Boolean).join(' ');
  }

  function currentCursorOverlay(): NoteOverlay | MeasureOverlay | null {
    if (app.recordMode && hoverMeasure) return hoverMeasure;
    if (app.activeStaffId !== staff.id) return null;
    if (app.selectedNoteId) {
      return noteOverlays.find((overlay) => overlay.id === app.selectedNoteId) ?? null;
    }

    const measureId = app.activeMeasureId && staff.measures.some((measure) => measure.id === app.activeMeasureId)
      ? app.activeMeasureId
      : staff.measures[staff.measures.length - 1]?.id;
    if (!measureId) return null;
    const useTrailing = shouldRenderTrailingMeasure(staff);
    return measureOverlays.find((overlay) => overlay.measureId === measureId && overlay.virtual === useTrailing)
      ?? measureOverlays.find((overlay) => overlay.measureId === measureId)
      ?? null;
  }

  function currentPlaybackCursor(): { x: number; top: number; height: number } | null {
    if (!app.isPlaying || app.playingNoteIds.length === 0) return null;
    const active = noteOverlays.filter((overlay) => app.playingNoteIds.includes(overlay.id));
    if (active.length === 0) return null;

    const xs = active.map((overlay) => overlay.timingX).sort((a, b) => a - b);
    const x = xs[Math.floor(xs.length / 2)] ?? active[0].timingX;
    const top = Math.min(...active.map((overlay) => overlay.rect.top)) + 4;
    const bottom = Math.max(...active.map((overlay) => overlay.rect.top + overlay.rect.height)) - 4;
    return {
      x,
      top,
      height: Math.max(20, bottom - top),
    };
  }

  function domNodeToOverlayRect(node: Element, wrapperRect: DOMRect): DomRectBox | null {
    const rect = node.getBoundingClientRect();
    if (!rect.width && !rect.height) return null;
    const left = rect.left - wrapperRect.left;
    const top = rect.top - wrapperRect.top;
    return {
      left,
      top,
      width: rect.width,
      height: rect.height,
      centerX: left + rect.width / 2,
      centerY: top + rect.height / 2,
    };
  }

  function noteheadRectForGroup(group: Element, wrapperRect: DOMRect): DomRectBox | null {
    const notehead = group.querySelector<SVGGElement>('.vf-notehead');
    return notehead ? domNodeToOverlayRect(notehead, wrapperRect) : null;
  }

  function currentPreviewAnchor(): { x: number; measureRect: DomRectBox; measureIndex: number } | null {
    if (app.recordMode && hoverMeasure) {
      const x = hoverMeasure.virtual
        ? measureCursorBounds(hoverMeasure).startX
        : estimateInsertionX(hoverMeasure.measureId, app.selectedVoice) ?? hoverMeasure.rect.centerX;
      return { x, measureRect: hoverMeasure.rect, measureIndex: hoverMeasure.measureIndex };
    }
    if (app.activeStaffId !== staff.id) return null;
    if (app.selectedNoteId) {
      const noteOverlay = noteOverlays.find((overlay) => overlay.id === app.selectedNoteId);
      if (!noteOverlay) return null;
      const measureOverlay = measureOverlays.find((overlay) => overlay.measureId === noteOverlay.measureId && !overlay.virtual);
      if (!measureOverlay) return null;
      return { x: noteOverlay.timingX, measureRect: measureOverlay.rect, measureIndex: noteOverlay.measureIndex };
    }

    const measureId = app.activeMeasureId && staff.measures.some((measure) => measure.id === app.activeMeasureId)
      ? app.activeMeasureId
      : staff.measures[staff.measures.length - 1]?.id;
    if (!measureId) return null;
    const useTrailing = shouldRenderTrailingMeasure(staff);
    const measureOverlay = measureOverlays.find((overlay) => overlay.measureId === measureId && overlay.virtual === useTrailing)
      ?? measureOverlays.find((overlay) => overlay.measureId === measureId);
    if (!measureOverlay) return null;
    const x = measureOverlay.virtual
      ? measureCursorBounds(measureOverlay).startX
      : estimateInsertionX(measureId, app.selectedVoice) ?? measureOverlay.rect.centerX;
    return { x, measureRect: measureOverlay.rect, measureIndex: measureOverlay.measureIndex };
  }

  function measureCursorBounds(measure: MeasureOverlay): { startX: number; endX: number } {
    const horizontalPadding = Math.min(16, Math.max(10, measure.rect.width * 0.08));
    return {
      startX: measure.rect.left + horizontalPadding,
      endX: measure.rect.left + measure.rect.width - horizontalPadding,
    };
  }

  function voiceMeasureGroups(
    measureId: string,
    voice: 1 | 2
  ): Array<{ onset: number; noteIds: string[] }> {
    const measure = staff.measures.find((candidate) => candidate.id === measureId);
    if (!measure) return [];

    const groups: Array<{ onset: number; noteIds: string[] }> = [];
    let onset = 0;
    for (let index = 0; index < measure.notes.length; index++) {
      const note = measure.notes[index];
      if (!note || (note.voice ?? 1) !== voice || note.chord) continue;

      const noteIds = [note.id];
      let cursor = index + 1;
      while (cursor < measure.notes.length) {
        const chordNote = measure.notes[cursor];
        if (!chordNote || (chordNote.voice ?? 1) !== voice || !chordNote.chord) break;
        noteIds.push(chordNote.id);
        cursor += 1;
      }
      groups.push({ onset, noteIds });
      onset += durationToBeats(note.duration, note.dotted);
    }
    return groups;
  }

  function estimateInsertionX(measureId: string, voice: 1 | 2): number | null {
    const measureOverlay = measureOverlays.find((overlay) => overlay.measureId === measureId && !overlay.virtual);
    const measure = staff.measures.find((candidate) => candidate.id === measureId);
    if (!measureOverlay || !measure) return null;

    const bounds = measureCursorBounds(measureOverlay);
    const groups = voiceMeasureGroups(measureId, voice)
      .map((group) => {
        const overlay = group.noteIds
          .map((id) => noteOverlays.find((candidate) => candidate.id === id))
          .find(Boolean);
        return overlay ? { onset: group.onset, x: overlay.timingX } : null;
      })
      .filter((entry): entry is { onset: number; x: number } => !!entry)
      .sort((left, right) => left.onset - right.onset);

    if (groups.length === 0) {
      return paddingOverlays.find((overlay) => overlay.measureId === measureId && overlay.voice === voice)?.timingX
        ?? measureOverlay.rect.centerX;
    }

    const capacity = getMeasureCapacity(sheet.timeSignature);
    let beatWidth = Math.max(18, (bounds.endX - bounds.startX) / Math.max(capacity, 1));
    const measuredBeatWidths: number[] = [];
    for (let index = 1; index < groups.length; index++) {
      const previous = groups[index - 1];
      const next = groups[index];
      if (!previous || !next) continue;
      const beatDelta = next.onset - previous.onset;
      if (beatDelta > 0.001) measuredBeatWidths.push((next.x - previous.x) / beatDelta);
    }
    if (measuredBeatWidths.length > 0) {
      beatWidth = measuredBeatWidths.reduce((sum, value) => sum + value, 0) / measuredBeatWidths.length;
    }

    const startX = Math.max(bounds.startX, groups[0].x - groups[0].onset * beatWidth);
    const usedBeats = measureUsedBeatsForVoice(measure.notes, voice);
    const x = startX + usedBeats * beatWidth;
    return Math.max(bounds.startX, Math.min(bounds.endX, x));
  }

  function handleMeasureHover(event: PointerEvent, overlay: MeasureOverlay): void {
    if (!app.recordMode) return;
    hoverMeasure = overlay;
    const midi = midiForMeasureClick(event.clientY, overlay);
    if (midi !== null) app.hoveredMidi = midi;
  }

  function clearMeasureHover(overlay: MeasureOverlay): void {
    if (hoverMeasure?.id === overlay.id) hoverMeasure = null;
    if (app.recordMode) app.hoveredMidi = null;
  }

  function buildRenderedMeasureGroups(measure: { notes: Note[] }): RenderedMeasureGroup[] {
    const events: RenderedMeasureGroup[] = [];
    const measureCapacity = getMeasureCapacity(sheet.timeSignature);

    for (const voice of [1, 2] as const) {
      const voiceNotes = measure.notes.filter((note) => (note.voice ?? 1) === voice);
      if (voice === 2 && voiceNotes.length === 0) continue;

      let onset = 0;
      let usedBeats = 0;
      for (let index = 0; index < voiceNotes.length; index++) {
        const note = voiceNotes[index];
        if (!note || note.chord) continue;

        const group: Note[] = [note];
        let cursor = index + 1;
        while (cursor < voiceNotes.length && voiceNotes[cursor]?.chord) {
          group.push(voiceNotes[cursor]);
          cursor += 1;
        }

        events.push({ voice, onset, notes: group });
        const beats = durationToBeats(note.duration, note.dotted);
        onset += beats;
        usedBeats += beats;
      }

      const remainingBeats = Math.max(0, measureCapacity - usedBeats);
      for (const restSpec of splitRestDuration(remainingBeats)) {
        events.push({ voice, onset, notes: [], padding: true });
        onset += restSpec.beats;
      }
    }

    return events;
  }

  function splitRestDuration(beats: number): Array<{ duration: Duration; dotted: boolean; beats: number }> {
    const parts: Array<{ duration: Duration; dotted: boolean; beats: number }> = [];
    let remaining = beats;
    for (const candidate of REST_SPLIT_CANDIDATES) {
      while (remaining + 1e-6 >= candidate.beats) {
        parts.push(candidate);
        remaining -= candidate.beats;
      }
    }
    return parts;
  }
</script>

<div class="osmd-wrapper" bind:this={wrapperEl}>
  {#if renderError}
    <div class="osmd-state">{renderError}</div>
  {:else}
    <div class="osmd-host" bind:this={hostEl}></div>

    {#if !loading}
      <div class="osmd-overlay">
        {#if previewNote && currentPreviewAnchor()}
          {@const anchor = currentPreviewAnchor()!}
          <svg class="osmd-preview-overlay" aria-hidden="true">
            {#if previewNote.rest}
              {@const restY = anchor.measureRect.centerY}
              <rect x={anchor.x - 7} y={restY - 4} width="14" height="8" rx="1.5" fill="var(--accent)" opacity="0.85" />
              {#if app.isDotted}
                <circle cx={anchor.x + 11} cy={restY - 1} r="2" fill="var(--accent)" opacity="0.85" />
              {/if}
            {:else if previewNote.note}
              {@const step = noteToStaffStep(previewNote.note.name, previewNote.note.octave, effectiveClef(anchor.measureIndex))}
              {@const py = noteYForStep(anchor.measureRect, step)}
              {@const stemUp = step < 4}
              {@const previewAcc = displayAccidental(previewNote.note)}
              {#each ledgerLines(step) as lineStep}
                <line
                  x1={anchor.x - 8}
                  y1={noteYForStep(anchor.measureRect, lineStep)}
                  x2={anchor.x + 8}
                  y2={noteYForStep(anchor.measureRect, lineStep)}
                  stroke="var(--accent)"
                  stroke-width="1.35"
                  opacity="0.8"
                />
              {/each}
              {#if previewAcc}
                <text x={anchor.x - 14} y={py + 3} fill="var(--accent)" font-size="11" text-anchor="middle" font-family="'Times New Roman', serif" opacity="0.85">{accText(previewAcc)}</text>
              {/if}
              <ellipse
                cx={anchor.x}
                cy={py}
                rx="6.1"
                ry="3.35"
                transform={`rotate(-20,${anchor.x},${py})`}
                fill={app.selectedDuration === '1' || app.selectedDuration === '2' ? 'var(--surface)' : 'var(--accent)'}
                stroke="var(--accent)"
                stroke-width="1.35"
                opacity="0.85"
              />
              {#if app.selectedDuration !== '1'}
                {@const stemX = stemUp ? anchor.x + 5 : anchor.x - 5}
                <line x1={stemX} y1={py} x2={stemX} y2={stemUp ? py - 30 : py + 30} stroke="var(--accent)" stroke-width="1.25" opacity="0.85" />
              {/if}
              {#if app.isDotted}
                <circle cx={anchor.x + 11} cy={py - 1.5} r="2" fill="var(--accent)" opacity="0.85" />
              {/if}
            {/if}
          </svg>
        {/if}

        {#each measureOverlays as overlay (overlay.id)}
          <button
            class={measureOverlayClass(overlay)}
          style={`left:${overlay.rect.left}px;top:${overlay.rect.top}px;width:${overlay.rect.width}px;height:${overlay.rect.height}px;`}
          title="Select measure"
          aria-label={`Select measure ${overlay.measureIndex + 1}`}
          onclick={(event) => handleMeasureSelect(event, overlay)}
          onpointerenter={(event) => handleMeasureHover(event, overlay)}
          onpointermove={(event) => handleMeasureHover(event, overlay)}
          onpointerleave={() => clearMeasureHover(overlay)}
        ></button>
      {/each}

        {#each noteOverlays as overlay (overlay.id)}
          <button
            class={noteOverlayClass(overlay)}
            style={`left:${overlay.rect.left}px;top:${overlay.rect.top}px;width:${overlay.rect.width}px;height:${overlay.rect.height}px;`}
            title="Select note"
            aria-label={`Select note ${overlay.measureIndex + 1}-${overlay.id}`}
            onkeydown={(event) => handleNoteKeydown(event, overlay)}
            onclick={(event) => handleNoteClick(event, overlay)}
            onpointerdown={(event) => handleNotePointerDown(event, overlay)}
            onpointermove={handleNotePointerMove}
            onpointerup={finishNoteDrag}
            onpointercancel={cancelNoteDrag}
          ></button>
        {/each}

        {#if !app.isPlaying && currentPreviewAnchor()}
          {@const editCursor = currentPreviewAnchor()!}
          <div
            class="osmd-cursor editing"
            data-voice={app.selectedVoice}
            style={`left:${editCursor.x}px;top:${editCursor.measureRect.top + 5}px;height:${Math.max(20, editCursor.measureRect.height - 10)}px;`}
          >
            <span>V{app.selectedVoice}</span>
          </div>
        {/if}

        {#if currentPlaybackCursor()}
          {@const cursor = currentPlaybackCursor()!}
          <div
            class="osmd-cursor playing"
            style={`left:${cursor.x}px;top:${cursor.top}px;height:${cursor.height}px;`}
          ></div>
        {/if}
      </div>
    {/if}
    {#if loading}
      <div class="osmd-state">Rendering...</div>
    {/if}
  {/if}
</div>

<style>
  .osmd-wrapper {
    position: relative;
    width: max-content;
    min-width: 100%;
  }

  .osmd-host {
    position: relative;
    z-index: 1;
    width: max-content;
    min-width: 100%;
  }

  .osmd-host :global(svg.osmd-svg) {
    display: block;
    height: auto;
    max-width: none;
  }

  .osmd-overlay {
    position: absolute;
    inset: 0;
    z-index: 2;
    pointer-events: none;
  }

  .osmd-measure-hit,
  .osmd-note-hit {
    position: absolute;
    display: block;
    padding: 0;
    margin: 0;
    border: 0;
    border-radius: 6px;
    background: transparent;
    pointer-events: auto;
    cursor: pointer;
  }

  .osmd-measure-hit:hover {
    outline: 1px dashed color-mix(in oklch, var(--accent) 30%, transparent);
    outline-offset: -2px;
  }

  .osmd-measure-hit.selected {
    background: color-mix(in oklch, var(--accent) 7%, transparent);
    outline: 2px solid color-mix(in oklch, var(--accent) 42%, transparent);
    outline-offset: -2px;
  }

  .osmd-note-hit:hover {
    background: color-mix(in oklch, var(--accent) 6%, transparent);
  }

  .osmd-note-hit.selected {
    background: color-mix(in oklch, var(--accent) 10%, transparent);
    box-shadow: inset 0 0 0 2px color-mix(in oklch, var(--accent) 60%, transparent);
  }

  .osmd-note-hit.playing {
    background: color-mix(in oklch, oklch(84% 0.12 78) 32%, transparent);
    box-shadow: inset 0 0 0 2px color-mix(in oklch, oklch(78% 0.14 78) 55%, transparent);
  }

  .osmd-cursor {
    position: absolute;
    z-index: 3;
    width: 2px;
    margin-left: -1px;
    border-radius: 999px;
    background: color-mix(in oklch, var(--accent) 72%, white);
    pointer-events: none;
    opacity: 0.7;
  }

  .osmd-cursor.editing {
    width: 3px;
    margin-left: -1.5px;
    opacity: 0.92;
    box-shadow: 0 0 0 1px color-mix(in oklch, white 28%, transparent), 0 0 9px color-mix(in oklch, var(--accent) 25%, transparent);
  }

  .osmd-cursor.editing[data-voice="2"] {
    background: color-mix(in oklch, #7c3aed 74%, white);
    box-shadow: 0 0 0 1px color-mix(in oklch, white 28%, transparent), 0 0 9px rgb(124 58 237 / 0.25);
  }

  .osmd-cursor.editing span {
    position: absolute;
    top: 2px;
    left: 5px;
    min-width: 20px;
    padding: 2px 4px;
    transform: none;
    border-radius: 4px;
    background: var(--accent);
    color: white;
    font: 750 8px/1 "JetBrains Mono", ui-monospace, monospace;
    text-align: center;
  }

  .osmd-cursor.editing[data-voice="2"] span {
    background: #7c3aed;
  }

  .osmd-cursor.playing {
    background: color-mix(in oklch, oklch(78% 0.14 78) 72%, white);
    opacity: 0.95;
  }

  .osmd-preview-overlay {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: visible;
    pointer-events: none;
  }

  .osmd-state {
    min-width: 220px;
    padding: 24px;
    color: var(--muted);
    text-align: center;
  }
</style>
