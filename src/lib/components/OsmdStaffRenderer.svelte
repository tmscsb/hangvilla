<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { app } from '$lib/state.svelte';
  import { buildStaffMusicXml } from '$lib/musicxml';
  import {
    durationToBeats,
    getMeasureCapacity,
    noteToStaffStep,
    noteToMidiInKey,
    staffStepToNote,
    type Duration,
    type Note,
    type Sheet,
    type Staff,
  } from '$lib/music';
  import { playMidi } from '$lib/audio';
  import LegacyStaffRenderer from '$lib/components/StaffRenderer.svelte';

  interface Props {
    staff: Staff;
    sheet: Sheet;
    isFirst?: boolean;
    onNoteClick?: (staffId: string, measureId: string, noteId: string) => void;
    onMeasureClick?: (staffId: string, measureId: string) => void;
    compact?: boolean;
    screenSize?: 'mobile' | 'tablet' | 'desktop';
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
    measureIndex: number;
    rect: DomRectBox;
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

  type RenderedMeasureGroup = {
    voice: 1 | 2;
    onset: number;
    notes: Note[];
    padding?: boolean;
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
    isFirst = false,
    onNoteClick,
    onMeasureClick,
    compact = false,
    screenSize = 'desktop',
  }: Props = $props();

  let wrapperEl = $state<HTMLDivElement | null>(null);
  let hostEl = $state<HTMLDivElement | null>(null);
  let loading = $state(true);
  let renderError = $state<string | null>(null);
  let measureOverlays = $state<MeasureOverlay[]>([]);
  let noteOverlays = $state<NoteOverlay[]>([]);
  let noteDrag = $state<NoteDragState | null>(null);
  let suppressClickNoteId = $state<string | null>(null);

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
      const renderData = buildStaffMusicXml(sheet, staff);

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

      updateOverlayLayout(renderData.measureIds);
      loading = false;
    } catch (error) {
      if (currentVersion !== renderVersion) return;
      renderError = (error as Error).message || 'OSMD render failed';
      measureOverlays = [];
      noteOverlays = [];
      loading = false;
    }
  }

  function updateOverlayLayout(measureIds = staff.measures.map((measure) => measure.id)): void {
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

    for (let measureIndex = 0; measureIndex < measureIds.length; measureIndex++) {
      const graphicalMeasure = measureList[measureIndex]?.[0];
      const measureId = measureIds[measureIndex];
      if (!graphicalMeasure || !measureId) continue;

      const measureRect = toDomRect(
        graphicalMeasure.PositionAndShape?.BoundingRectangle,
        wrapperRect,
        svgRect,
        viewBox,
        scaleX,
        scaleY,
      );
      if (measureRect) {
        nextMeasures.push({ id: measureId, measureIndex, rect: expandRect(measureRect, 4, 8, 6) });
      }

      const sourceMeasure = staff.measures[measureIndex];
      const measureEl = svgEl.querySelector(`.vf-measure[id="${measureIndex + 1}"]`);
      const renderedGroups = measureEl ? Array.from(measureEl.querySelectorAll<SVGGElement>('.vf-stavenote')) : [];
      const displayGroups = sourceMeasure ? buildRenderedMeasureGroups(sourceMeasure) : [];

      for (let groupIndex = 0; groupIndex < Math.min(renderedGroups.length, displayGroups.length); groupIndex++) {
        const renderedGroup = renderedGroups[groupIndex];
        const group = displayGroups[groupIndex];
        if (!renderedGroup || !group) continue;
        if (group.padding || group.notes.length === 0) continue;

        const onlyNote = group.notes.length === 1 ? group.notes[0] : undefined;
        if (onlyNote) {
          const rect = onlyNote.isRest
            ? domNodeToOverlayRect(renderedGroup, wrapperRect)
            : noteheadRectForGroup(renderedGroup, wrapperRect) ?? domNodeToOverlayRect(renderedGroup, wrapperRect);
          if (!rect) continue;
          nextNotes.push({
            id: onlyNote.id,
            measureId,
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
              measureId,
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
            measureId,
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

  function handleMeasureSelect(measureId: string): void {
    onMeasureClick?.(staff.id, measureId);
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
    const selected = app.activeStaffId === staff.id && app.selectedMeasureExplicit && app.selectedMeasureId === overlay.id && !app.selectedNoteId;
    return ['osmd-measure-hit', selected ? 'selected' : ''].filter(Boolean).join(' ');
  }

  function currentCursorOverlay(): NoteOverlay | MeasureOverlay | null {
    if (app.activeStaffId !== staff.id) return null;
    if (app.selectedNoteId) {
      return noteOverlays.find((overlay) => overlay.id === app.selectedNoteId) ?? null;
    }

    const measureId = app.activeMeasureId && staff.measures.some((measure) => measure.id === app.activeMeasureId)
      ? app.activeMeasureId
      : staff.measures[staff.measures.length - 1]?.id;
    if (!measureId) return null;
    return measureOverlays.find((overlay) => overlay.id === measureId) ?? null;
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

{#if renderError}
  <LegacyStaffRenderer
    {staff}
    {sheet}
    {isFirst}
    {onNoteClick}
    {onMeasureClick}
    {compact}
    {screenSize}
  />
{:else}
  <div class="osmd-wrapper" bind:this={wrapperEl}>
    <div class="osmd-host" bind:this={hostEl}></div>

    {#if !loading}
      <div class="osmd-overlay">
        {#each measureOverlays as overlay (overlay.id)}
          <button
            class={measureOverlayClass(overlay)}
            style={`left:${overlay.rect.left}px;top:${overlay.rect.top}px;width:${overlay.rect.width}px;height:${overlay.rect.height}px;`}
            title="Select measure"
            aria-label={`Select measure ${overlay.measureIndex + 1}`}
            onclick={() => handleMeasureSelect(overlay.id)}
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

        {#if currentPlaybackCursor()}
          {@const cursor = currentPlaybackCursor()!}
          <div
            class="osmd-cursor playing"
            style={`left:${cursor.x}px;top:${cursor.top}px;height:${cursor.height}px;`}
          ></div>
        {:else if currentCursorOverlay()}
          {@const cursor = currentCursorOverlay()!}
          <div
            class="osmd-cursor"
            style={`left:${cursor.rect.centerX}px;top:${cursor.rect.top + 6}px;height:${Math.max(20, cursor.rect.height - 12)}px;`}
          ></div>
        {/if}
      </div>
    {/if}
  </div>
{/if}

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

  .osmd-cursor.playing {
    background: color-mix(in oklch, oklch(78% 0.14 78) 72%, white);
    opacity: 0.95;
  }
</style>
