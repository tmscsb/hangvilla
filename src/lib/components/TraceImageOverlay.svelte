<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { durationToBeats, genId, getMeasureCapacity, noteToMidiInKey, type Accidental, type Clef, type Duration, type Measure, type Note, type NoteName } from '$lib/music';
  import { ensureAudioReady, playMidi, playSequence } from '$lib/audio';
  import StaffRenderer from '$lib/components/StaffRenderer.svelte';
  import type { ImageOmrDebug, ImageOmrDebugStaff } from '$lib/image-omr';
  import Play from '@lucide/svelte/icons/play';
  import Undo2 from '@lucide/svelte/icons/undo-2';
  import ZoomIn from '@lucide/svelte/icons/zoom-in';
  import ZoomOut from '@lucide/svelte/icons/zoom-out';
  import X from '@lucide/svelte/icons/x';

  const NOTE_ORDER: NoteName[] = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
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
  let lastLabel = $state('');
  let marks = $state<TraceMark[]>([]);
  let sourceStaffIndex = $state(0);
  let traceKey = $state('');
  let traceRestMode = $state(false);
  let zoom = $state(1.25);
  let tracePlaying = $state(false);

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
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      let handled = true;
      switch (e.key) {
        case '1': app.setSelectedDuration('1'); traceRestMode = false; break;
        case '2': app.setSelectedDuration('2'); traceRestMode = false; break;
        case '3': app.setSelectedDuration('4'); traceRestMode = false; break;
        case '4': app.setSelectedDuration('8'); traceRestMode = false; break;
        case '5': app.setSelectedDuration('16'); traceRestMode = false; break;
        case '.': case 'd': case 'D': app.toggleDotted(); break;
        case 'r': case 'R': traceRestMode = !traceRestMode; break;
        case 'Escape': app.closeTraceImage(); break;
        default: handled = false;
      }
      if (handled) e.stopPropagation();
    }
    document.addEventListener('keydown', onKey, { capture: true });
    return () => document.removeEventListener('keydown', onKey, { capture: true });
  });

  function staffBottom(staff: ImageOmrDebugStaff): number {
    return staff.lines[4];
  }

  function stepToNote(step: number, clef: Clef): { name: NoteName; octave: number } {
    const diatonic = (clef === 'bass' ? 18 : 30) + step;
    const name = NOTE_ORDER[((diatonic % 7) + 7) % 7];
    const octave = Math.floor(diatonic / 7);
    return { name, octave };
  }

  function nearestStaff(x: number, y: number): ImageOmrDebugStaff | null {
    if (!debug?.staves.length) return null;
    return debug.staves.reduce((best, staff) => {
      const top = staff.lines[0];
      const bottom = staff.lines[4];
      const yDistance = y < top ? top - y : y > bottom ? y - bottom : 0;
      const xDistance = x < staff.x1 ? staff.x1 - x : x > staff.x2 ? x - staff.x2 : 0;
      const score = yDistance + xDistance * 0.2;
      if (!best || score < best.score) return { staff, score };
      return best;
    }, null as null | { staff: ImageOmrDebugStaff; score: number })?.staff ?? null;
  }

  function handleClick(event: MouseEvent): void {
    if (!imgEl || !debug) return;
    const rect = imgEl.getBoundingClientRect();
    const x = (event.clientX - rect.left) * (debug.width / rect.width);
    const y = (event.clientY - rect.top) * (debug.height / rect.height);
    const staff = nearestStaff(x, y);
    if (!staff) return;
    if (staff.index !== sourceStaffIndex) {
      lastLabel = `Select source staff ${staff.index + 1} first`;
      return;
    }

    const step = Math.round((staffBottom(staff) - y) / (staff.spacing / 2));
    const pitch = stepToNote(step, staff.clef);
    const markY = traceRestMode ? staff.lines[2] : y;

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
        <!-- Duration buttons -->
        {#each DURATIONS as duration, i}
          <button
            class="tbar-btn"
            class:active={app.selectedDuration === duration.value && !traceRestMode}
            onclick={() => { app.setSelectedDuration(duration.value); traceRestMode = false; }}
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
          onclick={() => app.toggleDotted()}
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
          onclick={() => { traceRestMode = !traceRestMode; }}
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

        <!-- Zoom -->
        <button class="tbar-btn" onclick={() => zoomBy(-0.25)} aria-label="Zoom out" title="Zoom out"><ZoomOut size={14} /></button>
        <span class="tbar-zoom">{Math.round(zoom * 100)}%</span>
        <button class="tbar-btn" onclick={() => zoomBy(0.25)} aria-label="Zoom in" title="Zoom in"><ZoomIn size={14} /></button>

        <!-- Status -->
        <span class="tbar-status">{lastLabel || `→ ${activeStaffLabel}`}</span>

        <div class="tbar-divider"></div>

        <!-- Actions -->
        <button class="tbar-btn" onclick={undoTraceMark} disabled={marks.length === 0} aria-label="Undo last mark" title="Undo (Ctrl+Z)"><Undo2 size={14} /></button>
        <button class="tbar-btn" onclick={playTracePreview} disabled={previewMeasures.length === 0 || tracePlaying} aria-label="Play traced notes" title="Play"><Play size={14} /></button>
        <button class="tbar-btn tbar-btn--wide" onclick={clearMarks} disabled={marks.length === 0} aria-label="Clear marks">Clear</button>
        <button class="tbar-btn tbar-btn--wide tbar-btn--primary" onclick={saveTrace} aria-label="Save to active staff">Save</button>
        <button class="tbar-btn" onclick={() => app.closeTraceImage()} aria-label="Close trace image" title="Close"><X size={14} /></button>
      </div>

      {#if previewStaff}
        <div class="trace-preview" aria-label="Traced staff preview">
          <div class="trace-preview-meta">
            <span>{activeStaffLabel}</span>
            <span>{app.currentSheet.timeSignature[0]}/{app.currentSheet.timeSignature[1]}</span>
            <span>{previewMeasures.length} {previewMeasures.length === 1 ? 'segment' : 'segments'}</span>
          </div>
          <div class="trace-preview-scroll">
            <StaffRenderer
              staff={previewStaff}
              sheet={previewSheet}
              isFirst={true}
              compact={true}
              screenSize="desktop"
            />
          </div>
        </div>
      {/if}

      <div
        class="trace-canvas"
        onclick={handleClick}
        onkeydown={(event) => { if (event.key === 'Escape') app.closeTraceImage(); }}
        role="button"
        tabindex="0"
      >
        <div class="trace-stage" style={`width: ${zoom * 100}%`}>
          <img bind:this={imgEl} src={imageUrl} alt="Trace source sheet" draggable="false" />
          <svg viewBox={`0 0 ${debug.width} ${debug.height}`} preserveAspectRatio="xMidYMin meet">
            {#each debug.staves as staff}
              {#each staff.lines as y}
                <line
                  x1={staff.x1} x2={staff.x2} y1={y} y2={y}
                  class:staff-bass={staff.clef === 'bass'}
                  class:staff-active={staff.index === sourceStaffIndex}
                />
              {/each}
            {/each}
            {#each marks as mark}
              <g>
                {#if mark.isRest}
                  <rect x={mark.x - 7} y={mark.y - 6} width="14" height="12" class="trace-rest" />
                {:else}
                  <ellipse cx={mark.x} cy={mark.y} rx="8" ry="5" class="trace-note" />
                  <line x1={mark.x + 7} x2={mark.x + 7} y1={mark.y} y2={mark.y - 34} class="trace-stem" />
                {/if}
                <text x={mark.x + 11} y={mark.y - 8}>{mark.label}{mark.dotted ? '.' : ''}</text>
              </g>
            {/each}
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
    width: min(96vw, 980px);
    max-height: 94vh;
    overflow: hidden;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    box-shadow: 0 24px 70px rgb(0 0 0 / 0.28);
  }

  /* ── Toolbar ── */
  .trace-toolbar {
    display: flex;
    align-items: center;
    gap: 4px;
    min-height: 46px;
    padding: 6px 10px;
    border-bottom: 1px solid var(--line);
    flex-shrink: 0;
    overflow-x: auto;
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
    max-height: calc(94vh - 142px);
    overflow: auto;
    cursor: crosshair;
  }

  .trace-stage {
    position: relative;
    min-width: 100%;
  }

  .trace-stage img,
  .trace-stage svg {
    display: block;
    width: 100%;
    height: auto;
  }

  .trace-stage svg {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }

  /* Staff lines — scoped to trace-stage to avoid bleeding into note icons */
  .trace-stage line {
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

  .trace-stage .trace-note {
    fill: rgb(0 185 90 / 0.38);
    stroke: rgb(0 135 65);
    stroke-width: 2;
    vector-effect: non-scaling-stroke;
  }

  .trace-stage .trace-rest {
    fill: rgb(0 185 90 / 0.25);
    stroke: rgb(0 135 65);
    stroke-width: 2;
    vector-effect: non-scaling-stroke;
  }

  .trace-stage .trace-stem {
    stroke: rgb(0 135 65);
    stroke-width: 2;
    vector-effect: non-scaling-stroke;
  }

  .trace-stage text {
    fill: rgb(0 105 50);
    font: 13px ui-monospace, SFMono-Regular, Menlo, monospace;
    paint-order: stroke;
    stroke: white;
    stroke-width: 3px;
  }
</style>
