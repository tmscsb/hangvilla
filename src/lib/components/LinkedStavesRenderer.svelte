<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { app } from '$lib/state.svelte';
  import { buildStavesMusicXml } from '$lib/musicxml';
  import Volume2 from '@lucide/svelte/icons/volume-2';
  import VolumeX from '@lucide/svelte/icons/volume-x';
  import {
    createEmptyMeasure,
    durationToBeats,
    getMeasureCapacity,
    getNoteOnsetBeatsForVoice,
    measureUsedBeatsForVoice,
    midiToNoteInKey,
    noteToMidiInKey,
    noteToStaffStep,
    staffStepToNote,
    type Duration,
    type Measure,
    type Note,
    type Sheet,
    type Staff,
  } from '$lib/music';
  import { playMidi } from '$lib/audio';

  interface Props {
    sheet: Sheet;
    staves: Staff[];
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
    staffId: string;
    measureId: string;
    measureIndex: number;
    rect: DomRectBox;
    virtual: boolean;
  };

  type NoteOverlay = {
    id: string;
    staffId: string;
    measureId: string;
    measureIndex: number;
    voice: 1 | 2;
    isRest: boolean;
    rect: DomRectBox;
    timingX: number;
  };

  type PaddingOverlay = {
    staffId: string;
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

  type NoteDragState = {
    pointerId: number;
    staffId: string;
    measureId: string;
    noteId: string;
    measureIndex: number;
    startY: number;
    baseStep: number;
    lastStep: number;
    accidental: '#' | 'b' | '';
    dragging: boolean;
  };

  type StaffLabel = {
    staffId: string;
    staffNumber: number;
    centerY: number;
    controlLeft: number;
  };

  type PreviewRect = {
    id: string;
    staffId: string;
    measureId: string;
    measureIndex: number;
    left: number;
    top: number;
    width: number;
    height: number;
    active: boolean;
  };

  type CursorLayout = {
    staffId: string;
    measureIndex: number;
    measureRect: DomRectBox;
    x: number;
    top: number;
    height: number;
    previewRects: PreviewRect[];
    previewPadding: number;
  };

  type RenderMeasure = {
    measure: Measure;
    sourceMeasureId: string;
    virtual: boolean;
  };

  let { sheet, staves }: Props = $props();

  let wrapperEl = $state<HTMLDivElement | null>(null);
  let hostEl = $state<HTMLDivElement | null>(null);
  let loading = $state(true);
  let renderError = $state<string | null>(null);
  let measureOverlays = $state<MeasureOverlay[]>([]);
  let noteOverlays = $state<NoteOverlay[]>([]);
  let paddingOverlays = $state<PaddingOverlay[]>([]);
  let staffLabels = $state<StaffLabel[]>([]);
  let noteDrag = $state<NoteDragState | null>(null);
  let suppressClickNoteId = $state<string | null>(null);
  let hoverMeasure = $state<MeasureOverlay | null>(null);
  let hoverPreviewRect = $state<PreviewRect | null>(null);
  let renderedStaffMeasures: Record<string, RenderMeasure[]> = {};
  let osmd: any = null;
  let resizeObserver: ResizeObserver | null = null;
  let renderVersion = 0;
  const STEP_DRAG_PX = 6;
  const LINKED_LEFT_GUTTER = 56;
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
    staves,
    activeStaffId: app.activeStaffId,
    selectedDuration: app.selectedDuration,
    selectedVoice: app.selectedVoice,
    isDotted: app.isDotted,
  }));
  const selectionCursor = $derived.by(() => currentSelectionCursor());
  const playbackCursor = $derived.by(() => currentPlaybackCursor());
  const previewPaddingRight = $derived(selectionCursor?.previewPadding ?? 0);
  const previewNote = $derived.by(() => {
    const activeStaff = app.activeStaffId ? getStaff(app.activeStaffId) : null;
    if (!hoverMeasure && !hoverPreviewRect && (!activeStaff || !staves.some((staff) => staff.id === activeStaff.id))) return null;
    if (app.isRest) return { rest: true as const, note: null };
    if (app.hoveredMidi === null) return null;
    return { rest: false as const, note: midiToNoteInKey(app.hoveredMidi, sheet.keySignature) };
  });

  $effect(() => {
    renderSignature;
    hostEl;
    void renderOsmd();
  });

  onMount(() => {
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => queueLayoutRefresh());
      if (wrapperEl) resizeObserver.observe(wrapperEl);
      if (hostEl) resizeObserver.observe(hostEl);
    }

    return () => {
      resizeObserver?.disconnect();
      resizeObserver = null;
      osmd = null;
    };
  });

  function queueLayoutRefresh(): void {
    window.requestAnimationFrame(() => updateOverlayLayout());
  }

  async function renderOsmd(): Promise<void> {
    if (!hostEl || typeof window === 'undefined' || staves.length === 0) return;

    const currentVersion = ++renderVersion;
    loading = true;
    renderError = null;

    try {
      const { OpenSheetMusicDisplay } = await import('opensheetmusicdisplay');
      const rendered = buildLinkedRenderStaves();
      renderedStaffMeasures = rendered.measureMaps;
      const renderData = buildStavesMusicXml(sheet, rendered.staves);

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
        svgEl.setAttribute('aria-label', 'Linked staves');
        svgEl.classList.add('linked-osmd-svg');
      }

      updateOverlayLayout();
      loading = false;
    } catch (error) {
      if (currentVersion !== renderVersion) return;
      renderError = (error as Error).message || 'Linked staff render failed';
      measureOverlays = [];
      noteOverlays = [];
      paddingOverlays = [];
      loading = false;
    }
  }

  function updateOverlayLayout(): void {
    if (!wrapperEl || !hostEl) return;

    const svgEl = hostEl.querySelector('svg');
    if (!(svgEl instanceof SVGSVGElement)) return;

    const wrapperRect = wrapperEl.getBoundingClientRect();
    const measureElsByNumber = new Map<string, SVGGElement[]>();
    for (const measureEl of Array.from(svgEl.querySelectorAll<SVGGElement>('.vf-measure'))) {
      const id = measureEl.getAttribute('id') || '';
      const list = measureElsByNumber.get(id) ?? [];
      list.push(measureEl);
      measureElsByNumber.set(id, list);
    }

    for (const list of measureElsByNumber.values()) {
      list.sort((left, right) => left.getBoundingClientRect().top - right.getBoundingClientRect().top);
    }

    const nextMeasures: MeasureOverlay[] = [];
    const nextNotes: NoteOverlay[] = [];
    const nextPadding: PaddingOverlay[] = [];
    const nextStaffLabels: StaffLabel[] = [];
    const measureMaps = Object.keys(renderedStaffMeasures).length ? renderedStaffMeasures : buildLinkedRenderStaves().measureMaps;
    const maxMeasureCount = Math.max(...staves.map((staff) => measureMaps[staff.id]?.length ?? staff.measures.length), 0);

    for (let measureIndex = 0; measureIndex < maxMeasureCount; measureIndex++) {
      const staffMeasureEls = measureElsByNumber.get(String(measureIndex + 1)) ?? [];

      for (let staffIndex = 0; staffIndex < staves.length; staffIndex++) {
        const staff = staves[staffIndex];
        const renderEntry = staff ? measureMaps[staff.id]?.[measureIndex] : undefined;
        const measureEl = staffMeasureEls[staffIndex];
        if (!staff || !renderEntry || !measureEl) continue;

        const measureRect = domNodeToOverlayRect(measureEl, wrapperRect);
        if (measureRect) {
          if (measureIndex === 0) {
            const staffNumber = sheet.staves.findIndex((candidate) => candidate.id === staff.id) + 1;
            if (staffNumber > 0) {
              nextStaffLabels.push({
                staffId: staff.id,
                staffNumber,
                centerY: measureRect.centerY,
                controlLeft: 10,
              });
            }
          }
          nextMeasures.push({
            id: `${staff.id}:${renderEntry.sourceMeasureId}:${measureIndex}`,
            staffId: staff.id,
            measureId: renderEntry.sourceMeasureId,
            measureIndex,
            rect: expandRect(measureRect, 4, 8, 6),
            virtual: renderEntry.virtual,
          });
        }

        const renderedGroups = Array.from(measureEl.querySelectorAll<SVGGElement>('.vf-stavenote'));
        const displayGroups = buildRenderedMeasureGroups(renderEntry.measure);

        for (let groupIndex = 0; groupIndex < Math.min(renderedGroups.length, displayGroups.length); groupIndex++) {
          const renderedGroup = renderedGroups[groupIndex];
          const group = displayGroups[groupIndex];
          if (!renderedGroup || !group) continue;
          if (group.padding || group.notes.length === 0) {
            const rect = domNodeToOverlayRect(renderedGroup, wrapperRect);
            if (rect) {
              nextPadding.push({
                staffId: staff.id,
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
              staffId: staff.id,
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
                staffId: staff.id,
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
              staffId: staff.id,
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
    }

    measureOverlays = nextMeasures;
    noteOverlays = nextNotes;
    paddingOverlays = nextPadding;
    staffLabels = nextStaffLabels;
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

  function measureLineMetrics(rect: DomRectBox): { topLineY: number; bottomLineY: number; halfStepPx: number } {
    const lineInset = Math.min(12, Math.max(6, rect.height * 0.14));
    const topLineY = rect.top + lineInset;
    const bottomLineY = rect.top + rect.height - lineInset;
    return {
      topLineY,
      bottomLineY,
      halfStepPx: Math.max(4, (bottomLineY - topLineY) / 8),
    };
  }

  function noteYForStep(rect: DomRectBox, step: number): number {
    const metrics = measureLineMetrics(rect);
    return metrics.bottomLineY - step * metrics.halfStepPx;
  }

  function expandRect(rect: DomRectBox, minWidth: number, minHeight: number, padding: number): DomRectBox {
    const width = Math.max(minWidth, rect.width + padding);
    const height = Math.max(minHeight, rect.height + padding);
    const left = rect.centerX - width / 2;
    const top = rect.centerY - height / 2;
    return { left, top, width, height, centerX: rect.centerX, centerY: rect.centerY };
  }

  function getStaff(staffId: string): Staff | null {
    return staves.find((staff) => staff.id === staffId) ?? null;
  }

  function getNote(staff: Staff, noteId: string): Note | null {
    for (const measure of staff.measures) {
      const note = measure.notes.find((candidate) => candidate.id === noteId);
      if (note) return note;
    }
    return null;
  }

  function effectiveClef(staff: Staff, measureIndex: number): Staff['clef'] {
    if (staff.splitAt !== undefined && staff.splitClef && measureIndex >= staff.splitAt) {
      return staff.splitClef;
    }
    return staff.clef;
  }

  function shouldRenderTrailingMeasure(targetStaff: Staff): boolean {
    if (app.activeStaffId !== targetStaff.id) return false;
    if (app.selectedNoteId || app.selectedMeasureExplicit) return false;
    const lastMeasure = targetStaff.measures[targetStaff.measures.length - 1];
    if (!lastMeasure) return false;
    const used = measureUsedBeatsForVoice(lastMeasure.notes, app.selectedVoice);
    const need = durationToBeats(app.selectedDuration, app.isDotted);
    return used > 0 && used + need > getMeasureCapacity(sheet.timeSignature) + 0.001;
  }

  function buildRenderMeasures(targetStaff: Staff, includeTrailing: boolean): RenderMeasure[] {
    const entries = targetStaff.measures.map((measure) => ({
      measure,
      sourceMeasureId: measure.id,
      virtual: false,
    }));
    const lastMeasure = targetStaff.measures[targetStaff.measures.length - 1];
    if (includeTrailing && lastMeasure) {
      entries.push({
        measure: createEmptyMeasure(),
        sourceMeasureId: lastMeasure.id,
        virtual: true,
      });
    }
    return entries;
  }

  function buildLinkedRenderStaves(): { staves: Staff[]; measureMaps: Record<string, RenderMeasure[]> } {
    const activeStaff = app.activeStaffId ? getStaff(app.activeStaffId) : null;
    const includeTrailing = !!activeStaff && staves.some((staff) => staff.id === activeStaff.id) && shouldRenderTrailingMeasure(activeStaff);
    const measureMaps: Record<string, RenderMeasure[]> = {};
    const renderStaves = staves.map((staff) => {
      const entries = buildRenderMeasures(staff, includeTrailing);
      measureMaps[staff.id] = entries;
      return { ...staff, measures: entries.map((entry) => entry.measure) };
    });
    return { staves: renderStaves, measureMaps };
  }

  function midiForMeasureClick(staffId: string, measureIndex: number, rect: DomRectBox, clientY: number): number | null {
    if (!wrapperEl) return null;

    const staff = getStaff(staffId);
    if (!staff) return null;

    const localY = clientY - wrapperEl.getBoundingClientRect().top;
    const lineInset = Math.min(12, Math.max(6, rect.height * 0.14));
    const topLineY = rect.top + lineInset;
    const bottomLineY = rect.top + rect.height - lineInset;
    const halfStepPx = Math.max(4, (bottomLineY - topLineY) / 8);
    const step = Math.round((bottomLineY - localY) / halfStepPx);
    const pitch = staffStepToNote(step, effectiveClef(staff, measureIndex));
    return noteToMidiInKey(pitch.name, '', pitch.octave, sheet.keySignature);
  }

  function recordMeasureClick(
    staffId: string,
    measureId: string,
    measureIndex: number,
    rect: DomRectBox,
    event: MouseEvent
  ): void {
    event.stopPropagation();
    if (!app.recordMode) {
      app.selectMeasure(staffId, measureId);
      return;
    }

    app.selectMeasure(staffId, measureId);
    if (app.isRest) {
      app.addRest(staffId);
      return;
    }

    const midi = midiForMeasureClick(staffId, measureIndex, rect, event.clientY);
    if (midi === null) return;
    app.recordNoteByMidi(staffId, midi, performance.now(), { replaceSelection: false });
    playMidi(midi, 0.45);
  }

  function handleMeasureSelect(event: MouseEvent, overlay: MeasureOverlay): void {
    event.stopPropagation();
    if (!app.recordMode) {
      app.selectMeasure(overlay.staffId, overlay.measureId);
      return;
    }

    recordMeasureClick(overlay.staffId, overlay.measureId, overlay.measureIndex, overlay.rect, event);
  }

  function activateStaff(staffId: string): void {
    app.activeStaffId = staffId;
    app.selectedNoteId = null;
    app.selectedMeasureExplicit = false;
  }

  function togglePlaybackSelect(event: MouseEvent, staffId: string): void {
    event.stopPropagation();
    app.togglePlaybackStaff(staffId);
  }

  function handleMeasureHover(event: PointerEvent, overlay: MeasureOverlay): void {
    if (!app.recordMode) return;
    hoverPreviewRect = null;
    hoverMeasure = overlay;
    const midi = midiForMeasureClick(overlay.staffId, overlay.measureIndex, overlay.rect, event.clientY);
    if (midi !== null) app.hoveredMidi = midi;
  }

  function clearMeasureHover(overlay: MeasureOverlay): void {
    if (hoverMeasure?.id === overlay.id) hoverMeasure = null;
    if (!hoverPreviewRect && app.recordMode) app.hoveredMidi = null;
  }

  function handlePreviewHover(event: PointerEvent, rect: PreviewRect): void {
    if (!app.recordMode) return;
    hoverMeasure = null;
    hoverPreviewRect = rect;
    const previewRect: DomRectBox = {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      centerX: rect.left + rect.width / 2,
      centerY: rect.top + rect.height / 2,
    };
    const midi = midiForMeasureClick(rect.staffId, rect.measureIndex, previewRect, event.clientY);
    if (midi !== null) app.hoveredMidi = midi;
  }

  function clearPreviewHover(rect: PreviewRect): void {
    if (hoverPreviewRect?.id === rect.id) hoverPreviewRect = null;
    if (!hoverMeasure && app.recordMode) app.hoveredMidi = null;
  }

  function handleNoteClick(event: MouseEvent, overlay: NoteOverlay): void {
    event.stopPropagation();
    if (suppressClickNoteId) {
      const suppressed = suppressClickNoteId;
      suppressClickNoteId = null;
      if (suppressed === overlay.id) return;
    }

    app.selectNote(overlay.staffId, overlay.measureId, overlay.id);
    const staff = getStaff(overlay.staffId);
    const note = staff ? getNote(staff, overlay.id) : null;
    if (note && !note.isRest) {
      playMidi(noteToMidiInKey(note.noteName, note.accidental, note.octave, sheet.keySignature));
    }
  }

  function handleNoteKeydown(event: KeyboardEvent, overlay: NoteOverlay): void {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    app.selectNote(overlay.staffId, overlay.measureId, overlay.id);
  }

  function handleNotePointerDown(event: PointerEvent, overlay: NoteOverlay): void {
    const staff = getStaff(overlay.staffId);
    const note = staff ? getNote(staff, overlay.id) : null;
    if (!staff || !note || note.isRest) return;

    event.stopPropagation();
    const target = event.currentTarget as HTMLButtonElement;
    target.setPointerCapture(event.pointerId);

    const clef = effectiveClef(staff, overlay.measureIndex);
    const step = noteToStaffStep(note.noteName, note.octave, clef);
    noteDrag = {
      pointerId: event.pointerId,
      staffId: staff.id,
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

    const staff = getStaff(drag.staffId);
    if (!staff) return;

    const nextStep = drag.baseStep + Math.round((drag.startY - event.clientY) / STEP_DRAG_PX);
    if (!drag.dragging) {
      if (nextStep === drag.baseStep) return;
      event.preventDefault();
      if (app.activeStaffId !== staff.id || app.selectedNoteId !== drag.noteId) {
        app.selectNote(staff.id, drag.measureId, drag.noteId);
      }
      app.beginHistoryBatch();
      noteDrag = { ...drag, dragging: true };
    } else {
      event.preventDefault();
    }

    const activeDrag = noteDrag;
    if (!activeDrag || nextStep === activeDrag.lastStep) return;

    const clef = effectiveClef(staff, activeDrag.measureIndex);
    const pitch = staffStepToNote(nextStep, clef);
    app.setNotePitch(staff.id, activeDrag.measureId, activeDrag.noteId, pitch.name, activeDrag.accidental, pitch.octave);
    playMidi(noteToMidiInKey(pitch.name, activeDrag.accidental, pitch.octave, sheet.keySignature), 0.45);
    noteDrag = { ...activeDrag, lastStep: nextStep };
  }

  function finishNoteDrag(event: PointerEvent): void {
    const drag = noteDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;

    const target = event.currentTarget as HTMLButtonElement;
    if (target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId);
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
    if (target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId);
    if (drag.dragging) app.endHistoryBatch();
    noteDrag = null;
  }

  function noteOverlayClass(overlay: NoteOverlay): string {
    const selected = app.activeStaffId === overlay.staffId && app.selectedNoteId === overlay.id;
    const playing = app.playingNoteIds.includes(overlay.id);
    return [
      'linked-note-hit',
      selected ? 'selected' : '',
      playing ? 'playing' : '',
      overlay.isRest ? 'rest' : '',
    ].filter(Boolean).join(' ');
  }

  function measureOverlayClass(overlay: MeasureOverlay): string {
    const overlayStaff = getStaff(overlay.staffId);
    const insertionMeasureId = app.activeStaffId === overlay.staffId && app.activeMeasureId
      ? app.activeMeasureId
      : overlayStaff?.measures[overlayStaff.measures.length - 1]?.id;
    const usesTrailing = overlayStaff ? shouldRenderTrailingMeasure(overlayStaff) : false;
    const selected =
      (
        !overlay.virtual
        &&
        app.activeStaffId === overlay.staffId
        && app.selectedMeasureExplicit
        && app.selectedMeasureId === overlay.measureId
        && !app.selectedNoteId
      )
      || (app.recordMode && hoverMeasure?.id === overlay.id)
      || (
        app.recordMode
        && app.activeStaffId === overlay.staffId
        && !app.selectedNoteId
        && insertionMeasureId === overlay.measureId
        && overlay.virtual === usesTrailing
      );
    return ['linked-measure-hit', selected ? 'selected' : ''].filter(Boolean).join(' ');
  }

  function previewAddsMeasure(staff: Staff, measure: { id: string; notes: Note[] }): boolean {
    if (app.activeStaffId !== staff.id) return false;
    if (app.selectedNoteId || app.selectedMeasureExplicit) return false;
    const lastMeasureId = staff.measures[staff.measures.length - 1]?.id ?? null;
    if (!lastMeasureId || measure.id !== lastMeasureId) return false;
    const cap = getMeasureCapacity(sheet.timeSignature);
    const used = measureUsedBeatsForVoice(measure.notes, app.selectedVoice);
    const need = durationToBeats(app.selectedDuration, app.isDotted);
    return used > 0 && used + need > cap + 0.001;
  }

  function voiceMeasureGroups(
    staffId: string,
    measureId: string,
    voice: 1 | 2
  ): Array<{ onset: number; noteIds: string[] }> {
    const staff = getStaff(staffId);
    const measure = staff?.measures.find((candidate) => candidate.id === measureId);
    if (!measure) return [];

    const groups: Array<{ onset: number; noteIds: string[] }> = [];
    for (let index = 0; index < measure.notes.length; index++) {
      const note = measure.notes[index];
      if (!note || (note.voice ?? 1) !== voice || note.chord) continue;
      const onset = getNoteOnsetBeatsForVoice(measure.notes, index, voice);
      const noteIds = [note.id];
      let cursor = index + 1;
      while (cursor < measure.notes.length) {
        const chordNote = measure.notes[cursor];
        if (!chordNote || (chordNote.voice ?? 1) !== voice || !chordNote.chord) break;
        noteIds.push(chordNote.id);
        cursor += 1;
      }
      groups.push({ onset, noteIds });
    }
    return groups;
  }

  function measureCursorBounds(measure: MeasureOverlay): { startX: number; endX: number } {
    const horizontalPadding = Math.min(16, Math.max(10, measure.rect.width * 0.08));
    return {
      startX: measure.rect.left + horizontalPadding,
      endX: measure.rect.left + measure.rect.width - horizontalPadding,
    };
  }

  function estimateInsertionX(staffId: string, measureId: string, voice: 1 | 2): number | null {
    const measureOverlay = measureOverlays.find((overlay) => overlay.staffId === staffId && overlay.measureId === measureId && !overlay.virtual);
    const staff = getStaff(staffId);
    const measure = staff?.measures.find((candidate) => candidate.id === measureId);
    if (!measureOverlay || !measure) return null;

    const bounds = measureCursorBounds(measureOverlay);
    const groups = voiceMeasureGroups(staffId, measureId, voice)
      .map((group) => {
        const overlay = group.noteIds
          .map((id) => noteOverlays.find((candidate) => candidate.staffId === staffId && candidate.id === id))
          .find(Boolean);
        return overlay ? { onset: group.onset, x: overlay.timingX } : null;
      })
      .filter((entry): entry is { onset: number; x: number } => !!entry)
      .sort((left, right) => left.onset - right.onset);

    const used = measureUsedBeatsForVoice(measure.notes, voice);
    if (groups.length === 0) {
      return paddingOverlays.find((overlay) => overlay.staffId === staffId && overlay.measureId === measureId && overlay.voice === voice)?.timingX
        ?? measureOverlay.rect.centerX;
    }

    const cap = getMeasureCapacity(sheet.timeSignature);
    let beatWidth = Math.max(18, (bounds.endX - bounds.startX) / Math.max(cap, 1));
    const beatWidths: number[] = [];
    for (let index = 1; index < groups.length; index++) {
      const prev = groups[index - 1];
      const next = groups[index];
      if (!prev || !next) continue;
      const beatDelta = next.onset - prev.onset;
      if (beatDelta <= 0.001) continue;
      beatWidths.push((next.x - prev.x) / beatDelta);
    }
    if (beatWidths.length > 0) {
      beatWidth = beatWidths.reduce((sum, value) => sum + value, 0) / beatWidths.length;
    }

    const startX = Math.max(bounds.startX, groups[0].x - groups[0].onset * beatWidth);
    const x = startX + used * beatWidth;
    return Math.max(bounds.startX, Math.min(bounds.endX, x));
  }

  function previewRectsForActiveStaff(activeStaff: Staff): PreviewRect[] {
    return staves
      .map((staff) => {
        const lastMeasure = staff.measures[staff.measures.length - 1];
        if (!lastMeasure) return null;
        const overlay = measureOverlays.find((candidate) => candidate.staffId === staff.id && candidate.measureId === lastMeasure.id);
        if (!overlay) return null;
        const width = Math.max(104, overlay.rect.width * (staff.measures.length > 1 ? 1 : 0.58));
        return {
          id: `${staff.id}:preview`,
          staffId: staff.id,
          measureId: lastMeasure.id,
          measureIndex: staff.measures.length - 1,
          left: overlay.rect.left + overlay.rect.width + 1,
          top: overlay.rect.top,
          width,
          height: overlay.rect.height,
          active: staff.id === activeStaff.id,
        };
      })
      .filter((rect): rect is PreviewRect => !!rect);
  }

  function currentSelectionCursor(): CursorLayout | null {
    const activeStaff = app.activeStaffId ? getStaff(app.activeStaffId) : null;
    if (app.recordMode && hoverPreviewRect) {
      const previewStaff = getStaff(hoverPreviewRect.staffId) ?? activeStaff ?? staves[0] ?? null;
      if (!previewStaff) return null;
      const previewRects = previewRectsForActiveStaff(previewStaff);
      return {
        staffId: hoverPreviewRect.staffId,
        measureIndex: hoverPreviewRect.measureIndex,
        measureRect: {
          left: hoverPreviewRect.left,
          top: hoverPreviewRect.top,
          width: hoverPreviewRect.width,
          height: hoverPreviewRect.height,
          centerX: hoverPreviewRect.left + hoverPreviewRect.width / 2,
          centerY: hoverPreviewRect.top + hoverPreviewRect.height / 2,
        },
        x: hoverPreviewRect.left + Math.min(28, hoverPreviewRect.width * 0.18),
        top: hoverPreviewRect.top + 5,
        height: Math.max(20, hoverPreviewRect.height - 10),
        previewRects,
        previewPadding: Math.max(...previewRects.map((rect) => rect.width), 0) + 28,
      };
    }

    if (app.recordMode && hoverMeasure) {
      return {
        staffId: hoverMeasure.staffId,
        measureIndex: hoverMeasure.measureIndex,
        measureRect: hoverMeasure.rect,
        x: hoverMeasure.virtual
          ? measureCursorBounds(hoverMeasure).startX
          : estimateInsertionX(hoverMeasure.staffId, hoverMeasure.measureId, app.selectedVoice) ?? hoverMeasure.rect.centerX,
        top: hoverMeasure.rect.top + 5,
        height: Math.max(20, hoverMeasure.rect.height - 10),
        previewRects: [],
        previewPadding: 0,
      };
    }

    if (!activeStaff || !staves.some((staff) => staff.id === activeStaff.id)) return null;

    if (app.selectedNoteId) {
      const noteOverlay = noteOverlays.find((overlay) => overlay.staffId === activeStaff.id && overlay.id === app.selectedNoteId);
      if (!noteOverlay) return null;
      const measureOverlay = measureOverlays.find((overlay) => overlay.staffId === activeStaff.id && overlay.measureId === noteOverlay.measureId && !overlay.virtual);
      if (!measureOverlay) return null;
      return {
        staffId: activeStaff.id,
        measureIndex: noteOverlay.measureIndex,
        measureRect: measureOverlay.rect,
        x: noteOverlay.timingX,
        top: measureOverlay.rect.top + 5,
        height: Math.max(20, measureOverlay.rect.height - 10),
        previewRects: [],
        previewPadding: 0,
      };
    }

    const measureId = app.activeMeasureId && activeStaff.measures.some((measure) => measure.id === app.activeMeasureId)
      ? app.activeMeasureId
      : activeStaff.measures[activeStaff.measures.length - 1]?.id ?? null;
    if (!measureId) return null;

    const measure = activeStaff.measures.find((candidate) => candidate.id === measureId);
    if (!measure) return null;
    const useTrailing = previewAddsMeasure(activeStaff, measure);
    const measureOverlay = measureOverlays.find((overlay) => overlay.staffId === activeStaff.id && overlay.measureId === measureId && overlay.virtual === useTrailing)
      ?? measureOverlays.find((overlay) => overlay.staffId === activeStaff.id && overlay.measureId === measureId);
    if (!measureOverlay) return null;

    const x = measureOverlay.virtual
      ? measureCursorBounds(measureOverlay).startX
      : estimateInsertionX(activeStaff.id, measureId, app.selectedVoice) ?? measureOverlay.rect.centerX;
    return {
      staffId: activeStaff.id,
      measureIndex: measureOverlay.measureIndex,
      measureRect: measureOverlay.rect,
      x,
      top: measureOverlay.rect.top + 5,
      height: Math.max(20, measureOverlay.rect.height - 10),
      previewRects: [],
      previewPadding: 0,
    };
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

<div class="linked-osmd-wrapper" bind:this={wrapperEl} style={`padding-right:${previewPaddingRight}px;`}>
  <div class="linked-osmd-host" bind:this={hostEl}></div>
  {#if !loading && !renderError}
    <div class="linked-osmd-overlay">
      {#each staffLabels as label (label.staffId)}
        <div class="linked-staff-controls" style={`left:${label.controlLeft}px;top:${label.centerY}px;`}>
          <button
            class="linked-staff-label"
            class:active={app.activeStaffId === label.staffId}
            title={`Activate staff ${label.staffNumber}`}
            aria-label={`Activate staff ${label.staffNumber}`}
            onclick={(event) => {
              event.stopPropagation();
              activateStaff(label.staffId);
            }}
          >
            {label.staffNumber}
          </button>
          <button
            class="linked-staff-play"
            class:active={app.isPlaybackStaffSelected(label.staffId)}
            title={app.isPlaybackStaffSelected(label.staffId)
              ? `Remove staff ${label.staffNumber} from selected playback`
              : `Add staff ${label.staffNumber} to selected playback`}
            aria-label={app.isPlaybackStaffSelected(label.staffId)
              ? `Remove staff ${label.staffNumber} from selected playback`
              : `Add staff ${label.staffNumber} to selected playback`}
            onclick={(event) => togglePlaybackSelect(event, label.staffId)}
          >
            {#if app.isPlaybackStaffSelected(label.staffId)}
              <Volume2 size={12} strokeWidth={1.9} />
            {:else}
              <VolumeX size={12} strokeWidth={1.9} />
            {/if}
          </button>
        </div>
      {/each}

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

      {#if selectionCursor?.previewRects.length}
        <svg class="linked-preview-overlay" aria-hidden="true">
          {#each selectionCursor.previewRects as rect (rect.id)}
            {@const metrics = measureLineMetrics({
              left: rect.left,
              top: rect.top,
              width: rect.width,
              height: rect.height,
              centerX: rect.left + rect.width / 2,
              centerY: rect.top + rect.height / 2,
            })}
            <line
              x1={rect.left}
              y1={metrics.topLineY}
              x2={rect.left}
              y2={metrics.bottomLineY}
              stroke="color-mix(in oklch, var(--ink) 72%, transparent)"
              stroke-width="1.1"
              opacity="0.55"
            />
            {#each [0, 1, 2, 3, 4] as lineIndex}
              <line
                x1={rect.left + 1}
                y1={metrics.topLineY + lineIndex * 2 * metrics.halfStepPx}
                x2={rect.left + rect.width - 1}
                y2={metrics.topLineY + lineIndex * 2 * metrics.halfStepPx}
                stroke="var(--staff-line)"
                stroke-width="0.95"
                opacity={rect.active ? 0.52 : 0.34}
              />
            {/each}
            <line
              x1={rect.left + rect.width}
              y1={metrics.topLineY}
              x2={rect.left + rect.width}
              y2={metrics.bottomLineY}
              stroke="color-mix(in oklch, var(--ink) 66%, transparent)"
              stroke-width={rect.active ? 1.2 : 1}
              opacity={rect.active ? 0.5 : 0.34}
            />
          {/each}
        </svg>

        {#each selectionCursor.previewRects as rect (rect.id)}
          <button
            class="linked-preview-measure"
            class:active={rect.active}
            style={`left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;`}
            title="Add note at end"
            aria-label={`Add note after measure ${rect.measureIndex + 1}`}
            onclick={(event) => recordMeasureClick(rect.staffId, rect.measureId, rect.measureIndex, {
              left: rect.left,
              top: rect.top,
              width: rect.width,
              height: rect.height,
              centerX: rect.left + rect.width / 2,
              centerY: rect.top + rect.height / 2,
            }, event)}
            onpointerenter={(event) => handlePreviewHover(event, rect)}
            onpointermove={(event) => handlePreviewHover(event, rect)}
            onpointerleave={() => clearPreviewHover(rect)}
          ></button>
        {/each}
      {/if}

      {#if previewNote && selectionCursor}
        <svg class="linked-preview-overlay" aria-hidden="true">
          {#if previewNote.rest}
            {@const restY = selectionCursor.measureRect.centerY}
            <rect
              x={selectionCursor.x - 7}
              y={restY - 4}
              width="14"
              height="8"
              rx="1.5"
              fill="var(--accent)"
              opacity="0.85"
            />
            {#if app.isDotted}
              <circle cx={selectionCursor.x + 11} cy={restY - 1} r="2" fill="var(--accent)" opacity="0.85" />
            {/if}
          {:else if previewNote.note}
            {@const step = noteToStaffStep(previewNote.note.name, previewNote.note.octave, effectiveClef(getStaff(selectionCursor.staffId)!, selectionCursor.measureIndex))}
            {@const py = noteYForStep(selectionCursor.measureRect, step)}
            {@const stemUp = step < 4}
            {@const previewAcc = displayAccidental(previewNote.note)}
            {#each ledgerLines(step) as lineStep}
              <line
                x1={selectionCursor.x - 8}
                y1={noteYForStep(selectionCursor.measureRect, lineStep)}
                x2={selectionCursor.x + 8}
                y2={noteYForStep(selectionCursor.measureRect, lineStep)}
                stroke="var(--accent)"
                stroke-width="1.35"
                opacity="0.8"
              />
            {/each}
            {#if previewAcc}
              <text
                x={selectionCursor.x - 14}
                y={py + 3}
                fill="var(--accent)"
                font-size="11"
                text-anchor="middle"
                font-family="'Times New Roman', serif"
                opacity="0.85"
              >{accText(previewAcc)}</text>
            {/if}
            <ellipse
              cx={selectionCursor.x}
              cy={py}
              rx="6.1"
              ry="3.35"
              transform={`rotate(-20,${selectionCursor.x},${py})`}
              fill={app.selectedDuration === '1' || app.selectedDuration === '2' ? 'var(--surface)' : 'var(--accent)'}
              stroke="var(--accent)"
              stroke-width="1.35"
              opacity="0.85"
            />
            {#if app.selectedDuration !== '1'}
              {@const stemX = stemUp ? selectionCursor.x + 5 : selectionCursor.x - 5}
              <line
                x1={stemX}
                y1={py}
                x2={stemX}
                y2={stemUp ? py - 30 : py + 30}
                stroke="var(--accent)"
                stroke-width="1.25"
                opacity="0.85"
              />
            {/if}
            {#if app.isDotted}
              <circle cx={selectionCursor.x + 11} cy={py - 1.5} r="2" fill="var(--accent)" opacity="0.85" />
            {/if}
          {/if}
        </svg>
      {/if}

      {#if !app.isPlaying && selectionCursor}
        <div
          class="linked-osmd-cursor editing"
          data-voice={app.selectedVoice}
          style={`left:${selectionCursor.x}px;top:${selectionCursor.top}px;height:${selectionCursor.height}px;`}
        >
          <span>V{app.selectedVoice}</span>
        </div>
      {/if}

      {#if playbackCursor}
        {@const cursor = playbackCursor}
        <div
          class="linked-osmd-cursor playing"
          style={`left:${cursor.x}px;top:${cursor.top}px;height:${cursor.height}px;`}
        ></div>
      {/if}
    </div>
  {/if}
  {#if loading}
    <div class="linked-osmd-state">Rendering...</div>
  {:else if renderError}
    <div class="linked-osmd-state">{renderError}</div>
  {/if}
</div>

<style>
  .linked-osmd-wrapper {
    position: relative;
    width: max-content;
    min-width: 100%;
    padding-left: 0;
  }

  .linked-osmd-host {
    position: relative;
    z-index: 1;
    width: max-content;
    min-width: 100%;
    padding-left: 56px;
  }

  .linked-osmd-host :global(svg.linked-osmd-svg) {
    display: block;
    height: auto;
    max-width: none;
  }

  .linked-osmd-overlay {
    position: absolute;
    inset: 0;
    z-index: 2;
    pointer-events: none;
  }

  .linked-measure-hit,
  .linked-note-hit {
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

  .linked-staff-label {
    display: inline-grid;
    min-width: 18px;
    height: 18px;
    padding: 0 5px;
    place-items: center;
    border: 1px solid color-mix(in oklch, var(--accent) 24%, var(--line));
    border-radius: 999px;
    background: color-mix(in oklch, var(--surface) 88%, white);
    color: var(--ink-2);
    box-shadow: 0 1px 3px rgb(18 24 29 / 0.08);
    font: 600 10px/1 "JetBrains Mono", ui-monospace, monospace;
    cursor: pointer;
  }

  .linked-staff-controls {
    position: absolute;
    z-index: 3;
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    width: 32px;
    gap: 5px;
    transform: translateY(-50%);
  }

  .linked-staff-label.active {
    border-color: color-mix(in oklch, var(--accent) 56%, var(--line));
    background: color-mix(in oklch, var(--accent) 10%, var(--surface));
    color: var(--accent);
  }

  .linked-staff-play {
    display: inline-grid;
    width: 20px;
    height: 20px;
    place-items: center;
    padding: 0;
    border: 1px solid var(--line);
    border-radius: 999px;
    background: color-mix(in oklch, var(--surface) 88%, white);
    color: var(--ink-3);
    cursor: pointer;
  }

  .linked-staff-play.active {
    border-color: color-mix(in oklch, var(--accent) 52%, var(--line));
    background: color-mix(in oklch, var(--accent) 10%, var(--surface));
    color: var(--accent);
  }

  .linked-measure-hit:hover {
    outline: 1px dashed color-mix(in oklch, var(--accent) 44%, transparent);
    outline-offset: -2px;
    background: color-mix(in oklch, var(--accent) 5%, transparent);
  }

  .linked-measure-hit.selected {
    background: color-mix(in oklch, var(--accent) 10%, transparent);
    outline: 2px solid color-mix(in oklch, var(--accent) 56%, transparent);
    outline-offset: -2px;
    box-shadow: inset 0 0 0 1px color-mix(in oklch, white 35%, transparent);
  }

  .linked-note-hit:hover {
    background: color-mix(in oklch, var(--accent) 7%, transparent);
  }

  .linked-note-hit.selected {
    background: color-mix(in oklch, var(--accent) 13%, transparent);
    box-shadow:
      inset 0 0 0 2px color-mix(in oklch, var(--accent) 68%, transparent),
      0 0 0 1px color-mix(in oklch, white 24%, transparent);
  }

  .linked-note-hit.playing {
    background: color-mix(in oklch, oklch(84% 0.12 78) 32%, transparent);
    box-shadow: inset 0 0 0 2px color-mix(in oklch, oklch(78% 0.14 78) 55%, transparent);
  }

  .linked-preview-measure {
    position: absolute;
    z-index: 2;
    padding: 0;
    border: 0;
    border-radius: 0;
    background: transparent;
    cursor: pointer;
  }

  .linked-preview-measure:hover {
    background: color-mix(in oklch, var(--accent) 4%, transparent);
    outline: 1px dashed color-mix(in oklch, var(--accent) 34%, transparent);
    outline-offset: -2px;
  }

  .linked-preview-measure.active {
    background: linear-gradient(180deg, color-mix(in oklch, var(--accent) 5%, transparent), transparent 62%);
  }

  .linked-osmd-cursor {
    position: absolute;
    z-index: 3;
    width: 3px;
    margin-left: -1.5px;
    border-radius: 999px;
    background: color-mix(in oklch, var(--accent) 72%, white);
    pointer-events: none;
    opacity: 0.82;
    box-shadow: 0 0 0 1px color-mix(in oklch, white 18%, transparent), 0 0 10px color-mix(in oklch, var(--accent) 28%, transparent);
  }

  .linked-osmd-cursor.playing {
    background: color-mix(in oklch, oklch(78% 0.14 78) 72%, white);
    opacity: 0.95;
  }

  .linked-osmd-cursor.editing[data-voice="2"] {
    background: color-mix(in oklch, #7c3aed 74%, white);
    box-shadow: 0 0 0 1px color-mix(in oklch, white 18%, transparent), 0 0 10px rgb(124 58 237 / 0.28);
  }

  .linked-osmd-cursor.editing span {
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

  .linked-osmd-cursor.editing[data-voice="2"] span {
    background: #7c3aed;
  }

  .linked-osmd-state {
    display: grid;
    min-height: 72px;
    place-items: center;
    color: var(--ink-3);
    font: 12px/1.2 "JetBrains Mono", ui-monospace, monospace;
  }

  .linked-preview-overlay {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: visible;
    pointer-events: none;
  }
</style>
