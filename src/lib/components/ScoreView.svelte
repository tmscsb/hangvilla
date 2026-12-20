<script lang="ts">
  import { onMount } from 'svelte';
  import { app } from '$lib/state.svelte';
  import { buildScoreMusicXml, type RenderedGroup } from '$lib/musicxml';
  import { noteToMidiInKey, staffStepToNote, midiToNoteInKey, type Clef } from '$lib/music';
  import { locateNote, voiceNotes, chordGroups, type Voice } from '$lib/editor';
  import { playMidi } from '$lib/audio';
  import { drawnClef } from '$lib/parts';

  type Box = { left: number; top: number; width: number; height: number };
  type MeasureGeo = {
    staffIndex: number;
    staffId: string;
    measureIndex: number;
    left: number;
    width: number;
    topLine: number;
    spacing: number;
    /** x where the first note can sit (after clef/key/time signature). */
    contentLeft: number;
    hitTop: number;
    hitBottom: number;
  };
  type NoteGeo = {
    noteId: string;
    staffIndex: number;
    measureIndex: number;
    voice: Voice;
    isRest: boolean;
    cx: number;
    cy: number;
    box: Box;
  };

  let wrapperEl = $state<HTMLDivElement | null>(null);
  let hostEl = $state<HTMLDivElement | null>(null);
  let overlayEl = $state<HTMLDivElement | null>(null);
  let width = $state(0);
  let loading = $state(true);
  let renderError = $state<string | null>(null);
  let measures = $state<MeasureGeo[]>([]);
  let notes = $state<NoteGeo[]>([]);
  let ghost = $state<{ x: number; y: number; label: string; ledger: number[]; rest: boolean } | null>(null);
  let coarse = $state(false);

  let osmd: any = null;
  let renderVersion = 0;
  let renderedGroups: RenderedGroup[][][] = [];
  let pending: number | null = null;

  const sheet = $derived(app.currentSheet);
  const isNarrow = $derived(width > 0 && width < 640);
  const zoom = $derived(app.scoreZoom * (isNarrow ? 0.6 : 0.95));
  const musicSignature = $derived(JSON.stringify({
    k: sheet.keySignature,
    t: sheet.timeSignature,
    s: sheet.staves,
  }));

  $effect(() => {
    musicSignature;
    zoom;
    width;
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
      osmd = null;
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
    const version = ++renderVersion;
    renderError = null;
    try {
      const { OpenSheetMusicDisplay } = await import('opensheetmusicdisplay');
      const data = buildScoreMusicXml(sheet, { includeTempoMarking: false, shortNames: isNarrow });
      if (!osmd) {
        osmd = new OpenSheetMusicDisplay(hostEl, {
          autoResize: false,
          backend: 'svg',
          drawTitle: false,
          drawSubtitle: false,
          drawComposer: false,
          drawLyricist: false,
          drawCredits: false,
          drawPartNames: true,
          drawPartAbbreviations: true,
          drawMeasureNumbers: true,
          autoBeam: true,
          pageFormat: 'Endless',
          pageBackgroundColor: 'transparent',
          followCursor: false,
          disableCursor: true,
        });
        osmd.EngravingRules.RenderSingleHorizontalStaffline = false;
        osmd.EngravingRules.StretchLastSystemLine = false;
        osmd.EngravingRules.PageLeftMargin = 2;
        osmd.EngravingRules.PageRightMargin = 2;
        osmd.EngravingRules.PageTopMargin = 2;
        osmd.EngravingRules.MeasureNumberLabelOffset = 3;
      }
      osmd.zoom = zoom;
      await osmd.load(data.xml);
      if (version !== renderVersion) return;
      osmd.render();
      renderedGroups = data.groups;
      const svg = hostEl.querySelector('svg');
      svg?.setAttribute('aria-label', `Score: ${sheet.title}`);
      svg?.setAttribute('role', 'img');
      loading = false;
      measureLayout();
    } catch (error) {
      if (version !== renderVersion) return;
      console.error(error);
      renderError = error instanceof Error ? error.message : 'Could not draw the score';
      loading = false;
    }
  }

  /** Read positions of measures (from OSMD's layout) and notes (from the SVG). */
  function measureLayout(): void {
    if (!wrapperEl || !hostEl || !osmd?.GraphicSheet) return;
    const svg = hostEl.querySelector('svg');
    if (!svg) return;
    const wrapperRect = wrapperEl.getBoundingClientRect();
    const svgRect = svg.getBoundingClientRect();
    const originX = svgRect.left - wrapperRect.left;
    const originY = svgRect.top - wrapperRect.top;
    const unit = 10 * osmd.zoom;
    const list = osmd.GraphicSheet.MeasureList as any[][];
    const nextMeasures: MeasureGeo[] = [];
    const nextNotes: NoteGeo[] = [];

    // DOM measure groups by measure number, in top-to-bottom (staff) order.
    const byNumber = new Map<string, Element[]>();
    for (const el of Array.from(svg.querySelectorAll('.vf-measure'))) {
      const id = el.getAttribute('id') ?? '';
      const arr = byNumber.get(id) ?? [];
      arr.push(el);
      byNumber.set(id, arr);
    }
    for (const arr of byNumber.values()) arr.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);

    for (let measureIndex = 0; measureIndex < list.length; measureIndex++) {
      const row = list[measureIndex] ?? [];
      const domMeasures = byNumber.get(String(measureIndex + 1)) ?? [];
      for (let staffIndex = 0; staffIndex < row.length; staffIndex++) {
        const gm = row[staffIndex];
        const staff = sheet.staves[staffIndex];
        if (!gm || !staff) continue;
        const pos = gm.PositionAndShape?.AbsolutePosition;
        const size = gm.PositionAndShape?.Size;
        if (!pos || !size) continue;
        const left = originX + pos.x * unit;
        const topLine = originY + pos.y * unit;
        const spacing = unit;
        const beginWidth = (gm.beginInstructionsWidth ?? 0) * unit;
        nextMeasures.push({
          staffIndex,
          staffId: staff.id,
          measureIndex,
          left,
          width: size.width * unit,
          topLine,
          spacing,
          contentLeft: left + beginWidth + spacing,
          hitTop: topLine - spacing * 3.5,
          hitBottom: topLine + spacing * 7.5,
        });

        const el = domMeasures[staffIndex];
        const groups = renderedGroups[staffIndex]?.[measureIndex] ?? [];
        if (!el) continue;
        const staveNotes = Array.from(el.querySelectorAll('.vf-stavenote'));
        for (let index = 0; index < Math.min(staveNotes.length, groups.length); index++) {
          const group = groups[index];
          if (group.padding || !group.noteIds.length) continue;
          const node = staveNotes[index];
          if (group.isRest) {
            const box = rel(node.getBoundingClientRect(), wrapperRect);
            nextNotes.push({ noteId: group.noteIds[0], staffIndex, measureIndex, voice: group.voice, isRest: true, cx: box.left + box.width / 2, cy: box.top + box.height / 2, box });
            continue;
          }
          const heads = Array.from(node.querySelectorAll('.vf-notehead'))
            .map(head => rel(head.getBoundingClientRect(), wrapperRect))
            .filter(box => box.width > 0)
            .sort((a, b) => b.top - a.top); // lowest first, like noteIds (ascending pitch)
          group.noteIds.forEach((noteId, headIndex) => {
            const box = heads[headIndex] ?? heads[heads.length - 1];
            if (!box) return;
            nextNotes.push({ noteId, staffIndex, measureIndex, voice: group.voice, isRest: false, cx: box.left + box.width / 2, cy: box.top + box.height / 2, box });
          });
        }
      }
    }

    // Keep hit regions from overlapping the neighbouring staff.
    for (const geo of nextMeasures) {
      const above = nextMeasures.find(other => other.measureIndex === geo.measureIndex && other.staffIndex === geo.staffIndex - 1);
      const below = nextMeasures.find(other => other.measureIndex === geo.measureIndex && other.staffIndex === geo.staffIndex + 1);
      if (above) geo.hitTop = Math.max(geo.hitTop, (above.topLine + above.spacing * 4 + geo.topLine) / 2);
      if (below) geo.hitBottom = Math.min(geo.hitBottom, (geo.topLine + geo.spacing * 4 + below.topLine) / 2);
    }

    measures = nextMeasures;
    notes = nextNotes;
    queueMicrotask(scrollFocusIntoView);
  }

  function rel(rect: DOMRect, origin: DOMRect): Box {
    return { left: rect.left - origin.left, top: rect.top - origin.top, width: rect.width, height: rect.height };
  }

  /** Both voices of a staff are engraved in the staff's clef (see parts.drawnClef). */
  function clefFor(staffIndex: number, _voice: Voice): Clef {
    const staff = sheet.staves[staffIndex];
    return staff ? drawnClef(staff) : 'treble';
  }

  function stepAt(geo: MeasureGeo, y: number): number {
    const bottom = geo.topLine + geo.spacing * 4;
    return Math.max(-10, Math.min(18, Math.round((bottom - y) / (geo.spacing / 2))));
  }

  function yForStep(geo: MeasureGeo, step: number): number {
    return geo.topLine + geo.spacing * 4 - step * (geo.spacing / 2);
  }

  function midiAt(geo: MeasureGeo, y: number, voice: Voice): { midi: number; step: number } {
    const step = stepAt(geo, y);
    const pitch = staffStepToNote(step, clefFor(geo.staffIndex, voice));
    return { midi: noteToMidiInKey(pitch.name, '', pitch.octave, sheet.keySignature), step };
  }

  function point(event: PointerEvent | MouseEvent): { x: number; y: number } {
    const rect = wrapperEl!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function measureAt(x: number, y: number): MeasureGeo | null {
    let best: MeasureGeo | null = null;
    for (const geo of measures) {
      if (x < geo.left || x > geo.left + geo.width || y < geo.hitTop || y > geo.hitBottom) continue;
      if (!best || Math.abs(y - (geo.topLine + geo.spacing * 2)) < Math.abs(y - (best.topLine + best.spacing * 2))) best = geo;
    }
    return best;
  }

  function noteAt(x: number, y: number): NoteGeo | null {
    const radius = coarse ? 20 : 11;
    let best: NoteGeo | null = null;
    let bestDistance = Infinity;
    for (const geo of notes) {
      const dx = Math.max(geo.box.left - x, 0, x - (geo.box.left + geo.box.width));
      const dy = Math.max(geo.box.top - y, 0, y - (geo.box.top + geo.box.height));
      const distance = Math.hypot(dx, dy);
      if (distance <= radius && distance < bestDistance) {
        best = geo;
        bestDistance = distance;
      }
    }
    return best;
  }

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

  function onPointerDown(event: PointerEvent): void {
    if (!wrapperEl || event.button > 0) return;
    const p = point(event);
    const note = noteAt(p.x, p.y);
    press = { id: event.pointerId, x: p.x, y: p.y, note, dragging: false, lastStep: 0, moved: false };
    if (note && !note.isRest && (event.pointerType === 'mouse' || app.selectedNoteId === note.noteId)) {
      overlayEl?.setPointerCapture(event.pointerId);
      const geo = measures.find(m => m.staffIndex === note.staffIndex && m.measureIndex === note.measureIndex);
      press.lastStep = geo ? stepAt(geo, note.cy) : 0;
    }
  }

  function onTouchStart(event: TouchEvent): void {
    // Dragging an already selected note on a phone must not scroll the page.
    if (event.touches.length !== 1 || !wrapperEl) return;
    const touch = event.touches[0];
    const rect = wrapperEl.getBoundingClientRect();
    const note = noteAt(touch.clientX - rect.left, touch.clientY - rect.top);
    if (note && note.noteId === app.selectedNoteId && !note.isRest) event.preventDefault();
  }

  function onPointerMove(event: PointerEvent): void {
    const p = point(event);
    if (press && press.id === event.pointerId) {
      const distance = Math.hypot(p.x - press.x, p.y - press.y);
      if (distance > 6) press.moved = true;
      const note = press.note;
      const canDrag = note && !note.isRest && overlayEl?.hasPointerCapture(event.pointerId);
      if (canDrag && (press.dragging || Math.abs(p.y - press.y) > 5)) {
        const geo = measures.find(m => m.staffIndex === note.staffIndex && m.measureIndex === note.measureIndex);
        if (!geo) return;
        if (!press.dragging) {
          press.dragging = true;
          app.beginHistoryBatch();
          if (app.selectedNoteId !== note.noteId) app.selectNote(note.noteId);
        }
        const step = stepAt(geo, note.cy + (p.y - press.y));
        if (step !== press.lastStep) {
          press.lastStep = step;
          const pitch = staffStepToNote(step, clefFor(note.staffIndex, note.voice));
          app.setNotePitch(note.noteId, { name: pitch.name, accidental: '', octave: pitch.octave });
          playMidi(noteToMidiInKey(pitch.name, '', pitch.octave, sheet.keySignature), 0.4);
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
      app.endHistoryBatch();
      return;
    }
    if (current.moved) return;
    const p = point(event);
    handleTap(p.x, p.y, current.note);
  }

  function onPointerCancel(event: PointerEvent): void {
    if (press?.dragging) app.endHistoryBatch();
    if (press?.id === event.pointerId) press = null;
  }

  function handleTap(x: number, y: number, note: NoteGeo | null): void {
    if (note && !(app.inputMode && note.isRest)) {
      app.selectNote(note.noteId, { toggle: !app.inputMode });
      if (app.selectedNoteId) {
        const located = locateNote(sheet, note.noteId);
        if (located && !located.note.isRest) {
          playMidi(noteToMidiInKey(located.note.noteName, located.note.accidental, located.note.octave, sheet.keySignature), 0.5);
        }
      }
      return;
    }
    const geo = measureAt(x, y);
    if (!geo) {
      app.clearSelection();
      return;
    }
    if (app.inputMode) {
      const voice = app.activeStaffId === geo.staffId ? app.selectedVoice : 1;
      const { midi } = midiAt(geo, y, voice);
      app.placeNoteAt(geo.staffId, geo.measureIndex, midi, voice);
      playMidi(midi, 0.45);
      return;
    }
    if (app.measureSelected && app.activeStaffId === geo.staffId && app.cursorMeasureIndex === geo.measureIndex) {
      app.placeCursor(geo.staffId, geo.measureIndex);
    } else {
      app.selectMeasure(geo.staffId, geo.measureIndex);
    }
  }

  function updateGhost(event: PointerEvent): void {
    if (!app.inputMode || event.pointerType !== 'mouse') {
      if (ghost) ghost = null;
      return;
    }
    const p = point(event);
    const geo = measureAt(p.x, p.y);
    if (!geo || noteAt(p.x, p.y)) {
      ghost = null;
      app.hoveredMidi = null;
      return;
    }
    const voice = app.activeStaffId === geo.staffId ? app.selectedVoice : 1;
    const { midi, step } = midiAt(geo, p.y, voice);
    const name = midiToNoteInKey(midi, sheet.keySignature);
    const ledger: number[] = [];
    for (let s = 10; s <= step; s += 2) ledger.push(yForStep(geo, s));
    for (let s = -2; s >= step; s -= 2) ledger.push(yForStep(geo, s));
    ghost = { x: p.x, y: yForStep(geo, step), label: `${name.name}${name.accidental === '#' ? '♯' : name.accidental === 'b' ? '♭' : ''}${name.octave}`, ledger, rest: false };
    app.hoveredMidi = midi;
  }

  function clearGhost(): void {
    ghost = null;
    if (app.inputMode) app.hoveredMidi = null;
  }

  // ─────────────────────────────────── derived overlay

  const selectedNotes = $derived.by(() => {
    const ids = new Set<string>();
    if (app.selectedNoteId) {
      const location = locateNote(sheet, app.selectedNoteId);
      if (location) ids.add(location.note.id);
    }
    return notes.filter(note => ids.has(note.noteId));
  });

  const lastInput = $derived(!app.selectedNoteId && app.lastInputNoteId
    ? notes.filter(note => note.noteId === app.lastInputNoteId)
    : []);

  const playing = $derived.by(() => {
    if (!app.isPlaying || !app.playingNoteIds.length) return [];
    const ids = new Set(app.playingNoteIds);
    return notes.filter(note => ids.has(note.noteId));
  });

  const cursor = $derived.by(() => {
    if (app.isPlaying || app.selectedNoteId) return null;
    const staffIndex = sheet.staves.findIndex(staff => staff.id === app.activeStaffId);
    if (staffIndex < 0) return null;
    const geo = measures.find(m => m.staffIndex === staffIndex && m.measureIndex === app.cursorMeasureIndex);
    if (!geo) return null;
    const staff = sheet.staves[staffIndex];
    const groups = chordGroups(voiceNotes(staff.measures[app.cursorMeasureIndex], app.selectedVoice));
    const lastInputGroup = app.lastInputNoteId ? groups.find(group => group.some(note => note.id === app.lastInputNoteId)) : undefined;
    const last = lastInputGroup ?? groups[groups.length - 1];
    let x = geo.contentLeft;
    if (last) {
      const lastGeo = notes.filter(note => last.some(member => member.id === note.noteId));
      if (lastGeo.length) x = Math.max(...lastGeo.map(note => note.box.left + note.box.width)) + geo.spacing * 0.9;
    }
    x = Math.min(x, geo.left + geo.width - 3);
    return {
      x,
      top: geo.topLine - geo.spacing * 1.5,
      height: geo.spacing * 7,
      measure: app.measureSelected ? geo : null,
      voice: app.selectedVoice,
    };
  });

  const playLine = $derived.by(() => {
    if (!app.isPlaying || !playing.length) return null;
    const x = Math.min(...playing.map(note => note.cx));
    const measureIndex = playing[0].measureIndex;
    const rows = measures.filter(m => m.measureIndex === measureIndex);
    if (!rows.length) return null;
    const top = Math.min(...rows.map(m => m.topLine)) - 8;
    const bottom = Math.max(...rows.map(m => m.topLine + m.spacing * 4)) + 8;
    return { x, top, height: bottom - top };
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
  $effect(() => {
    app.selectedNoteId;
    app.cursorMeasureIndex;
    app.activeStaffId;
    queueMicrotask(scrollFocusIntoView);
  });

  function scrollFocusIntoView(): void {
    if (!wrapperEl || app.isPlaying) return;
    const scroller = wrapperEl.closest('[data-score-scroll]') as HTMLElement | null;
    if (!scroller) return;
    let top: number | null = null;
    let bottom: number | null = null;
    const selected = notes.find(note => note.noteId === app.selectedNoteId);
    if (selected) {
      top = selected.box.top - 30;
      bottom = selected.box.top + selected.box.height + 30;
    } else if (cursor) {
      top = cursor.top - 20;
      bottom = cursor.top + cursor.height + 20;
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

<div class="score-wrapper" bind:this={wrapperEl} class:input-mode={app.inputMode}>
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
    {#each lastInput as note (note.noteId)}
      <div class="note-ring last" style={ringStyle(note)}></div>
    {/each}
    {#each selectedNotes as note (note.noteId)}
      <div class="note-ring selected" class:voice2={note.voice === 2} style={ringStyle(note)}></div>
    {/each}
    {#each playing as note (note.noteId)}
      <div class="note-ring playing" style={ringStyle(note)}></div>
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

  .note-ring.playing {
    background: rgb(245 158 11 / 0.28);
    box-shadow: 0 0 0 2px rgb(217 119 6 / 0.9);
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
