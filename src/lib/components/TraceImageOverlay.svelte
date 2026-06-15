<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { durationToBeats, genId, getMeasureCapacity, noteToMidiInKey, staffStepToNote, type Accidental, type Clef, type Duration, type Measure, type Note, type NoteName } from '$lib/music';
  import { ensureAudioReady, playMidi, playSequence } from '$lib/audio';
  import OsmdStaffRenderer from '$lib/components/OsmdStaffRenderer.svelte';
  import type { ImageOmrDebug, ImageOmrDebugStaff } from '$lib/image-omr';
  import {
    nearestStaffStepAt,
    staffEnvelopeAt,
    staffLineYAt,
    staffLocalSpacingAt,
    staffStepPathPoints,
    staffStepYAt,
  } from '$lib/image-omr-geometry';
  import Play from '@lucide/svelte/icons/play';
  import Undo2 from '@lucide/svelte/icons/undo-2';
  import ZoomIn from '@lucide/svelte/icons/zoom-in';
  import ZoomOut from '@lucide/svelte/icons/zoom-out';
  import X from '@lucide/svelte/icons/x';

  const DURATIONS: Array<{ value: Duration; label: string }> = [
    { value: '1', label: 'Whole' },
    { value: '2', label: 'Half' },
    { value: '4', label: 'Quarter' },
    { value: '8', label: '8th' },
    { value: '16', label: '16th' },
  ];

  type TraceMark = {
    id: string;
    x: number;
    y: number;
    label: string;
    staffIndex: number;
    name: NoteName;
    octave: number;
    duration: Duration;
    dotted: boolean;
    isRest: boolean;
  };

  let imgEl = $state<HTMLImageElement | null>(null);
  let overlaySvgEl = $state<SVGSVGElement | null>(null);
  let lastLabel = $state('');
  let marks = $state<TraceMark[]>([]);
  let sourceStaffIndex = $state(0);
  let traceKey = $state('');
  let traceRestMode = $state(false);
  let zoom = $state(0.75);
  let tracePlaying = $state(false);
  let selectedMarkId = $state<string | null>(null);
  let showDebugDetails = $state(false);
  let showStaffPred = $state(false);
  let showSymbolPred = $state(false);
  let showNoteheadPred = $state(false);
  let showStemsRestsPred = $state(false);
  let showClefsKeysPred = $state(false);
  let showRawComponents = $state(false);
  let debugMapUrls = $state<Record<string, string>>({});
  let clefOverrides = $state<Record<number, Clef>>({});

  function makeOverlayImageUrl(pred: Uint8Array | null, width: number, height: number, color: string): string | null {
    if (!pred) return null;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const imgData = ctx.createImageData(width, height);
    for (let i = 0; i < pred.length; i++) {
      if (pred[i]) {
        imgData.data[i * 4] = parseInt(color.slice(1, 3), 16);
        imgData.data[i * 4 + 1] = parseInt(color.slice(3, 5), 16);
        imgData.data[i * 4 + 2] = parseInt(color.slice(5, 7), 16);
        imgData.data[i * 4 + 3] = 180;
      }
    }
    ctx.putImageData(imgData, 0, 0);
    return canvas.toDataURL('image/png');
  }

  function updatePredictionOverlays(): void {
    if (!debug) return;
    const { width, height } = debug;
    const stages = debug.omrStages;
    const urls: Record<string, string> = {};
    if (showStaffPred && stages?.staffPred) {
      urls.staffPred = makeOverlayImageUrl(stages.staffPred, width, height, '#ff4444') ?? '';
    }
    if (showSymbolPred && stages?.symbolPred) {
      urls.symbolPred = makeOverlayImageUrl(stages.symbolPred, width, height, '#4444ff') ?? '';
    }
    if (showNoteheadPred && stages?.noteheadPred) {
      urls.noteheadPred = makeOverlayImageUrl(stages.noteheadPred, width, height, '#44ff44') ?? '';
    }
    if (showStemsRestsPred && stages?.stemsRestsPred) {
      urls.stemsRestsPred = makeOverlayImageUrl(stages.stemsRestsPred, width, height, '#ffaa00') ?? '';
    }
    if (showClefsKeysPred && stages?.clefsKeysPred) {
      urls.clefsKeysPred = makeOverlayImageUrl(stages.clefsKeysPred, width, height, '#aa44ff') ?? '';
    }
    debugMapUrls = urls;
  }

  $effect(() => { updatePredictionOverlays(); });
  let suppressMarkClickId = $state<string | null>(null);
  let traceDrag = $state<null | {
    pointerId: number;
    markId: string;
    moved: boolean;
  }>(null);

  function getStaffClef(staffIndex: number): Clef {
    return clefOverrides[staffIndex] ?? debug?.staves.find(s => s.index === staffIndex)?.clef ?? 'treble';
  }

  const selectedMark = $derived(marks.find(m => m.id === selectedMarkId) ?? null);
  const debug = $derived<ImageOmrDebug | null>(app.traceDebug);
  const imageUrl = $derived(app.traceImageUrl);
  const activeStaff = $derived.by(() => {
    const sheet = app.currentSheet;
    return sheet.staves.find(staff => staff.id === app.activeStaffId) ?? sheet.staves[0] ?? null;
  });
  const activeStaffNumber = $derived.by(() => {
    const sheet = app.currentSheet;
    const index = activeStaff ? sheet.staves.findIndex(staff => staff.id === activeStaff.id) : -1;
    return index >= 0 ? index + 1 : null;
  });
  const activeStaffLabel = $derived(activeStaff && activeStaffNumber ? `Staff ${activeStaffNumber} ${activeStaff.clef}` : 'No active staff');
  const previewMeasures = $derived.by(() => {
    if (!debug) return [];
    return marksToMeasures(sourceStaffIndex, app.currentSheet.timeSignature);
  });
  const previewStaff = $derived.by(() => activeStaff ? ({
    id: 'trace-preview-staff',
    clef: activeStaff.clef,
    measures: previewMeasures.length ? previewMeasures : [{ id: 'trace-preview-empty', notes: [] }],
  }) : null);
  const previewSheet = $derived.by(() => ({
    ...app.currentSheet,
    staves: previewStaff ? [previewStaff] : [],
  }));

  $effect(() => {
    const key = imageUrl && debug ? `${imageUrl}:${debug.width}:${debug.height}:${debug.staves.length}` : '';
    if (!key || key === traceKey) return;
    traceKey = key;
    marks = [];
    selectedMarkId = null;
    lastLabel = '';
    sourceStaffIndex = debug?.staves[0]?.index ?? 0;
    zoom = 1.25;
    traceRestMode = false;
    tracePlaying = false;
  });

  $effect(() => {
    if (!debug?.staves.length) return;
    if (!debug.staves.some(staff => staff.index === sourceStaffIndex)) {
      sourceStaffIndex = debug.staves[0].index;
    }
  });

  $effect(() => {
    if (!app.traceOpen) return;
    function onKey(e: KeyboardEvent) {
      const el = e.target as HTMLElement;
      if (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA') return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        e.stopPropagation();
        undoTraceMark();
        return;
      }
      if (selectedMark) {
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          e.stopPropagation();
          if (!selectedMark.isRest) shiftPitch(selectedMark, 1);
          return;
        }
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          e.stopPropagation();
          if (!selectedMark.isRest) shiftPitch(selectedMark, -1);
          return;
        }
        if (e.key === 'Delete' || e.key === 'Backspace') {
          e.preventDefault();
          e.stopPropagation();
          marks = marks.filter(m => m.id !== selectedMarkId);
          selectedMarkId = null;
          lastLabel = 'Deleted note';
          return;
        }
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      let handled = true;
      switch (e.key) {
        case '1': updateSelectedDuration('1'); break;
        case '2': updateSelectedDuration('2'); break;
        case '3': updateSelectedDuration('4'); break;
        case '4': updateSelectedDuration('8'); break;
        case '5': updateSelectedDuration('16'); break;
        case '.': case 'd': case 'D': toggleSelectedDotted(); break;
        case 'r': case 'R': toggleSelectedRest(); break;
        case 'Escape': app.closeTraceImage(); break;
        default: handled = false;
      }
      if (handled) e.stopPropagation();
    }
    document.addEventListener('keydown', onKey, { capture: true });
    return () => document.removeEventListener('keydown', onKey, { capture: true });
  });

  function nearestStaff(x: number, y: number): ImageOmrDebugStaff | null {
    if (!debug?.staves.length) return null;
    return debug.staves.reduce((best, staff) => {
      const localX = Math.max(staff.x1, Math.min(staff.x2, x));
      const { top, bottom } = staffEnvelopeAt(staff, localX);
      const yDistance = y < top ? top - y : y > bottom ? y - bottom : 0;
      const xDistance = x < staff.x1 ? staff.x1 - x : x > staff.x2 ? x - staff.x2 : 0;
      const score = yDistance + xDistance * 0.2;
      if (!best || score < best.score) return { staff, score };
      return best;
    }, null as null | { staff: ImageOmrDebugStaff; score: number })?.staff ?? null;
  }

  function overlayPointFromEvent(event: PointerEvent | MouseEvent): { x: number; y: number } | null {
    if (!debug || !overlaySvgEl) return null;
    const rect = overlaySvgEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: (event.clientX - rect.left) * (debug.width / rect.width),
      y: (event.clientY - rect.top) * (debug.height / rect.height),
    };
  }

  function setMarkFromPosition(mark: TraceMark, x: number, y: number, play = false): void {
    const staff = nearestStaff(x, y);
    if (!staff) return;

    mark.staffIndex = staff.index;
    mark.x = Math.max(staff.x1, Math.min(staff.x2, x));
    if (mark.isRest) {
      mark.y = staffLineYAt(staff, 2, mark.x);
      mark.label = 'R';
      lastLabel = `Moved rest → Staff ${staff.index + 1}`;
      return;
    }

    const snapped = nearestStaffStepAt(staff, mark.x, y);
    const step = snapped.step;
    const pitch = staffStepToNote(step, getStaffClef(staff.index));
    mark.y = snapped.y;
    mark.name = pitch.name;
    mark.octave = pitch.octave;
    mark.label = `${pitch.name}${pitch.octave}`;
    lastLabel = `Moved note to ${pitch.name}${pitch.octave} → Staff ${staff.index + 1}`;
    if (play) void playTraceMark(mark);
  }

  function handleClick(event: MouseEvent): void {
    if (!imgEl || !debug) return;
    const point = overlayPointFromEvent(event);
    if (!point) return;
    const { x, y } = point;
    const staff = nearestStaff(x, y);
    if (!staff) return;
    if (staff.index !== sourceStaffIndex) {
      lastLabel = `Select source staff ${staff.index + 1} first`;
      return;
    }

    const snapped = nearestStaffStepAt(staff, x, y);
    const step = snapped.step;
    const pitch = staffStepToNote(step, getStaffClef(staff.index));
    const markY = traceRestMode ? staffLineYAt(staff, 2, x) : snapped.y;

    // Click-to-select check
    const tolerance = staffLocalSpacingAt(staff, x) * 0.8;
    const nearby = marks.find(m =>
      m.staffIndex === staff.index &&
      Math.abs(m.x - x) <= tolerance &&
      Math.abs(m.y - y) <= tolerance
    );
    if (nearby) {
      if (selectedMarkId === nearby.id) {
        selectedMarkId = null;
        lastLabel = 'Deselected note';
      } else {
        selectedMarkId = nearby.id;
        lastLabel = `Selected ${nearby.isRest ? 'Rest' : `${nearby.name}${nearby.octave}`} (Use ↑/↓ to shift, Delete to remove)`;
        void playTraceMark(nearby);
      }
      return;
    }

    selectedMarkId = null;

    lastLabel = `${traceRestMode ? 'Rest' : `${pitch.name}${pitch.octave}`} → ${activeStaffLabel}`;
    const mark: TraceMark = {
      id: `${Date.now()}-${Math.random()}`,
      x,
      y: markY,
      label: traceRestMode ? 'R' : `${pitch.name}${pitch.octave}`,
      staffIndex: staff.index,
      name: pitch.name,
      octave: pitch.octave,
      duration: app.selectedDuration,
      dotted: app.isDotted,
      isRest: traceRestMode,
    };

    marks = [...marks, mark];
    void playTraceMark(mark);
  }

  function updateSelectedDuration(dur: Duration): void {
    app.setSelectedDuration(dur);
    traceRestMode = false;
    if (selectedMark) {
      selectedMark.duration = dur;
      selectedMark.label = selectedMark.isRest ? 'R' : `${selectedMark.name}${selectedMark.octave}`;
      lastLabel = `Updated duration to ${dur}`;
    }
  }

  function toggleSelectedDotted(): void {
    app.toggleDotted();
    if (selectedMark) {
      selectedMark.dotted = !selectedMark.dotted;
      lastLabel = `${selectedMark.dotted ? 'Dotted' : 'Undotted'} note`;
    }
  }

  function toggleSelectedRest(): void {
    traceRestMode = !traceRestMode;
    if (selectedMark) {
      selectedMark.isRest = traceRestMode;
      selectedMark.label = traceRestMode ? 'R' : `${selectedMark.name}${selectedMark.octave}`;
      lastLabel = `Changed to ${traceRestMode ? 'Rest' : `${selectedMark.name}${selectedMark.octave}`}`;
    }
  }

  function shiftPitch(mark: TraceMark, dir: number): void {
    const staff = debug?.staves.find(s => s.index === mark.staffIndex);
    if (!staff) return;
    const currentStep = nearestStaffStepAt(staff, mark.x, mark.y).step;
    const newStep = currentStep + dir;
    mark.y = staffStepYAt(staff, newStep, mark.x);
    const pitch = staffStepToNote(newStep, getStaffClef(mark.staffIndex));
    mark.name = pitch.name;
    mark.octave = pitch.octave;
    mark.label = `${pitch.name}${pitch.octave}`;
    lastLabel = `Moved note to ${pitch.name}${pitch.octave}`;
    void playTraceMark(mark);
  }

  function autoMatch(): void {
    if (!debug) return;
    const staffNotes = debug.notes.filter(note => note.staffIndex === sourceStaffIndex);
    if (staffNotes.length === 0) {
      lastLabel = `No auto-detected notes found for Staff ${sourceStaffIndex + 1}`;
      return;
    }

    const effectiveClef = getStaffClef(sourceStaffIndex);
    const detectedClef = debug.staves.find(s => s.index === sourceStaffIndex)?.clef ?? 'treble';
    const needsRecompute = effectiveClef !== detectedClef;

    const newMarks: TraceMark[] = staffNotes.map(note => {
      let name = note.noteName;
      let octave = note.octave;
      if (needsRecompute) {
        const pitch = staffStepToNote(note.step, effectiveClef);
        name = pitch.name;
        octave = pitch.octave;
      }
      return {
        id: `${Date.now()}-${Math.random()}`,
        x: note.x,
        y: note.y,
        label: note.isRest ? 'R' : `${name}${octave}`,
        staffIndex: sourceStaffIndex,
        name,
        octave,
        duration: note.duration,
        dotted: note.dotted,
        isRest: note.isRest,
      };
    });

    marks = [...marks.filter(m => m.staffIndex !== sourceStaffIndex), ...newMarks];
    lastLabel = `Auto-matched ${newMarks.length} notes for Staff ${sourceStaffIndex + 1}`;
  }

  function clearMarks(): void {
    marks = [];
  }

  function undoTraceMark(): void {
    const removed = marks[marks.length - 1];
    if (!removed) return;
    marks = marks.slice(0, -1);
    lastLabel = `Removed ${removed.label}`;
  }

  async function playTraceMark(mark: TraceMark): Promise<void> {
    if (mark.isRest) return;
    await ensureAudioReady();
    playMidi(noteToMidiInKey(mark.name, '', mark.octave, app.currentSheet.keySignature), 0.45);
  }

  function markToNote(mark: TraceMark, chord: boolean): Note {
    return {
      id: mark.id,
      noteName: mark.name,
      accidental: '' as Accidental,
      octave: mark.octave,
      duration: mark.duration,
      dotted: mark.dotted,
      isRest: mark.isRest,
      chord: !mark.isRest && chord || undefined,
    };
  }

  function marksToMeasures(sourceStaffIndex: number, timeSignature: [number, number]): Measure[] {
    const sourceStaff = debug?.staves.find(staff => staff.index === sourceStaffIndex);
    const chordThreshold = Math.max(8, (sourceStaff?.spacing ?? 12) * 0.75);
    const capacity = getMeasureCapacity(timeSignature);
    const ordered = marks
      .filter(mark => mark.staffIndex === sourceStaffIndex)
      .sort((a, b) => a.x - b.x || a.y - b.y);

    const measures: Measure[] = [{ id: genId(), notes: [] }];
    let used = 0;
    let previous: TraceMark | null = null;

    for (const mark of ordered) {
      const chord = !!previous && !mark.isRest && !previous.isRest && Math.abs(mark.x - previous.x) <= chordThreshold;
      const beats = durationToBeats(mark.duration, mark.dotted);
      if (!chord && used > 0 && used + beats > capacity + 0.001) {
        measures.push({ id: genId(), notes: [] });
        used = 0;
      }
      measures[measures.length - 1].notes.push(markToNote(mark, chord));
      if (!chord) used += beats;
      previous = mark;
    }

    return measures.filter(measure => measure.notes.length > 0);
  }

  function saveTrace(): void {
    if (!debug || marks.length === 0) return;
    const targetStaff = activeStaff;
    if (!targetStaff) {
      lastLabel = 'Add a staff before saving';
      return;
    }

    const measures = marksToMeasures(sourceStaffIndex, app.currentSheet.timeSignature);
    if (!measures.length) {
      lastLabel = 'No marks on selected source staff';
      return;
    }

    if (app.replaceStaffMeasures(targetStaff.id, measures)) {
      marks = [];
      lastLabel = `Saved to ${activeStaffLabel}`;
      app.closeTraceImage();
    }
  }

  function zoomBy(delta: number): void {
    zoom = Math.max(0.75, Math.min(3, Math.round((zoom + delta) * 100) / 100));
  }

  function handleMarkPointerDown(event: PointerEvent, mark: TraceMark): void {
    event.stopPropagation();
    selectedMarkId = mark.id;
    lastLabel = `Selected ${mark.isRest ? 'Rest' : `${mark.name}${mark.octave}`} · drag to refine`;
    const target = event.currentTarget as SVGGElement;
    target.setPointerCapture(event.pointerId);
    traceDrag = { pointerId: event.pointerId, markId: mark.id, moved: false };
  }

  function handleMarkPointerMove(event: PointerEvent): void {
    const drag = traceDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const mark = marks.find(candidate => candidate.id === drag.markId);
    if (!mark) return;
    const point = overlayPointFromEvent(event);
    if (!point) return;
    event.preventDefault();
    setMarkFromPosition(mark, point.x, point.y, false);
    traceDrag = { ...drag, moved: true };
  }

  function finishMarkDrag(event: PointerEvent): void {
    const drag = traceDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const mark = marks.find(candidate => candidate.id === drag.markId);
    const target = event.currentTarget as SVGGElement;
    if (target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId);
    traceDrag = null;
    if (drag.moved) suppressMarkClickId = drag.markId;
    if (drag.moved && mark && !mark.isRest) void playTraceMark(mark);
  }

  function handleMarkClick(event: MouseEvent, mark: TraceMark): void {
    event.stopPropagation();
    if (suppressMarkClickId) {
      const suppress = suppressMarkClickId;
      suppressMarkClickId = null;
      if (suppress === mark.id) return;
    }
    selectMark(mark);
  }

  function selectMark(mark: TraceMark): void {
    selectedMarkId = mark.id;
    lastLabel = `Selected ${mark.isRest ? 'Rest' : `${mark.name}${mark.octave}`} · drag to refine`;
    if (!mark.isRest) void playTraceMark(mark);
  }

  async function playTracePreview(): Promise<void> {
    if (tracePlaying || previewMeasures.length === 0) return;
    tracePlaying = true;

    try {
      const secPerBeat = 60 / app.currentSheet.tempo;
      const events: Array<{ midi: number; durationSec: number; delay: number }> = [];
      let pendingDelay = 0;

      for (const measure of previewMeasures) {
        for (const note of measure.notes) {
          const beats = durationToBeats(note.duration, note.dotted);
          if (note.chord) {
            if (!note.isRest) {
              events.push({
                midi: noteToMidiInKey(note.noteName, note.accidental, note.octave, app.currentSheet.keySignature),
                durationSec: Math.max(0.08, beats * secPerBeat * 0.9),
                delay: 0,
              });
            }
            continue;
          }

          if (note.isRest) {
            pendingDelay += beats * secPerBeat;
            continue;
          }

          events.push({
            midi: noteToMidiInKey(note.noteName, note.accidental, note.octave, app.currentSheet.keySignature),
            durationSec: Math.max(0.08, beats * secPerBeat * 0.9),
            delay: pendingDelay,
          });
          pendingDelay = beats * secPerBeat;
        }
      }

      if (events.length) await playSequence(events);
    } finally {
      tracePlaying = false;
    }
  }
</script>

{#snippet noteIcon(d: Duration)}
  <svg width="16" height="18" viewBox="0 0 24 30" style="display:block" aria-hidden="true">
    {#if d === '1'}
      <ellipse cx="12" cy="15" rx="10" ry="4.7" transform="rotate(-20 12 15)" fill="none" stroke="currentColor" stroke-width="2"/>
    {:else if d === '2'}
      <ellipse cx="7" cy="24" rx="6.8" ry="3.7" transform="rotate(-20 7 24)" fill="none" stroke="currentColor" stroke-width="2"/>
      <line x1="13.1" y1="24" x2="13.1" y2="4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
    {:else if d === '4'}
      <ellipse cx="7" cy="24" rx="6.8" ry="3.7" transform="rotate(-20 7 24)" fill="currentColor"/>
      <line x1="13.1" y1="24" x2="13.1" y2="4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
    {:else if d === '8'}
      <ellipse cx="7" cy="24" rx="6.8" ry="3.7" transform="rotate(-20 7 24)" fill="currentColor"/>
      <line x1="13.1" y1="24" x2="13.1" y2="4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
      <path d="M13.1 4 C17 7 21 12 17 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    {:else}
      <ellipse cx="7" cy="24" rx="6.8" ry="3.7" transform="rotate(-20 7 24)" fill="currentColor"/>
      <line x1="13.1" y1="24" x2="13.1" y2="4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
      <path d="M13.1 4 C17 7 21 11 17 15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M13.1 10 C17 13 21 17 17 21" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    {/if}
  </svg>
{/snippet}

{#if app.traceOpen && imageUrl && debug}
  <div class="trace-backdrop">
    <div class="trace-panel">
      <div class="trace-toolbar">
        <!-- Row 1: Duration, source/target, debug toggles, zoom -->
        <div class="tbar-row">
          <!-- Duration buttons -->
          {#each DURATIONS as duration, i}
            <button
              class="tbar-btn"
              class:active={app.selectedDuration === duration.value && !traceRestMode}
              onclick={() => updateSelectedDuration(duration.value)}
              title="{duration.label} ({i + 1})"
              aria-label={duration.label}
              aria-pressed={app.selectedDuration === duration.value && !traceRestMode}
            >
              {@render noteIcon(duration.value)}
            </button>
          {/each}

          <!-- Dot -->
          <button
            class="tbar-btn"
            class:active={app.isDotted}
            onclick={() => toggleSelectedDotted()}
            title="Dotted (D)"
            aria-label="Toggle dotted"
            aria-pressed={app.isDotted}
          >
            <svg width="16" height="18" viewBox="0 0 24 30" aria-hidden="true" style="display:block">
              <circle cx="12" cy="15" r="3.5" fill="currentColor"/>
            </svg>
          </button>

          <!-- Rest mode -->
          <button
            class="tbar-btn tbar-btn--wide"
            class:active={traceRestMode}
            onclick={() => toggleSelectedRest()}
            title="Rest mode (R)"
            aria-label="Toggle rest mode"
            aria-pressed={traceRestMode}
          >
            <svg width="10" height="16" viewBox="0 0 14 22" fill="none" aria-hidden="true" style="display:block">
              <path d="M3 3 L8 9 L4 12 L9 18 L5 21" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            <span>Rest</span>
          </button>

          <div class="tbar-divider"></div>

          <!-- Source staff -->
          <select class="tbar-select" bind:value={sourceStaffIndex} aria-label="Trace source staff">
            {#each debug.staves as staff}
              <option value={staff.index}>Image {staff.index + 1} ({staff.clef})</option>
            {/each}
          </select>

          <!-- Clef override for source staff -->
          <select
            class="tbar-select"
            value={getStaffClef(sourceStaffIndex)}
            onchange={(e) => { clefOverrides[sourceStaffIndex] = e.currentTarget.value as Clef; }}
            aria-label="Clef override"
            title="Override detected clef for this staff"
          >
            <option value="treble">Treble</option>
            <option value="bass">Bass</option>
          </select>

          <button
            class="tbar-btn tbar-btn--wide"
            onclick={autoMatch}
            title="Auto-detect notes for this staff"
            aria-label="Auto detect notes"
          >
            Auto Match
          </button>

          <label class="tbar-checkbox-label" title="Inspect OMR: teal dot=template-matched notehead, cyan crosshair=final note">
            <input type="checkbox" bind:checked={showDebugDetails} />
            <span>Inspect OMR</span>
          </label>

          <!-- Zoom -->
          <button class="tbar-btn" onclick={() => zoomBy(-0.25)} aria-label="Zoom out" title="Zoom out"><ZoomOut size={14} /></button>
          <span class="tbar-zoom">{Math.round(zoom * 100)}%</span>
          <button class="tbar-btn" onclick={() => zoomBy(0.25)} aria-label="Zoom in" title="Zoom in"><ZoomIn size={14} /></button>

          <div class="tbar-spacer"></div>

          <!-- Actions -->
          {#if selectedMark}
            <button
              class="tbar-btn tbar-btn--wide"
              style="color: #ef4444; border-color: #fca5a5; background: #fee2e2"
              onclick={() => {
                marks = marks.filter(m => m.id !== selectedMarkId);
                selectedMarkId = null;
                lastLabel = 'Deleted note';
              }}
              title="Delete selected note"
              aria-label="Delete selected note"
            >
              Delete Note
            </button>
          {/if}
          <button class="tbar-btn" onclick={undoTraceMark} disabled={marks.length === 0} aria-label="Undo last mark" title="Undo (Ctrl+Z)"><Undo2 size={14} /></button>
          <button class="tbar-btn" onclick={playTracePreview} disabled={previewMeasures.length === 0 || tracePlaying} aria-label="Play traced notes" title="Play"><Play size={14} /></button>
          <button class="tbar-btn tbar-btn--wide" onclick={clearMarks} disabled={marks.length === 0} aria-label="Clear marks">Clear</button>
          <button class="tbar-btn tbar-btn--wide tbar-btn--primary" onclick={saveTrace} aria-label="Save to active staff">Save</button>
        </div>

        <!-- Row 2: Debug overlays + counts + status -->
        <div class="tbar-row tbar-row--debug">
          {#if showDebugDetails && debug.omrCounts}
            <span class="tbar-counts" title="Detection stages: raw NCC candidates → after 2D non-max suppression → final notes (after chord cap)">
              raw {debug.omrCounts.raw} → nms {debug.omrCounts.afterNms} → final {debug.omrCounts.final} · maxNCC {debug.omrCounts.maxNcc.toFixed(2)} · shapeRej {debug.omrCounts.shapeRej}
            </span>
          {/if}

          {#if debug.omrStages}
            <label class="tbar-checkbox-label" title="Staff prediction overlay (red)">
              <input type="checkbox" bind:checked={showStaffPred} />
              <span style="color:#ff4444">Staff</span>
            </label>
            <label class="tbar-checkbox-label" title="Symbol prediction overlay (blue)">
              <input type="checkbox" bind:checked={showSymbolPred} disabled={!debug.omrStages?.symbolPred} />
              <span style="color:#4444ff" class:opacity-40={!debug.omrStages?.symbolPred}>Sym</span>
            </label>
            <label class="tbar-checkbox-label" title="Notehead prediction overlay (green)">
              <input type="checkbox" bind:checked={showNoteheadPred} disabled={!debug.omrStages?.noteheadPred} />
              <span style="color:#44ff44" class:opacity-40={!debug.omrStages?.noteheadPred}>Note</span>
            </label>
            <label class="tbar-checkbox-label" title="Stems/rests prediction overlay (orange)">
              <input type="checkbox" bind:checked={showStemsRestsPred} disabled={!debug.omrStages?.stemsRestsPred} />
              <span style="color:#ffaa00" class:opacity-40={!debug.omrStages?.stemsRestsPred}>Stem/Rest</span>
            </label>
            <label class="tbar-checkbox-label" title="Clefs/keys prediction overlay (purple)">
              <input type="checkbox" bind:checked={showClefsKeysPred} disabled={!debug.omrStages?.clefsKeysPred} />
              <span style="color:#aa44ff" class:opacity-40={!debug.omrStages?.clefsKeysPred}>Clef/Key</span>
            </label>
            <label class="tbar-checkbox-label" title="Raw connected components">
              <input type="checkbox" bind:checked={showRawComponents} disabled={!debug.omrStages?.rawComponents} />
              <span class:opacity-40={!debug.omrStages?.rawComponents}>Components</span>
            </label>
          {/if}

          <div class="tbar-spacer"></div>
          <span class="tbar-status">{lastLabel || `→ ${activeStaffLabel}`}</span>
          {#if selectedMark}
            <span class="tbar-counts">
              {selectedMark.isRest ? 'Rest' : `${selectedMark.label}${selectedMark.dotted ? '.' : ''}`} · drag to move
            </span>
          {/if}
        </div>

        <button class="tbar-btn tbar-btn--close" onclick={() => app.closeTraceImage()} aria-label="Close trace image" title="Close"><X size={16} /></button>
      </div>

      {#if previewStaff}
        <div class="trace-preview" aria-label="Traced staff preview">
          <div class="trace-preview-meta">
            <span>{activeStaffLabel}</span>
            <span>{app.currentSheet.timeSignature[0]}/{app.currentSheet.timeSignature[1]}</span>
            <span>{previewMeasures.length} {previewMeasures.length === 1 ? 'segment' : 'segments'}</span>
          </div>
          <div class="trace-preview-scroll">
            <OsmdStaffRenderer
              staff={previewStaff}
              sheet={previewSheet}
            />
          </div>
        </div>
      {/if}

      <div
        class="trace-canvas"
        onclick={handleClick}
        ondragstart={(event) => event.preventDefault()}
        onkeydown={(event) => { if (event.key === 'Escape') app.closeTraceImage(); }}
        role="button"
        tabindex="0"
      >
        <div class="trace-stage" style={`width: ${zoom * 100}%`}>
          <img bind:this={imgEl} src={imageUrl} alt="Trace source sheet" draggable="false" />

          {#if selectedMark}
            <div
              class="note-popup"
              style="left: {(selectedMark.x / debug.width * 100).toFixed(3)}%; top: {(selectedMark.y / debug.height * 100).toFixed(3)}%"
              role="toolbar"
              tabindex="-1"
              aria-label="Note options"
              onclick={(e) => e.stopPropagation()}
              onkeydown={(e) => e.stopPropagation()}
            >
              {#each DURATIONS as dur}
                <button
                  class="popup-dur-btn"
                  class:active={selectedMark.duration === dur.value}
                  onclick={(e) => { e.stopPropagation(); updateSelectedDuration(dur.value); }}
                  title={dur.label}
                  aria-label={dur.label}
                >
                  {@render noteIcon(dur.value)}
                </button>
              {/each}
              <div class="popup-sep"></div>
              <button
                class="popup-del-btn"
                onclick={(e) => { e.stopPropagation(); marks = marks.filter(m => m.id !== selectedMarkId); selectedMarkId = null; lastLabel = 'Deleted note'; }}
                title="Delete note"
                aria-label="Delete note"
              >
                <X size={12} />
              </button>
            </div>
          {/if}

          <svg bind:this={overlaySvgEl} viewBox={`0 0 ${debug.width} ${debug.height}`} preserveAspectRatio="xMidYMin meet">
            <!-- Prediction map overlays -->
            {#each Object.entries(debugMapUrls) as [key, url]}
              {#if url}
                <image href={url} width={debug.width} height={debug.height} style="opacity:0.5"/>
              {/if}
            {/each}

            {#each debug.staves as staff}
              <!-- Extra dashed reference line above -->
              <polyline
                points={staffStepPathPoints(staff, 10)}
                class="staff-extra"
                class:staff-active={staff.index === sourceStaffIndex}
              />
              {#each staff.lines as _, lineIndex}
                <polyline
                  points={staffStepPathPoints(staff, 8 - lineIndex * 2)}
                  class:staff-bass={staff.clef === 'bass'}
                  class:staff-active={staff.index === sourceStaffIndex}
                />
              {/each}
              <!-- Extra dashed reference line below -->
              <polyline
                points={staffStepPathPoints(staff, -2)}
                class="staff-extra"
                class:staff-active={staff.index === sourceStaffIndex}
              />
            {/each}
            {#each marks as mark}
              <g
                class="trace-mark"
                role="button"
                tabindex="0"
                onclick={(event) => handleMarkClick(event, mark)}
                onkeydown={(event) => {
                  if (event.key !== 'Enter' && event.key !== ' ') return;
                  event.preventDefault();
                  event.stopPropagation();
                  selectMark(mark);
                }}
                onpointerdown={(event) => handleMarkPointerDown(event, mark)}
                onpointermove={handleMarkPointerMove}
                onpointerup={finishMarkDrag}
                onpointercancel={finishMarkDrag}
              >
                {#if mark.isRest}
                  <rect x={mark.x - 7} y={mark.y - 6} width="14" height="12" class="trace-rest" class:selected={mark.id === selectedMarkId} />
                {:else}
                  <ellipse cx={mark.x} cy={mark.y} rx="8" ry="5" class="trace-note" class:selected={mark.id === selectedMarkId} />
                  <line x1={mark.x + 7} x2={mark.x + 7} y1={mark.y} y2={mark.y - 34} class="trace-stem" class:selected={mark.id === selectedMarkId} />
                {/if}
                <text x={mark.x + 11} y={mark.y - 8}>{mark.label}{mark.dotted ? '.' : ''}</text>
              </g>
            {/each}

            {#if showRawComponents && debug.omrStages?.rawComponents}
              {#each debug.omrStages.rawComponents as comp}
                {#if comp.staffIndex === sourceStaffIndex}
                  <rect
                    x={comp.x}
                    y={comp.y}
                    width={comp.w}
                    height={comp.h}
                    fill="none"
                    stroke={comp.hasStem ? '#f59e0b' : '#8b5cf6'}
                    stroke-width="1"
                    stroke-dasharray="3 2"
                    opacity="0.8"
                  >
                    <title>Component ({comp.w}x{comp.h})</title>
                  </rect>
                {/if}
              {/each}
            {/if}

            {#if showDebugDetails && debug.components}
              {#each debug.components as comp}
                {#if comp.staffIndex === sourceStaffIndex}
                  <rect
                    x={comp.x}
                    y={comp.y}
                    width={comp.w}
                    height={comp.h}
                    fill="none"
                    stroke={comp.hasStem ? '#eab308' : '#3b82f6'}
                    stroke-width="1.2"
                    stroke-dasharray="2 2"
                    opacity="0.85"
                  >
                    <title>{comp.hasStem ? 'Stem-bearing component' : 'Standalone notehead'}</title>
                  </rect>
                {/if}
              {/each}
            {/if}

            {#if showDebugDetails && debug.candidates}
              {#each debug.candidates as cand}
                {#if cand.staffIndex === sourceStaffIndex && cand.status !== 'rejected_nms'}
                  <circle
                    cx={cand.x}
                    cy={cand.y}
                    r="3.5"
                    fill={cand.status === 'accepted' ? '#22c55e' :
                          cand.status === 'accepted_direct' ? '#14b8a6' : '#ef4444'}
                    stroke="#ffffff"
                    stroke-width="0.6"
                    opacity="0.9"
                    style="pointer-events: auto; cursor: help;"
                  >
                    <title>Score: {Math.round(cand.score)} ({cand.status})</title>
                  </circle>
                {/if}
              {/each}
            {/if}

            {#if showDebugDetails && debug.notes}
              {#each debug.notes as note}
                {#if note.staffIndex === sourceStaffIndex}
                  <g style="pointer-events: auto; cursor: help;">
                    <line x1={note.x - 7} y1={note.y} x2={note.x + 7} y2={note.y} stroke="#06b6d4" stroke-width="1.8" opacity="0.95" />
                    <line x1={note.x} y1={note.y - 7} x2={note.x} y2={note.y + 7} stroke="#06b6d4" stroke-width="1.8" opacity="0.95" />
                    <title>{note.label} step={note.step} score={Math.round(note.score)}</title>
                  </g>
                {/if}
              {/each}
            {/if}
          </svg>
        </div>
      </div>
    </div>
  </div>
{/if}

<style>
  .trace-backdrop {
    position: fixed;
    inset: 0;
    z-index: 80;
    background: rgb(0 0 0 / 0.5);
    display: grid;
    place-items: center;
    padding: 18px;
  }

  .trace-panel {
    position: relative;
    width: min(98vw, 1800px);
    height: min(98vh, 1600px);
    overflow: hidden;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    box-shadow: 0 24px 70px rgb(0 0 0 / 0.28);
    display: grid;
    grid-template-rows: auto auto 1fr;
  }

  /* ── Toolbar ── */
  .trace-toolbar {
    border-bottom: 1px solid var(--line);
    flex-shrink: 0;
    position: relative;
  }

  .tbar-row {
    display: flex;
    align-items: center;
    gap: 4px;
    min-height: 38px;
    padding: 4px 10px;
    flex-wrap: wrap;
  }

  .tbar-row:first-child {
    padding-right: 46px;
  }

  .tbar-row--debug {
    border-top: 1px solid color-mix(in oklch, var(--line) 50%, transparent);
    min-height: 32px;
    padding: 2px 10px;
    background: color-mix(in oklch, var(--surface-2) 30%, var(--surface));
  }

  .tbar-spacer {
    flex: 1;
    min-width: 8px;
  }

  .tbar-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    min-width: 30px;
    min-height: 30px;
    padding: 3px 5px;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 7px;
    color: var(--ink-2);
    cursor: pointer;
    flex-shrink: 0;
    transition: background 120ms, border-color 120ms, color 120ms, transform 80ms, box-shadow 100ms;
  }

  .tbar-btn:hover:not(:disabled) {
    background: color-mix(in oklch, var(--surface-2) 54%, white);
    border-color: color-mix(in oklch, var(--muted) 55%, var(--line));
    transform: translateY(-1px);
    box-shadow: 0 2px 8px rgb(18 24 29 / 0.08);
  }

  .tbar-btn:active:not(:disabled) {
    transform: translateY(0);
    box-shadow: none;
  }

  .tbar-btn.active {
    background: var(--accent);
    border-color: color-mix(in oklch, var(--accent) 76%, black);
    color: var(--key-white);
    box-shadow: 0 3px 12px color-mix(in oklch, var(--accent) 30%, transparent);
  }

  .tbar-btn.active:hover:not(:disabled) {
    background: color-mix(in oklch, var(--accent) 88%, black);
    border-color: color-mix(in oklch, var(--accent) 70%, black);
    transform: translateY(-1px);
  }

  .tbar-btn:disabled {
    opacity: 0.38;
    cursor: not-allowed;
  }

  .tbar-btn:focus-visible {
    outline: 2px solid color-mix(in oklch, var(--accent) 60%, transparent);
    outline-offset: 2px;
  }

  .tbar-btn--wide {
    gap: 5px;
    padding: 3px 10px;
    font: 600 12px Inter, ui-sans-serif, system-ui, sans-serif;
  }

  .tbar-btn--primary {
    background: var(--accent);
    border-color: color-mix(in oklch, var(--accent) 76%, black);
    color: var(--key-white);
  }

  .tbar-btn--primary:hover:not(:disabled) {
    background: color-mix(in oklch, var(--accent) 88%, black);
    border-color: color-mix(in oklch, var(--accent) 70%, black);
    transform: translateY(-1px);
  }

  .tbar-divider {
    width: 1px;
    height: 26px;
    background: var(--line);
    flex-shrink: 0;
    margin: 0 3px;
  }

  .tbar-select {
    height: 30px;
    padding: 0 8px;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 7px;
    color: var(--ink-2);
    font: 600 11px Inter, ui-sans-serif, system-ui, sans-serif;
    cursor: pointer;
    flex-shrink: 0;
    outline: none;
    transition: border-color 120ms;
  }

  .tbar-select:focus {
    border-color: color-mix(in oklch, var(--accent) 70%, var(--line));
    box-shadow: 0 0 0 2px color-mix(in oklch, var(--accent) 16%, transparent);
  }

  .tbar-zoom {
    min-width: 38px;
    text-align: center;
    color: var(--ink-3);
    font: 11px ui-monospace, SFMono-Regular, Menlo, monospace;
    flex-shrink: 0;
  }

  .tbar-status {
    flex: 1;
    min-width: 60px;
    color: var(--ink-3);
    font: 11px Inter, ui-sans-serif, system-ui, sans-serif;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .tbar-checkbox-label {
    display: flex;
    align-items: center;
    gap: 6px;
    font: 600 12px Inter, ui-sans-serif, system-ui, sans-serif;
    color: var(--ink-2);
    cursor: pointer;
    user-select: none;
    padding: 0 6px;
  }
  .tbar-checkbox-label input {
    width: 14px;
    height: 14px;
    accent-color: var(--accent);
    cursor: pointer;
  }
  .tbar-counts {
    font: 600 11px ui-monospace, SFMono-Regular, Menlo, monospace;
    color: var(--ink-2);
    padding: 2px 7px;
    border-radius: 5px;
    background: color-mix(in oklch, var(--surface-2) 60%, var(--surface));
    white-space: nowrap;
  }

  /* ── Preview ── */
  .trace-preview {
    border-bottom: 1px solid var(--line);
    background: color-mix(in oklch, var(--surface-2) 52%, var(--surface));
    padding: 7px 10px 8px;
  }

  .trace-preview-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 10px;
    margin-bottom: 5px;
    color: var(--ink-3);
    font: 11px Inter, ui-sans-serif, system-ui, sans-serif;
  }

  .trace-preview-scroll {
    max-width: 100%;
    overflow-x: auto;
  }

  .trace-preview-scroll :global(svg) {
    pointer-events: none;
  }

  /* ── Canvas ── */
  .trace-canvas {
    position: relative;
    overflow: auto;
    cursor: crosshair;
  }

  .tbar-btn--close {
    position: absolute;
    top: 6px;
    right: 8px;
    z-index: 5;
    border: none;
    background: transparent;
    color: var(--ink-3);
    min-width: 28px;
    min-height: 28px;
  }
  .tbar-btn--close:hover {
    background: color-mix(in oklch, var(--ink-3) 12%, transparent);
    color: var(--ink-1);
  }

  .trace-stage {
    position: relative;
    min-width: 100%;
    user-select: none;
    -webkit-user-select: none;
  }

  .trace-stage img,
  .trace-stage svg {
    display: block;
    width: 100%;
    height: auto;
    -webkit-user-drag: none;
  }

  .trace-stage svg {
    position: absolute;
    inset: 0;
    pointer-events: auto;
  }

  .trace-stage svg,
  .trace-stage svg *,
  .note-popup,
  .note-popup * {
    user-select: none;
    -webkit-user-select: none;
    -webkit-user-drag: none;
  }

  /* Staff lines — scoped to trace-stage to avoid bleeding into note icons */
  .trace-stage polyline {
    fill: none;
    stroke: rgb(245 65 65 / 0.28);
    stroke-width: 1.4;
    vector-effect: non-scaling-stroke;
    transition: stroke 0.15s;
  }

  .trace-stage .staff-bass {
    stroke: rgb(150 80 255 / 0.28);
  }

  .trace-stage .staff-active {
    stroke: rgb(245 65 65 / 0.9);
  }

  .trace-stage .staff-bass.staff-active {
    stroke: rgb(150 80 255 / 0.9);
  }

  .trace-stage .staff-extra {
    stroke: rgb(245 65 65 / 0.12);
    stroke-dasharray: 4 4;
    stroke-width: 1.4;
    vector-effect: non-scaling-stroke;
  }

  .trace-stage .staff-extra.staff-active {
    stroke: rgb(245 65 65 / 0.45);
  }

  .trace-stage .trace-mark {
    cursor: grab;
    touch-action: none;
  }

  .trace-stage .trace-mark:active {
    cursor: grabbing;
  }

  .trace-stage .trace-note {
    fill: rgb(0 185 90 / 0.38);
    stroke: rgb(0 135 65);
    stroke-width: 2;
    vector-effect: non-scaling-stroke;
  }

  .trace-stage .trace-note.selected {
    fill: rgb(255 180 0 / 0.6);
    stroke: rgb(240 140 0);
    stroke-width: 3.5;
  }

  .trace-stage .trace-rest {
    fill: rgb(0 185 90 / 0.25);
    stroke: rgb(0 135 65);
    stroke-width: 2;
    vector-effect: non-scaling-stroke;
  }

  .trace-stage .trace-rest.selected {
    fill: rgb(255 180 0 / 0.45);
    stroke: rgb(240 140 0);
    stroke-width: 3.5;
  }

  .trace-stage .trace-stem {
    stroke: rgb(0 135 65);
    stroke-width: 2;
    vector-effect: non-scaling-stroke;
  }

  .trace-stage .trace-stem.selected {
    stroke: rgb(240 140 0);
    stroke-width: 3.5;
  }

  .trace-stage text {
    fill: rgb(0 105 50);
    font: 13px ui-monospace, SFMono-Regular, Menlo, monospace;
    paint-order: stroke;
    stroke: white;
    stroke-width: 3px;
  }

  /* ── Note popup ── */
  .note-popup {
    position: absolute;
    transform: translate(-50%, calc(-100% - 10px));
    display: flex;
    align-items: center;
    gap: 3px;
    padding: 5px 7px;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 8px;
    box-shadow: 0 4px 18px rgb(0 0 0 / 0.22);
    z-index: 20;
    pointer-events: auto;
  }

  .note-popup::after {
    content: '';
    position: absolute;
    top: 100%;
    left: 50%;
    transform: translateX(-50%);
    border: 5px solid transparent;
    border-top-color: var(--line);
  }

  .popup-dur-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 5px;
    color: var(--ink-2);
    cursor: pointer;
    transition: background 100ms, border-color 100ms;
    flex-shrink: 0;
  }

  .popup-dur-btn:hover {
    background: var(--surface-2);
    border-color: var(--muted);
  }

  .popup-dur-btn.active {
    background: var(--accent);
    border-color: color-mix(in oklch, var(--accent) 76%, black);
    color: var(--key-white);
  }

  .popup-sep {
    width: 1px;
    height: 20px;
    background: var(--line);
    margin: 0 2px;
    flex-shrink: 0;
  }

  .popup-del-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    background: #fee2e2;
    border: 1px solid #fca5a5;
    border-radius: 5px;
    color: #ef4444;
    cursor: pointer;
    transition: background 100ms;
    flex-shrink: 0;
  }

  .popup-del-btn:hover {
    background: #fecaca;
  }
</style>
