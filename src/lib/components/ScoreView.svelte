<script lang="ts">
  import { onMount } from 'svelte';
  import { SCORE_ZOOM_MAX, SCORE_ZOOM_MIN, app } from '$lib/state.svelte';
  import { locateNote, midiOf } from '$lib/editor';
  import { staffHasVoice2 } from '$lib/parts';
  import {
    EMPTY_LAYOUT,
    SupersededDraw,
    buildLayout,
    caretFor,
    createScoreDisplay,
    ledgerYs,
    measureAt,
    measureGeo,
    noteAt,
    notesById,
    pitchAt,
    pitchAtStep,
    readDrawnMeasures,
    stepAt,
    yForStep,
    type NoteGeo,
    type ScoreDisplay,
    type ScoreLayout,
  } from '$lib/engraving';

  let wrapperEl = $state<HTMLDivElement | null>(null);
  let hostEl = $state<HTMLDivElement | null>(null);
  let overlayEl = $state<HTMLDivElement | null>(null);
  let width = $state(0);
  let loading = $state(true);
  let renderError = $state<string | null>(null);
  let layout = $state.raw<ScoreLayout>(EMPTY_LAYOUT);
  let ghost = $state<{ x: number; y: number; label: string; ledger: number[] } | null>(null);
  let coarse = $state(false);

  let display: ScoreDisplay | null = null;
  let pending: number | null = null;

  const sheet = $derived(app.currentSheet);
  /** What is on the page: while reading, the score without the parts hidden for now. */
  const drawn = $derived(app.drawnSheet);
  const isNarrow = $derived(width > 0 && width < 640);
  const zoom = $derived(app.scoreZoom * (isNarrow ? 0.6 : 0.95));
  const musicSignature = $derived(JSON.stringify({
    k: sheet.keySignature,
    t: sheet.timeSignature,
    s: drawn.staves,
  }));

  $effect(() => {
    musicSignature;
    zoom;
    width;
    app.partNames;
    if (!hostEl || width <= 0) return;
    scheduleRender();
  });

  onMount(() => {
    coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
    const observer = new ResizeObserver(entries => {
      const next = Math.round(entries[0]?.contentRect.width ?? 0);
      if (Math.abs(next - width) > 4) width = next;
    });
    if (wrapperEl) observer.observe(wrapperEl);
    return () => {
      observer.disconnect();
      display = null;
    };
  });

  function scheduleRender(): void {
    if (pending !== null) cancelAnimationFrame(pending);
    pending = requestAnimationFrame(() => {
      pending = null;
      void render();
    });
  }

  async function render(): Promise<void> {
    if (!hostEl) return;
    renderError = null;
    try {
      display ??= await createScoreDisplay(hostEl, 'screen');
      const drawnSheet = drawn;
      const groups = await display.draw(drawnSheet, { includeTempoMarking: false, partNames: app.partNames, zoom });
      const svg = hostEl.querySelector('svg');
      svg?.setAttribute('aria-label', `Score: ${drawnSheet.title}`);
      svg?.setAttribute('role', 'img');
      loading = false;
      if (!svg || !wrapperEl) return;
      layout = buildLayout(readDrawnMeasures(display, svg, wrapperEl.getBoundingClientRect()), groups, drawnSheet.staves.map(staff => staff.id));
      queueMicrotask(scrollFocusIntoView);
    } catch (error) {
      if (error instanceof SupersededDraw) return;
      console.error(error);
      renderError = error instanceof Error ? error.message : 'Could not draw the score';
      loading = false;
    }
  }

  function point(event: PointerEvent | MouseEvent): { x: number; y: number } {
    const rect = wrapperEl!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  const hitRadius = $derived(coarse ? 20 : 11);

  // ─────────────────────────────────── pointer interaction

  let press: {
    id: number;
    x: number;
    y: number;
    note: NoteGeo | null;
    dragging: boolean;
    lastStep: number;
    moved: boolean;
  } | null = null;

  const reading = $derived(app.mode === 'view');

  function onPointerDown(event: PointerEvent): void {
    if (!wrapperEl || event.button > 0 || pinch) return;
    const p = point(event);
    const note = reading ? null : noteAt(layout, p.x, p.y, hitRadius);
    press = { id: event.pointerId, x: p.x, y: p.y, note, dragging: false, lastStep: 0, moved: false };
    if (note && !note.isRest && (event.pointerType === 'mouse' || app.selectedNoteId === note.noteId)) {
      overlayEl?.setPointerCapture(event.pointerId);
      const geo = measureGeo(layout, note.staffIndex, note.measureIndex);
      press.lastStep = geo ? stepAt(geo, note.cy) : 0;
    }
  }

  // ── Pinch to zoom: the drawn score is scaled live, and redrawn sharp at the new size on release.
  let pinch = $state<{ distance: number; startZoom: number; scale: number; originX: number; originY: number } | null>(null);

  function touchDistance(touches: TouchList): number {
    return Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
  }

  function startPinch(event: TouchEvent): void {
    if (!wrapperEl) return;
    if (press?.dragging) app.endGesture();
    press = null;
    clearGhost();
    const rect = wrapperEl.getBoundingClientRect();
    const [a, b] = [event.touches[0], event.touches[1]];
    pinch = {
      distance: Math.max(1, touchDistance(event.touches)),
      startZoom: app.scoreZoom,
      scale: 1,
      originX: (a.clientX + b.clientX) / 2 - rect.left,
      originY: (a.clientY + b.clientY) / 2 - rect.top,
    };
  }

  function onPinchMove(event: TouchEvent): void {
    if (!pinch || event.touches.length < 2) return;
    event.preventDefault();
    const target = Math.max(SCORE_ZOOM_MIN, Math.min(SCORE_ZOOM_MAX, pinch.startZoom * (touchDistance(event.touches) / pinch.distance)));
    pinch = { ...pinch, scale: target / pinch.startZoom };
  }

  function onPinchEnd(event: TouchEvent): void {
    if (!pinch || event.touches.length >= 2) return;
    const target = pinch.startZoom * pinch.scale;
    pinch = null;
    if (Math.abs(target - app.scoreZoom) > 0.02) app.setScoreZoom(target);
  }

  $effect(() => {
    const el = overlayEl;
    if (!el) return;
    // Not passive, so a pinch does not also scroll the page.
    el.addEventListener('touchmove', onPinchMove, { passive: false });
    el.addEventListener('touchend', onPinchEnd);
    el.addEventListener('touchcancel', onPinchEnd);
    return () => {
      el.removeEventListener('touchmove', onPinchMove);
      el.removeEventListener('touchend', onPinchEnd);
      el.removeEventListener('touchcancel', onPinchEnd);
    };
  });

  function onTouchStart(event: TouchEvent): void {
    if (event.touches.length === 2) {
      startPinch(event);
      return;
    }
    // Dragging an already selected note on a phone must not scroll the page.
    if (event.touches.length !== 1 || !wrapperEl) return;
    if (reading) return;
    const touch = event.touches[0];
    const rect = wrapperEl.getBoundingClientRect();
    const note = noteAt(layout, touch.clientX - rect.left, touch.clientY - rect.top, hitRadius);
    if (note && note.noteId === app.selectedNoteId && !note.isRest) event.preventDefault();
  }

  function onPointerMove(event: PointerEvent): void {
    if (pinch) return;
    const p = point(event);
    if (press && press.id === event.pointerId) {
      if (Math.hypot(p.x - press.x, p.y - press.y) > 6) press.moved = true;
      const note = press.note;
      const canDrag = note && !note.isRest && overlayEl?.hasPointerCapture(event.pointerId);
      if (canDrag && (press.dragging || Math.abs(p.y - press.y) > 5)) {
        const geo = measureGeo(layout, note.staffIndex, note.measureIndex);
        if (!geo) return;
        if (!press.dragging) {
          press.dragging = true;
          app.beginGesture();
        }
        const step = stepAt(geo, note.cy + (p.y - press.y));
        if (step !== press.lastStep) {
          press.lastStep = step;
          const pitch = pitchAtStep(sheet, geo, step);
          app.run({ kind: 'repitch', noteId: note.noteId, pitch: { name: pitch.name, accidental: '', octave: pitch.octave } });
        }
        event.preventDefault();
        return;
      }
    }
    updateGhost(event);
  }

  function onPointerUp(event: PointerEvent): void {
    const current = press;
    press = null;
    if (!current || current.id !== event.pointerId) return;
    if (overlayEl?.hasPointerCapture(event.pointerId)) overlayEl.releasePointerCapture(event.pointerId);
    if (current.dragging) {
      app.endGesture();
      return;
    }
    if (current.moved) return;
    const p = point(event);
    handleTap(p.x, p.y, current.note);
  }

  function onPointerCancel(event: PointerEvent): void {
    if (press?.dragging) app.endGesture();
    if (press?.id === event.pointerId) press = null;
  }

  /** Sound a tapped note. */
  function sound(note: NoteGeo): void {
    const found = note.isRest ? null : locateNote(sheet, note.noteId);
    if (found) app.onAudition([midiOf(found.note, sheet.keySignature)]);
  }

  function handleTap(x: number, y: number, note: NoteGeo | null): void {
    if (reading) {
      // Reading: a tap on a note sounds it and changes nothing.
      const tapped = noteAt(layout, x, y, hitRadius);
      if (tapped && !tapped.isRest) {
        sound(tapped);
        return;
      }
      // Anywhere else it chooses the bar to listen from (tap it again for the beginning).
      const bar = measureAt(layout, x, y);
      if (!bar) return;
      const again = app.cursorMeasureIndex === bar.measureIndex && bar.measureIndex > 0;
      app.run({ kind: 'placeCursor', staffId: bar.staffId, measureIndex: again ? 0 : bar.measureIndex }, { silent: true });
      return;
    }
    if (note && !(app.inputMode && note.isRest)) {
      // Sounded here, so that tapping a selected note (which unselects it) is heard too.
      sound(note);
      app.run({ kind: 'select', noteId: note.noteId, toggle: !app.inputMode }, { silent: true });
      return;
    }
    const geo = measureAt(layout, x, y);
    if (!geo) {
      app.run({ kind: 'clearSelection' });
      return;
    }
    if (app.inputMode) {
      const voice = app.activeStaffId === geo.staffId ? app.selectedVoice : 1;
      app.run({ kind: 'place', staffId: geo.staffId, measureIndex: geo.measureIndex, midi: pitchAt(sheet, geo, y).midi, voice });
      return;
    }
    const reselect = app.measureSelected && app.activeStaffId === geo.staffId && app.cursorMeasureIndex === geo.measureIndex;
    app.run({ kind: 'placeCursor', staffId: geo.staffId, measureIndex: geo.measureIndex, selectMeasure: !reselect });
  }

  function updateGhost(event: PointerEvent): void {
    if (!app.inputMode || event.pointerType !== 'mouse') {
      if (ghost) ghost = null;
      return;
    }
    const p = point(event);
    const geo = measureAt(layout, p.x, p.y);
    if (!geo || noteAt(layout, p.x, p.y, hitRadius)) {
      ghost = null;
      app.hoveredMidi = null;
      return;
    }
    const { midi, step, label } = pitchAt(sheet, geo, p.y);
    ghost = { x: p.x, y: yForStep(geo, step), label, ledger: ledgerYs(geo, step) };
    app.hoveredMidi = midi;
  }

  function clearGhost(): void {
    ghost = null;
    if (app.inputMode) app.hoveredMidi = null;
  }

  // ─────────────────────────────────── derived overlay

  const selectedNotes = $derived(app.selectedNoteId && locateNote(sheet, app.selectedNoteId) ? notesById(layout, [app.selectedNoteId]) : []);

  const lastInput = $derived(!app.selectedNoteId && app.lastInputNoteId ? notesById(layout, [app.lastInputNoteId]) : []);

  const playing = $derived(app.isPlaying && app.playingNoteIds.length ? notesById(layout, app.playingNoteIds) : []);

  /** While words are typed: the staff of the part being written, and its notes when it shares the staff. */
  const lyricPart = $derived.by(() => {
    const part = app.lyricEditing ? app.lyricPart : null;
    if (!part) return null;
    const staffIndex = sheet.staves.findIndex(staff => staff.id === part.staffId);
    if (staffIndex < 0) return null;
    const shared = staffHasVoice2(sheet.staves[staffIndex]);
    return {
      bands: layout.measures.filter(geo => geo.staffIndex === staffIndex),
      notes: shared ? layout.notes.filter(note => note.staffIndex === staffIndex && note.voice === part.voice && !note.isRest) : [],
    };
  });

  /** The caret is drawn where the next note will actually go (entry.insertionPoint). */
  const cursor = $derived.by(() => {
    if (reading || app.isPlaying || app.selectedNoteId) return null;
    const insertion = app.insertionPoint;
    if (!insertion) return null;
    const caret = caretFor(layout, insertion);
    if (!caret) return null;
    const selected = app.measureSelected ? measureGeo(layout, insertion.staffIndex, app.cursorMeasureIndex) : null;
    return { x: caret.x, top: caret.top, height: caret.height, measure: selected, voice: app.selectedVoice };
  });

  /** While reading: the bar playback starts from, marked across all staves (not for bar 1). */
  const startBar = $derived.by(() => {
    if (!reading || app.isPlaying || app.cursorMeasureIndex <= 0) return null;
    const rows = layout.measures.filter(m => m.measureIndex === app.cursorMeasureIndex);
    if (!rows.length) return null;
    const top = Math.min(...rows.map(m => m.topLine)) - 10;
    const bottom = Math.max(...rows.map(m => m.topLine + m.spacing * 4)) + 10;
    return { x: Math.min(...rows.map(m => m.left)), top, height: bottom - top };
  });

  const playLine = $derived.by(() => {
    if (!app.isPlaying || !playing.length) return null;
    const x = Math.min(...playing.map(note => note.cx));
    const measureIndex = playing[0].measureIndex;
    const rows = layout.measures.filter(m => m.measureIndex === measureIndex);
    if (!rows.length) return null;
    const top = Math.min(...rows.map(m => m.topLine)) - 8;
    const bottom = Math.max(...rows.map(m => m.topLine + m.spacing * 4)) + 8;
    return { x, top, height: bottom - top };
  });

  // The sounding notes are coloured in the drawing itself.
  $effect(() => {
    const els = playing.map(note => note.el).filter(el => el !== undefined);
    for (const el of els) el.classList.add('note-sounding');
    return () => {
      for (const el of els) el.classList.remove('note-sounding');
    };
  });

  // Keep the playing system in view.
  $effect(() => {
    const line = playLine;
    if (!line || !wrapperEl) return;
    const scroller = wrapperEl.closest('[data-score-scroll]') as HTMLElement | null;
    if (!scroller) return;
    const wrapperTop = wrapperEl.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    const top = wrapperTop + line.top;
    const bottom = top + line.height;
    if (top < scroller.scrollTop + 20 || bottom > scroller.scrollTop + scroller.clientHeight - 20) {
      scroller.scrollTo({ top: Math.max(0, top - scroller.clientHeight * 0.25), behavior: 'smooth' });
    }
  });

  // Keep the selection/cursor visible after keyboard navigation.
  // Also once the score has been drawn again (another score opened, a bar added): only then is the place known.
  $effect(() => {
    app.cursor;
    cursor;
    queueMicrotask(scrollFocusIntoView);
  });

  function scrollFocusIntoView(): void {
    if (!wrapperEl || app.isPlaying) return;
    const scroller = wrapperEl.closest('[data-score-scroll]') as HTMLElement | null;
    if (!scroller) return;
    let top: number | null = null;
    let bottom: number | null = null;
    const selected = selectedNotes[0];
    if (selected) {
      top = selected.box.top - 30;
      bottom = selected.box.top + selected.box.height + 30;
    } else if (cursor) {
      top = cursor.top - 20;
      bottom = cursor.top + cursor.height + 20;
      if (app.measureSelected) {
        // A selected bar: show it on every staff of its line, as far as that fits.
        const rows = layout.measures.filter(m => m.measureIndex === app.cursorMeasureIndex);
        if (rows.length) {
          top = Math.min(top, ...rows.map(m => m.topLine - 30));
          bottom = Math.min(top + scroller.clientHeight, Math.max(bottom, ...rows.map(m => m.topLine + m.spacing * 4 + 30)));
        }
      }
    }
    if (top === null || bottom === null) return;
    const wrapperTop = wrapperEl.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    const absTop = wrapperTop + top;
    const absBottom = wrapperTop + bottom;
    if (absTop < scroller.scrollTop) scroller.scrollTo({ top: absTop, behavior: 'smooth' });
    else if (absBottom > scroller.scrollTop + scroller.clientHeight) scroller.scrollTo({ top: absBottom - scroller.clientHeight, behavior: 'smooth' });
  }

  function ringStyle(note: NoteGeo): string {
    const pad = note.isRest ? 3 : 5;
    return `left:${note.box.left - pad}px;top:${note.box.top - pad}px;width:${note.box.width + pad * 2}px;height:${note.box.height + pad * 2}px;`;
  }

</script>

<div
  class="score-wrapper"
  bind:this={wrapperEl}
  class:input-mode={app.inputMode}
  style={pinch ? `transform:scale(${pinch.scale});transform-origin:${pinch.originX}px ${pinch.originY}px` : undefined}
>
  {#if renderError}
    <div class="score-state error">
      <strong>The score could not be drawn.</strong>
      <span>{renderError}</span>
    </div>
  {/if}
  <div class="score-host" bind:this={hostEl}></div>

  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="score-overlay"
    bind:this={overlayEl}
    onpointerdown={onPointerDown}
    onpointermove={onPointerMove}
    onpointerup={onPointerUp}
    onpointercancel={onPointerCancel}
    onpointerleave={clearGhost}
    ontouchstart={onTouchStart}
  >
    {#if startBar}
      <div class="start-bar" style={`left:${startBar.x}px;top:${startBar.top}px;height:${startBar.height}px;`}><span>▶</span></div>
    {/if}
    {#if cursor?.measure}
      <div
        class="measure-highlight"
        style={`left:${cursor.measure.left}px;top:${cursor.measure.topLine - cursor.measure.spacing}px;width:${cursor.measure.width}px;height:${cursor.measure.spacing * 6}px;`}
      ></div>
    {/if}
    {#if cursor}
      <div class="input-cursor" class:voice2={cursor.voice === 2} style={`left:${cursor.x}px;top:${cursor.top}px;height:${cursor.height}px;`}>
        {#if cursor.voice === 2}<span>2</span>{/if}
      </div>
    {/if}
    {#if lyricPart}
      {#each lyricPart.bands as geo (`${geo.staffIndex}:${geo.measureIndex}`)}
        <div class="lyric-band" style={`left:${geo.left}px;top:${geo.topLine - geo.spacing * 1.5}px;width:${geo.width}px;height:${geo.spacing * 7}px;`}></div>
      {/each}
      {#each lyricPart.notes as note (note.noteId)}
        <div class="note-ring lyric-part" style={ringStyle(note)}></div>
      {/each}
    {/if}
    {#each lastInput as note (note.noteId)}
      <div class="note-ring last" style={ringStyle(note)}></div>
    {/each}
    {#each selectedNotes as note (note.noteId)}
      <div class="note-ring selected" class:voice2={note.voice === 2} style={ringStyle(note)}></div>
    {/each}
    {#if playLine}
      <div class="play-line" style={`left:${playLine.x}px;top:${playLine.top}px;height:${playLine.height}px;`}></div>
    {/if}
    {#if ghost}
      <svg class="ghost" aria-hidden="true">
        {#each ghost.ledger as ly}
          <line x1={ghost.x - 10} x2={ghost.x + 10} y1={ly} y2={ly} />
        {/each}
        <ellipse cx={ghost.x} cy={ghost.y} rx="6.5" ry="4.6" transform={`rotate(-20 ${ghost.x} ${ghost.y})`} />
        <text x={ghost.x + 12} y={ghost.y - 8}>{ghost.label}</text>
      </svg>
    {/if}
  </div>

  {#if loading && !renderError}
    <div class="score-state">Drawing score…</div>
  {/if}
</div>

<style>
  .score-wrapper {
    position: relative;
    width: 100%;
    min-height: 160px;
  }

  .score-host {
    position: relative;
    width: 100%;
    overflow: hidden;
  }

  .score-host :global(svg) {
    display: block;
    max-width: none;
  }

  .start-bar {
    position: absolute;
    width: 2px;
    border-radius: 2px;
    background: color-mix(in oklch, var(--accent) 70%, transparent);
    pointer-events: none;
  }

  .start-bar span {
    position: absolute;
    top: -15px;
    left: -4px;
    color: var(--accent);
    font-size: 10px;
    line-height: 1;
  }

  .score-overlay {
    position: absolute;
    inset: 0;
    z-index: 2;
    cursor: default;
    touch-action: pan-x pan-y;
    -webkit-tap-highlight-color: transparent;
    user-select: none;
  }

  .input-mode .score-overlay {
    cursor: crosshair;
  }

  .note-ring {
    position: absolute;
    border-radius: 999px;
    pointer-events: none;
  }

  .note-ring.selected {
    background: color-mix(in oklch, var(--accent) 22%, transparent);
    box-shadow: 0 0 0 2px var(--accent);
  }

  .note-ring.selected.voice2 {
    background: rgb(124 58 237 / 0.18);
    box-shadow: 0 0 0 2px #7c3aed;
  }

  .note-ring.last {
    box-shadow: 0 0 0 1.5px color-mix(in oklch, var(--accent) 55%, transparent);
  }

  .score-wrapper :global(.note-sounding),
  .score-wrapper :global(.note-sounding *) {
    fill: rgb(217 119 6);
  }

  .input-cursor {
    position: absolute;
    width: 3px;
    margin-left: -1.5px;
    border-radius: 3px;
    background: var(--accent);
    box-shadow: 0 0 0 1px white, 0 0 10px color-mix(in oklch, var(--accent) 45%, transparent);
    pointer-events: none;
    animation: blink 1.1s steps(1) infinite;
  }

  .input-cursor.voice2 {
    background: #7c3aed;
  }

  .input-cursor span {
    position: absolute;
    top: -14px;
    left: -4px;
    padding: 1px 3px;
    border-radius: 3px;
    background: #7c3aed;
    color: white;
    font: 700 9px/1 Inter, sans-serif;
  }

  @keyframes blink {
    50% { opacity: 0.35; }
  }

  .measure-highlight {
    position: absolute;
    border-radius: 6px;
    background: color-mix(in oklch, var(--accent) 9%, transparent);
    outline: 2px solid color-mix(in oklch, var(--accent) 45%, transparent);
    pointer-events: none;
  }

  /* The part whose words are being typed. */
  .lyric-band {
    position: absolute;
    background: color-mix(in oklch, var(--accent) 8%, transparent);
    pointer-events: none;
  }

  .note-ring.lyric-part {
    box-shadow: 0 0 0 1.5px color-mix(in oklch, var(--accent) 55%, transparent);
    background: color-mix(in oklch, var(--accent) 10%, transparent);
  }

  .play-line {
    position: absolute;
    width: 2px;
    margin-left: -1px;
    border-radius: 2px;
    background: rgb(217 119 6 / 0.85);
    pointer-events: none;
  }

  .ghost {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: visible;
    pointer-events: none;
  }

  .ghost ellipse {
    fill: var(--accent);
    opacity: 0.7;
  }

  .ghost line {
    stroke: var(--accent);
    stroke-width: 1.3;
    opacity: 0.7;
  }

  .ghost text {
    fill: var(--accent);
    font: 700 11px Inter, sans-serif;
  }

  .score-state {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    color: var(--ink-3);
    font: 13px Inter, sans-serif;
    pointer-events: none;
  }

  .score-state.error {
    position: static;
    display: grid;
    gap: 4px;
    padding: 24px;
    color: #b91c1c;
  }
</style>
