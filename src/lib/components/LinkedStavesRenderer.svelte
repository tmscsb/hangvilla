<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { app } from '$lib/state.svelte';
  import { buildStavesMusicXml } from '$lib/musicxml';
  import {
    durationToBeats,
    getMeasureCapacity,
    noteToMidiInKey,
    noteToStaffStep,
    staffStepToNote,
    type Duration,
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
    top: number;
    centerY: number;
    left: number;
  };

  let { sheet, staves }: Props = $props();

  let wrapperEl = $state<HTMLDivElement | null>(null);
  let hostEl = $state<HTMLDivElement | null>(null);
  let loading = $state(true);
  let renderError = $state<string | null>(null);
  let measureOverlays = $state<MeasureOverlay[]>([]);
  let noteOverlays = $state<NoteOverlay[]>([]);
  let staffLabels = $state<StaffLabel[]>([]);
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
    staves,
  }));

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
      const renderData = buildStavesMusicXml(sheet, staves);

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
    const nextStaffLabels: StaffLabel[] = [];
    const maxMeasureCount = Math.max(...staves.map((staff) => staff.measures.length), 0);

    for (let measureIndex = 0; measureIndex < maxMeasureCount; measureIndex++) {
      const staffMeasureEls = measureElsByNumber.get(String(measureIndex + 1)) ?? [];

      for (let staffIndex = 0; staffIndex < staves.length; staffIndex++) {
        const staff = staves[staffIndex];
        const sourceMeasure = staff?.measures[measureIndex];
        const measureEl = staffMeasureEls[staffIndex];
        if (!staff || !sourceMeasure || !measureEl) continue;

        const measureRect = domNodeToOverlayRect(measureEl, wrapperRect);
        if (measureRect) {
          if (measureIndex === 0) {
            const staffNumber = sheet.staves.findIndex((candidate) => candidate.id === staff.id) + 1;
            if (staffNumber > 0) {
              nextStaffLabels.push({
                staffId: staff.id,
                staffNumber,
                top: measureRect.top,
                centerY: measureRect.centerY,
                left: Math.max(4, measureRect.left - 28),
              });
            }
          }
          nextMeasures.push({
            id: `${staff.id}:${sourceMeasure.id}`,
            staffId: staff.id,
            measureId: sourceMeasure.id,
            measureIndex,
            rect: expandRect(measureRect, 4, 8, 6),
          });
        }

        const renderedGroups = Array.from(measureEl.querySelectorAll<SVGGElement>('.vf-stavenote'));
        const displayGroups = buildRenderedMeasureGroups(sourceMeasure);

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
              staffId: staff.id,
              measureId: sourceMeasure.id,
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
                measureId: sourceMeasure.id,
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
              measureId: sourceMeasure.id,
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

  function handleMeasureSelect(overlay: MeasureOverlay): void {
    app.selectMeasure(overlay.staffId, overlay.measureId);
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
    const selected =
      app.activeStaffId === overlay.staffId
      && app.selectedMeasureExplicit
      && app.selectedMeasureId === overlay.measureId
      && !app.selectedNoteId;
    return ['linked-measure-hit', selected ? 'selected' : ''].filter(Boolean).join(' ');
  }

  function currentCursorOverlay(): NoteOverlay | MeasureOverlay | null {
    const activeStaff = app.activeStaffId ? getStaff(app.activeStaffId) : null;
    if (!activeStaff) return null;

    if (app.selectedNoteId) {
      return noteOverlays.find((overlay) => overlay.staffId === activeStaff.id && overlay.id === app.selectedNoteId) ?? null;
    }

    const measureId = app.activeMeasureId && activeStaff.measures.some((measure) => measure.id === app.activeMeasureId)
      ? app.activeMeasureId
      : activeStaff.measures[activeStaff.measures.length - 1]?.id;
    if (!measureId) return null;
    return measureOverlays.find((overlay) => overlay.staffId === activeStaff.id && overlay.measureId === measureId) ?? null;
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

<div class="linked-osmd-wrapper" bind:this={wrapperEl}>
  <div class="linked-osmd-host" bind:this={hostEl}></div>
  {#if !loading && !renderError}
    <div class="linked-osmd-overlay">
      {#each staffLabels as label (label.staffId)}
        <div
          class="linked-staff-label"
          style={`left:${label.left}px;top:${label.centerY}px;`}
          aria-hidden="true"
        >
          {label.staffNumber}
        </div>
      {/each}

      {#each measureOverlays as overlay (overlay.id)}
        <button
          class={measureOverlayClass(overlay)}
          style={`left:${overlay.rect.left}px;top:${overlay.rect.top}px;width:${overlay.rect.width}px;height:${overlay.rect.height}px;`}
          title="Select measure"
          aria-label={`Select measure ${overlay.measureIndex + 1}`}
          onclick={() => handleMeasureSelect(overlay)}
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
          class="linked-osmd-cursor playing"
          style={`left:${cursor.x}px;top:${cursor.top}px;height:${cursor.height}px;`}
        ></div>
      {:else if currentCursorOverlay()}
        {@const cursor = currentCursorOverlay()!}
        <div
          class="linked-osmd-cursor"
          style={`left:${cursor.rect.centerX}px;top:${cursor.rect.top + 6}px;height:${Math.max(20, cursor.rect.height - 12)}px;`}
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
  }

  .linked-osmd-host {
    position: relative;
    z-index: 1;
    width: max-content;
    min-width: 100%;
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
    position: absolute;
    z-index: 3;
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
    transform: translateY(-50%);
    pointer-events: none;
  }

  .linked-measure-hit:hover {
    outline: 1px dashed color-mix(in oklch, var(--accent) 30%, transparent);
    outline-offset: -2px;
  }

  .linked-measure-hit.selected {
    background: color-mix(in oklch, var(--accent) 7%, transparent);
    outline: 2px solid color-mix(in oklch, var(--accent) 42%, transparent);
    outline-offset: -2px;
  }

  .linked-note-hit:hover {
    background: color-mix(in oklch, var(--accent) 6%, transparent);
  }

  .linked-note-hit.selected {
    background: color-mix(in oklch, var(--accent) 10%, transparent);
    box-shadow: inset 0 0 0 2px color-mix(in oklch, var(--accent) 60%, transparent);
  }

  .linked-note-hit.playing {
    background: color-mix(in oklch, oklch(84% 0.12 78) 32%, transparent);
    box-shadow: inset 0 0 0 2px color-mix(in oklch, oklch(78% 0.14 78) 55%, transparent);
  }

  .linked-osmd-cursor {
    position: absolute;
    z-index: 3;
    width: 2px;
    margin-left: -1px;
    border-radius: 999px;
    background: color-mix(in oklch, var(--accent) 72%, white);
    pointer-events: none;
    opacity: 0.7;
  }

  .linked-osmd-cursor.playing {
    background: color-mix(in oklch, oklch(78% 0.14 78) 72%, white);
    opacity: 0.95;
  }

  .linked-osmd-state {
    display: grid;
    min-height: 72px;
    place-items: center;
    color: var(--ink-3);
    font: 12px/1.2 "JetBrains Mono", ui-monospace, monospace;
  }
</style>
