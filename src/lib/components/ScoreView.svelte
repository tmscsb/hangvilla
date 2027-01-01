<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { SCORE_ZOOM_MAX, SCORE_ZOOM_MIN, app } from '$lib/state.svelte';
  import { locateNote, midiOf } from '$lib/editor';
  import { staffHasVoice2 } from '$lib/parts';
  import { keyAt } from '$lib/music';
  import { trimmedSheet } from '$lib/export';
  import { pageWidthPx, spacingRules } from '$lib/page-layout';
  import type { RenderedGroup } from '$lib/musicxml';
  import {
    EMPTY_LAYOUT,
    SupersededDraw,
    barNear,
    buildLayout,
    caretFor,
    createScoreDisplay,
    drawPage,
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
    type MeasureGeo,
    type NoteGeo,
    type ScoreDisplay,
    type ScoreLayout,
  } from '$lib/engraving';
  import { listenFrom } from '$lib/playback';

  let frameEl = $state<HTMLDivElement | null>(null);
  let wrapperEl = $state<HTMLDivElement | null>(null);
  let hostEl = $state<HTMLDivElement | null>(null);
  let overlayEl = $state<HTMLDivElement | null>(null);
  /** Room for the score, in pixels. */
  let width = $state(0);
  /** Height of the engraved pages before magnifying. */
  let pagesHeight = $state(0);
  let loading = $state(true);
  let renderError = $state<string | null>(null);
  let layout = $state.raw<ScoreLayout>(EMPTY_LAYOUT);
  let ghost = $state<{ x: number; y: number; label: string; ledger: number[] } | null>(null);
  let coarse = $state(false);

  let display: ScoreDisplay | null = null;
  /** What `display` was made for: another view or paper needs another one. */
  let displayKind = '';
  /** The element `display` draws into. A replaced one is off the page, so a late draw there shows nothing. */
  let sheetsEl: HTMLDivElement | null = null;
  let renderRun = 0;
  let drawnGroups: RenderedGroup[][][] = [];
  let drawnStaffIds: string[] = [];
  let pending: number | null = null;

  const sheet = $derived(app.currentSheet);
  /** What is on the page: while reading, the score without the parts hidden for now. */
  const drawn = $derived(app.drawnSheet);
  const paged = $derived(app.scoreView === 'page');
  const pageLayout = $derived(app.pageLayout);
  const paperWidth = $derived(pageWidthPx(pageLayout.paper));
  const isNarrow = $derived(width > 0 && width < 640);
  /** Paper is engraved once at its own width and only magnified: at 100% it fits the window. */
  const scale = $derived(paged ? app.scoreZoom * Math.min(1, width / paperWidth) : 1);
  const flowZoom = $derived(app.scoreZoom * (isNarrow ? 0.5 : 0.95) * pageLayout.size / 100);
  const measured = $derived(width > 0);
  const reading = $derived(app.mode === 'view');
  /** Exactly what is engraved. Empty bars at the end are there to be written in; read on paper, they are not printed. */
  const engraved = $derived(paged && reading ? trimmedSheet(drawn) : drawn);
  // Read from what is engraved, not from the mode: switching between reading and editing
  // draws again only when the page really changes (hidden parts, empty bars at the end).
  const musicSignature = $derived(JSON.stringify({
    k: sheet.keySignature,
    t: sheet.timeSignature,
    s: engraved.staves,
    title: sheet.title,
    by: [sheet.composer, sheet.lyricist],
    shared: sheet.sharedLyrics,
    page: pageLayout,
  }));

  $effect(() => {
    musicSignature;
    app.partNames;
    if (!paged) {
      flowZoom;
      width;
    }
    if (!hostEl || !measured) return;
    scheduleRender();
  });

  // Magnifying the paper moves everything on it, without engraving again.
  $effect(() => {
    scale;
    width;
    if (paged) readLayout();
  });

  onMount(() => {
    coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
    const observer = new ResizeObserver(entries => {
      const next = Math.round(entries[0]?.contentRect.width ?? 0);
      if (Math.abs(next - width) > 4) width = next;
    });
    if (frameEl) observer.observe(frameEl);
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
    const run = ++renderRun;
    try {
      const kind = paged ? pageLayout.paper : 'flow';
      if (!display || kind !== displayKind) {
        display = null;
        displayKind = kind;
        sheetsEl = document.createElement('div');
        hostEl.replaceChildren(sheetsEl);
        const created = await createScoreDisplay(sheetsEl, paged ? 'page' : 'screen', paged ? { paper: pageLayout.paper } : {});
        if (run !== renderRun) return; // changed again meanwhile: the newer render draws
        display = created;
      }
      const current = display;
      const drawnSheet = engraved;
      const groups = paged
        ? await drawPage(current, drawnSheet, pageLayout, { partNames: app.partNames })
        : await current.draw(drawnSheet, { includeTempoMarking: false, partNames: app.partNames, zoom: flowZoom, rules: spacingRules(pageLayout) });
      if (run !== renderRun) return;
      drawnGroups = groups;
      drawnStaffIds = drawnSheet.staves.map(staff => staff.id);
      const pages = drawnPages();
      pages.forEach((svg, index) => {
        svg.setAttribute('aria-label', pages.length > 1 ? `Score: ${drawnSheet.title}, page ${index + 1}` : `Score: ${drawnSheet.title}`);
        svg.setAttribute('role', 'img');
      });
      loading = false;
      app.pageCount = paged ? pages.length : 0;
      pagesHeight = hostEl.offsetHeight;
      await tick();
      readLayout();
      queueMicrotask(scrollFocusIntoView);
    } catch (error) {
      if (error instanceof SupersededDraw || run !== renderRun) return;
      console.error(error);
      renderError = error instanceof Error ? error.message : 'Could not draw the score';
      loading = false;
    }
  }

  function drawnPages(): SVGSVGElement[] {
    return sheetsEl ? Array.from(sheetsEl.querySelectorAll<SVGSVGElement>(':scope > div > svg')) : [];
  }

  /** Where every bar and note is now, in wrapper pixels. */
  function readLayout(): void {
    if (!display || !wrapperEl || !drawnGroups.length) return;
    const drawnMeasures = readDrawnMeasures(display, drawnPages(), wrapperEl.getBoundingClientRect(), scale);
    layout = buildLayout(drawnMeasures, drawnGroups, drawnStaffIds);
  }

  function point(event: PointerEvent | MouseEvent): { x: number; y: number } {
    const rect = wrapperEl!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  /**
   * How far from a note a tap still means it. It goes with the size of the music: on small notes a
   * fixed fingertip would leave no place in the bar that is not a note, and no bar could be chosen.
   */
  const spacing = $derived(layout.measures[0]?.spacing ?? 8);
  const hitRadius = $derived(coarse ? Math.max(7, Math.min(18, spacing * 2.4)) : Math.max(5, Math.min(11, spacing * 1.3)));
  /** A finger never holds quite still. */
  const slop = (event: PointerEvent) => (event.pointerType === 'mouse' ? 6 : 12);

  // ─────────────────────────────────── pointer interaction

  let press: {
    id: number;
    x: number;
    y: number;
    note: NoteGeo | null;
    dragging: boolean;
    /** The staff as it was when the note was taken: drawn again, it moves away from the finger. */
    geo: MeasureGeo | null;
    clientY: number;
    lastStep: number;
    moved: boolean;
  } | null = null;

  function onPointerDown(event: PointerEvent): void {
    if (!wrapperEl || event.button > 0 || pinch) return;
    const p = point(event);
    const note = reading ? null : noteAt(layout, p.x, p.y, hitRadius);
    press = { id: event.pointerId, x: p.x, y: p.y, note, dragging: false, geo: null, clientY: event.clientY, lastStep: 0, moved: false };
    if (note && !note.isRest && (event.pointerType === 'mouse' || app.selectedNoteId === note.noteId)) {
      overlayEl?.setPointerCapture(event.pointerId);
      press.geo = measureGeo(layout, note.staffIndex, note.measureIndex);
      press.lastStep = press.geo ? stepAt(press.geo, note.cy) : 0;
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
    const target = Math.max(SCORE_ZOOM_MIN, Math.min(SCORE_ZOOM_MAX[app.scoreView], pinch.startZoom * (touchDistance(event.touches) / pinch.distance)));
    pinch = { ...pinch, scale: target / pinch.startZoom };
  }

  async function onPinchEnd(event: TouchEvent): Promise<void> {
    if (!pinch || event.touches.length >= 2 || !wrapperEl) return;
    const { startZoom, scale: pinched, originX, originY } = pinch;
    const before = wrapperEl.getBoundingClientRect();
    // The point between the fingers, on screen and as a fraction of the pages.
    const [x, y] = [before.left + originX * pinched, before.top + originY * pinched];
    const [atX, atY] = [originX / (before.width / pinched), originY / (before.height / pinched)];
    pinch = null;
    const target = startZoom * pinched;
    if (Math.abs(target - app.scoreZoom) <= 0.02) return;
    app.setScoreZoom(target);
    if (!paged) return;
    // Paper: keep that point under the fingers.
    await tick();
    const scroller = scrollerOf();
    if (!wrapperEl || !scroller) return;
    const after = wrapperEl.getBoundingClientRect();
    scroller.scrollBy({ left: after.left + atX * after.width - x, top: after.top + atY * after.height - y, behavior: 'instant' });
  }

  /** Ctrl + wheel, and two fingers on a touchpad (which arrives as the same). */
  let wheeled = 0;
  async function onWheel(event: WheelEvent): Promise<void> {
    if (!(event.ctrlKey || event.metaKey) || !wrapperEl) return;
    event.preventDefault(); // not the whole app
    wheeled -= (event.deltaMode === 1 ? event.deltaY * 33 : event.deltaY) / 1000 * app.scoreZoom;
    const step = Math.trunc(wheeled / 0.05) * 0.05;
    if (!step) return;
    wheeled -= step;
    const before = wrapperEl.getBoundingClientRect();
    const [atX, atY] = [(event.clientX - before.left) / before.width, (event.clientY - before.top) / before.height];
    app.setScoreZoom(app.scoreZoom + step);
    if (!paged) return;
    await tick();
    const after = wrapperEl?.getBoundingClientRect();
    if (after) scrollerOf()?.scrollBy({ left: after.left + atX * after.width - event.clientX, top: after.top + atY * after.height - event.clientY, behavior: 'instant' });
  }

  function scrollerOf(): HTMLElement | null {
    return wrapperEl?.closest<HTMLElement>('[data-score-scroll]') ?? null;
  }

  /**
   * Scroll so that a place on the score (wrapper pixels) is in view. `top` is where to scroll
   * to when it is not. Sideways only on magnified paper, which can be wider than the window.
   */
  function bringIntoView(place: { left: number; right: number }, top: number | null): void {
    const scroller = scrollerOf();
    if (!scroller || !wrapperEl) return;
    let left: number | undefined;
    if (paged && scroller.scrollWidth > scroller.clientWidth) {
      const offset = wrapperEl.getBoundingClientRect().left - scroller.getBoundingClientRect().left + scroller.scrollLeft;
      const [from, to] = [offset + place.left, offset + place.right];
      if (from < scroller.scrollLeft || to > scroller.scrollLeft + scroller.clientWidth) left = Math.max(0, from - scroller.clientWidth * 0.15);
    }
    // One call: a second smooth scroll would stop the first.
    if (top !== null || left !== undefined) scroller.scrollTo({ ...(top !== null ? { top: Math.max(0, top) } : {}), ...(left !== undefined ? { left } : {}), behavior: 'smooth' });
  }

  $effect(() => {
    const el = overlayEl;
    if (!el) return;
    // Not passive (as Svelte's own touch handlers are): a pinch, or a note being dragged, must not also scroll the page.
    el.addEventListener('touchstart', onTouchStart, { passive: false });
    el.addEventListener('touchmove', onPinchMove, { passive: false });
    el.addEventListener('touchend', onPinchEnd);
    el.addEventListener('touchcancel', onPinchEnd);
    return () => {
      el.removeEventListener('touchstart', onTouchStart);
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
      if (Math.hypot(p.x - press.x, p.y - press.y) > slop(event)) press.moved = true;
      const note = press.note;
      const canDrag = note && !note.isRest && overlayEl?.hasPointerCapture(event.pointerId);
      if (canDrag && (press.dragging || Math.abs(event.clientY - press.clientY) > 5)) {
        const geo = press.geo;
        if (!geo) return;
        if (!press.dragging) {
          press.dragging = true;
          app.beginGesture();
        }
        // Small music: a finger still gets room for each step.
        const ease = event.pointerType === 'mouse' ? 1 : Math.min(1, geo.spacing / 11);
        const step = stepAt(geo, note.cy + (event.clientY - press.clientY) * ease);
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
    handleTap(p.x, p.y, current.note, app.selecting || event.shiftKey);
  }

  function onPointerCancel(event: PointerEvent): void {
    if (press?.dragging) app.endGesture();
    if (press?.id === event.pointerId) press = null;
  }

  /** Sound a tapped note. */
  function sound(note: NoteGeo): void {
    const found = note.isRest ? null : locateNote(sheet, note.noteId);
    if (found) app.onAudition([midiOf(found.note, keyAt(sheet, found.measureIndex))]);
  }

  function handleTap(x: number, y: number, note: NoteGeo | null, more = false): void {
    if (reading) {
      // Reading: a tap anywhere in a bar chooses it to listen from, and playing goes on from there.
      // On a note it also sounds that note (not over the music).
      const tapped = noteAt(layout, x, y, hitRadius);
      if (tapped && !app.isPlaying) sound(tapped);
      const bar = tapped ? measureGeo(layout, tapped.staffIndex, tapped.measureIndex) : barNear(layout, x, y, 14);
      if (bar) listenFrom(bar.measureIndex);
      return;
    }
    if (more) {
      const bar = note ? null : barNear(layout, x, y, 9);
      if (note) app.run({ kind: 'extendTo', noteId: note.noteId }, { silent: true });
      else if (bar) app.run({ kind: 'extendTo', staffId: bar.staffId, measureIndex: bar.measureIndex }, { silent: true });
      return;
    }
    if (note && !(app.inputMode && note.isRest)) {
      // Sounded here, so that tapping a selected note (which unselects it) is heard too.
      sound(note);
      app.run({ kind: 'select', noteId: note.noteId, toggle: !app.inputMode }, { silent: true });
      return;
    }
    const geo = app.inputMode ? measureAt(layout, x, y) : barNear(layout, x, y, 9);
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

  const selectedNotes = $derived.by(() => {
    if (reading) return [];
    const run = app.selectedRun;
    if (run) return notesById(layout, run.groups.flat().map(note => note.id));
    return app.selectedNoteId && locateNote(sheet, app.selectedNoteId) ? notesById(layout, [app.selectedNoteId]) : [];
  });

  /** The selected bars on every selected staff. */
  const selectedBarGeos = $derived.by(() => {
    const block = reading ? null : app.selectedBars;
    if (!block) return [];
    return layout.measures.filter(geo => geo.staffIndex >= block.topStaff && geo.staffIndex <= block.bottomStaff && geo.measureIndex >= block.from && geo.measureIndex <= block.to);
  });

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
    return { x: caret.x, top: caret.top, height: caret.height, voice: app.selectedVoice };
  });

  /** While reading: the bar playback starts from, marked across all staves. */
  const startBar = $derived.by(() => {
    if (!reading || app.isPlaying) return null;
    const rows = layout.measures.filter(m => m.measureIndex === app.cursorMeasureIndex);
    if (!rows.length) return null;
    const top = Math.min(...rows.map(m => m.topLine)) - 10;
    const bottom = Math.max(...rows.map(m => m.topLine + m.spacing * 4)) + 10;
    return { x: Math.min(...rows.map(m => m.left)), width: Math.max(...rows.map(m => m.width)), top, height: bottom - top };
  });

  /** The height of the system being played, across all staves. */
  const playingSystem = $derived.by(() => {
    if (!playing.length) return null;
    const measureIndex = playing[0].measureIndex;
    const rows = layout.measures.filter(m => m.measureIndex === measureIndex);
    if (!rows.length) return null;
    const top = Math.min(...rows.map(m => m.topLine)) - 8;
    const bottom = Math.max(...rows.map(m => m.topLine + m.spacing * 4)) + 8;
    return { top, bottom };
  });

  // The sounding notes are coloured in the drawing itself, stem and all.
  $effect(() => {
    const els = playing.flatMap(note => note.els ?? []);
    for (const el of els) el.classList.add('note-sounding');
    return () => {
      for (const el of els) el.classList.remove('note-sounding');
    };
  });

  /**
   * The page follows the music, until it is scrolled by hand: then it stays where it was put (to look
   * ahead, or to choose another bar) and follows again once the line being played is back in view.
   */
  let following = true;
  let followedTop: number | null = null;
  $effect(() => {
    if (app.isPlaying) return;
    following = true;
    followedTop = null;
  });
  $effect(() => {
    const scroller = wrapperEl && scrollerOf();
    if (!scroller) return;
    const byHand = (event: Event) => { if (!(event as WheelEvent).ctrlKey) following = false; };
    const byBar = (event: PointerEvent) => { if (event.target === scroller) following = false; }; // the scroll bar
    scroller.addEventListener('wheel', onWheel, { passive: false });
    scroller.addEventListener('wheel', byHand, { passive: true });
    scroller.addEventListener('touchmove', byHand, { passive: true });
    scroller.addEventListener('pointerdown', byBar);
    return () => {
      scroller.removeEventListener('wheel', onWheel);
      scroller.removeEventListener('wheel', byHand);
      scroller.removeEventListener('touchmove', byHand);
      scroller.removeEventListener('pointerdown', byBar);
    };
  });

  // Keep the playing system in view.
  $effect(() => {
    const system = playingSystem;
    const scroller = scrollerOf();
    if (!system || !wrapperEl || !scroller) return;
    const room = scroller.clientHeight;
    const wrapperTop = wrapperEl.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    const top = wrapperTop + system.top;
    const height = system.bottom - system.top;
    const bottom = top + height;
    if (!following) {
      const seen = Math.min(bottom, scroller.scrollTop + room) - Math.max(top, scroller.scrollTop);
      if (seen < Math.min(height, room) * 0.6) return;
      following = true;
      followedTop = system.top; // seen well enough: not moved before the next line
    }
    const outside = top < scroller.scrollTop + 8 || bottom > scroller.scrollTop + room - 8;
    // A line taller than the window is brought to its top once, not at every note.
    const move = outside && followedTop !== system.top;
    followedTop = system.top;
    const xs = playing.map(note => note.cx);
    bringIntoView({ left: Math.min(...xs) - 20, right: Math.max(...xs) + 40 }, move ? top - Math.max(8, Math.min(room * 0.25, (room - height) / 2)) : null);
  });

  // Keep the selection/cursor visible after keyboard navigation.
  // Also once the score has been drawn again (another score opened, a bar added): only then is the place known.
  $effect(() => {
    app.cursor;
    cursor;
    app.marksOpen; // the panel takes room from the score
    void tick().then(scrollFocusIntoView);
  });

  function scrollFocusIntoView(): void {
    if (!wrapperEl || app.isPlaying || press?.dragging) return;
    const scroller = scrollerOf();
    if (!scroller) return;
    let top: number | null = null;
    let bottom: number | null = null;
    let sides = { left: 0, right: 0 };
    // The end that moves, when several are selected; not while pointing with a finger or the mouse at both ends.
    const end = app.cursor.rangeEndNoteId ? selectedNotes.find(note => note.noteId === app.cursor.rangeEndNoteId) : null;
    const selected = end ?? selectedNotes[0];
    if (app.cursor.barRangeEnd) return; // its end was just tapped, or follows below
    if (selected) {
      top = selected.box.top - 30;
      bottom = selected.box.top + selected.box.height + 30;
      sides = { left: selected.box.left - 20, right: selected.box.left + selected.box.width + 20 };
    } else if (cursor) {
      top = cursor.top - 20;
      bottom = cursor.top + cursor.height + 20;
      sides = { left: cursor.x - 20, right: cursor.x + 30 };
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
    let to: number | null = null;
    if (absTop < scroller.scrollTop) to = absTop < 90 ? 0 : absTop; // near the top: show the heading whole
    else if (absBottom > scroller.scrollTop + scroller.clientHeight) to = absBottom - scroller.clientHeight;
    bringIntoView(sides, to);
  }

  // Reading: a bar chosen with the arrow keys can be out of sight. (Only when it changes: the page stays where it was scrolled to.)
  let shownBar = app.cursorMeasureIndex;
  $effect(() => {
    const index = app.cursorMeasureIndex;
    const bar = startBar;
    if (!reading) shownBar = index;
    if (!bar || index === shownBar) return;
    shownBar = index;
    const scroller = scrollerOf();
    if (!wrapperEl || !scroller) return;
    const top = wrapperEl.getBoundingClientRect().top - scroller.getBoundingClientRect().top + bar.top;
    const seen = top + bar.height > 60 && top < scroller.clientHeight - 60;
    bringIntoView({ left: bar.x - 10, right: bar.x + 60 }, seen ? null : scroller.scrollTop + top - 30);
  });

  function ringStyle(note: NoteGeo): string {
    const pad = note.isRest ? 3 : 5;
    return `left:${note.box.left - pad}px;top:${note.box.top - pad}px;width:${note.box.width + pad * 2}px;height:${note.box.height + pad * 2}px;`;
  }

</script>

<div class="score-frame" bind:this={frameEl}>
<div
  class={['score-wrapper', { paged, 'input-mode': app.inputMode }]}
  bind:this={wrapperEl}
  style:width={paged ? `${paperWidth * scale}px` : undefined}
  style:height={paged && pagesHeight ? `${pagesHeight * scale}px` : undefined}
  style:transform={pinch ? `scale(${pinch.scale})` : undefined}
  style:transform-origin={pinch ? `${pinch.originX}px ${pinch.originY}px` : undefined}
>
  {#if renderError}
    <div class="score-state error">
      <strong>The score could not be drawn.</strong>
      <span>{renderError}</span>
    </div>
  {/if}
  <div
    class="score-host"
    bind:this={hostEl}
    style:width={paged ? `${paperWidth}px` : undefined}
    style:transform={paged ? `scale(${scale})` : undefined}
  ></div>

  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="score-overlay"
    bind:this={overlayEl}
    onpointerdown={onPointerDown}
    onpointermove={onPointerMove}
    onpointerup={onPointerUp}
    onpointercancel={onPointerCancel}
    onpointerleave={clearGhost}
  >
    {#if startBar}
      <div class={['start-bar', { first: app.cursorMeasureIndex === 0 }]} style={`left:${startBar.x}px;top:${startBar.top}px;width:${startBar.width}px;height:${startBar.height}px;`}><span>▶</span></div>
    {/if}
    {#each selectedBarGeos as geo (`${geo.staffIndex}:${geo.measureIndex}`)}
      <div
        class="measure-highlight"
        style={`left:${geo.left}px;top:${geo.topLine - geo.spacing}px;width:${geo.width}px;height:${geo.spacing * 6}px;`}
      ></div>
    {/each}
    {#if cursor}
      <div class={['input-cursor', { voice2: cursor.voice === 2 }]} style={`left:${cursor.x}px;top:${cursor.top}px;height:${cursor.height}px;`}>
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
      <div class={['note-ring selected', { voice2: note.voice === 2 }]} style={ringStyle(note)}></div>
    {/each}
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
</div>

<style>
  .score-frame {
    width: 100%;
  }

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

  /* Sheets of paper: engraved at their own width, magnified as a whole. */
  .score-wrapper.paged {
    margin: 0 auto;
  }

  .paged .score-host {
    overflow: visible;
    transform-origin: 0 0;
  }

  .paged .score-host > :global(div > div) {
    background: #fffdf8;
    box-shadow: 0 0 0 1px color-mix(in oklch, var(--line) 70%, transparent), 0 10px 30px rgb(60 40 10 / 0.09);
  }

  .paged .score-host > :global(div > div + div) {
    margin-top: 28px;
  }

  .score-host :global(svg) {
    display: block;
    max-width: none;
  }

  .start-bar {
    position: absolute;
    border-left: 3px solid var(--accent);
    border-radius: 3px 6px 6px 3px;
    background: color-mix(in oklch, var(--accent) 9%, transparent);
    pointer-events: none;
  }

  /* From the beginning, as usual: only the sign, no colour over the notes. */
  .start-bar.first {
    background: none;
  }

  .start-bar span {
    position: absolute;
    top: -9px;
    left: -10px;
    display: grid;
    width: 18px;
    height: 18px;
    place-items: center;
    padding-left: 2px;
    border-radius: 99px;
    background: var(--accent);
    color: white;
    font-size: 9px;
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

  /* Heads, flags and dots are filled shapes (black from the page, so without a fill of their own); stems are stroked lines. */
  .score-wrapper :global(:is(.note-sounding, .note-sounding *):not([fill='none'])) {
    fill: rgb(217 119 6);
  }

  .score-wrapper :global(:is(.note-sounding, .note-sounding *):is([stroke]:not([stroke='none']))) {
    stroke: rgb(217 119 6);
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
