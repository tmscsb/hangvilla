<script lang="ts">
  import { readChoice, readNumber, writePref } from '$lib/prefs';
  import { clampKey } from '$lib/score';
  import { flushSync, onDestroy, tick, untrack } from 'svelte';
  import { app } from '$lib/state.svelte';
  import {
    CHOIR_VOICES,
    CHOIR_VOICE_LABELS,
    CLEF_LABELS,
    KEY_SIGNATURES,
    TIME_SIGNATURES,
    timeSignatureFromKey,
    timeSignatureKey,
    timeSignatureLabel,
    barChanges,
    choirVoiceClef,
    keyAt,
    noteToMidiInKey,
    sameTime,
    timeAt,
    accidentalSymbol,
    type Accidental,
    type ChoirVoice,
    type Clef,
    type Duration,
  } from '$lib/music';
  import { ensureAudioReady, playMidi } from '$lib/audio';
  import { partForRole, staffParts, staffPartsLabel } from '$lib/parts';
  import { importSourceFile, rotatePageBlob } from '$lib/source-import';
  import {
    MIDDLE_LINE_STEP,
    barOfMark,
    firstBarOfPage,
    ledgerSteps,
    markPitch,
    markPoint,
    pickRowAtPoint,
    rowFromDrag,
    rowHandlePoints,
    rowLinePoints,
    rowTopPoints,
    bendIndexOf,
    rowLineY,
    rowStepY,
    snapPointToRow,
    sortedTraceRows,
    traceRowPlaces,
    tracedExcerpt,
    type PagePoint,
    type RowHandle,
    type TraceMark,
    type TraceRow,
  } from '$lib/trace-project';
  import { createTraceSession } from '$lib/trace-session';
  import { traceStorage } from '$lib/trace-storage';
  import OsmdStaffRenderer from '$lib/components/OsmdStaffRenderer.svelte';
  import { playPreview, stopPlayback } from '$lib/playback';
  import { changesAt, hasBarChanges } from '$lib/bar-changes';
  import { replaceStaffVoices } from '$lib/editor';
  import type { Sheet, TimeSignature } from '$lib/music';
  import Play from '@lucide/svelte/icons/play';
  import TypeIcon from '@lucide/svelte/icons/type';
  import { AI_TRACING_GUIDE, ROW_TEXT_HELP } from '$lib/trace-text';
  import { DEFAULT_DARKNESS, type PageView } from '$lib/page-enhance';
  import { detectPageBlob, enhancePageBlob } from '$lib/page-enhance-client';
  import { DETECT_LAYOUTS, detectionToRows, type DetectLayout, type PageDetection } from '$lib/page-detect';
  import { readDetection, staffFirstBars } from '$lib/page-read';
  import { changesFrom } from '$lib/score-text';
  import WandSparkles from '@lucide/svelte/icons/wand-sparkles';

  import Square from '@lucide/svelte/icons/square';
  import Camera from '@lucide/svelte/icons/camera';
  import Check from '@lucide/svelte/icons/check';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import ChevronLeft from '@lucide/svelte/icons/chevron-left';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import ChevronUp from '@lucide/svelte/icons/chevron-up';
  import EllipsisVertical from '@lucide/svelte/icons/ellipsis-vertical';
  import FileUp from '@lucide/svelte/icons/file-up';
  import Hand from '@lucide/svelte/icons/hand';
  import List from '@lucide/svelte/icons/list';
  import Maximize2 from '@lucide/svelte/icons/maximize-2';
  import Music2 from '@lucide/svelte/icons/music-2';
  import Redo2 from '@lucide/svelte/icons/redo-2';
  import ImageDown from '@lucide/svelte/icons/image-down';
  import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
  import RotateCw from '@lucide/svelte/icons/rotate-cw';
  import Rows3 from '@lucide/svelte/icons/rows-3';
  import Save from '@lucide/svelte/icons/save';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import Undo2 from '@lucide/svelte/icons/undo-2';
  import Volume2 from '@lucide/svelte/icons/volume-2';
  import X from '@lucide/svelte/icons/x';
  import ZoomIn from '@lucide/svelte/icons/zoom-in';
  import ZoomOut from '@lucide/svelte/icons/zoom-out';

  type Tool = 'hand' | 'row' | 'note';
  type Gesture =
    | { kind: 'pan'; pointerId: number; startX: number; startY: number; scrollLeft: number; scrollTop: number; moved: boolean; tapRowId: string | null }
    | { kind: 'draw-row'; pointerId: number; start: PagePoint; current: PagePoint }
    | { kind: 'move-row'; pointerId: number; rowId: string; start: PagePoint; moved: boolean }
    | { kind: 'resize-row'; pointerId: number; rowId: string; handle: RowHandle }
    | { kind: 'move-mark'; pointerId: number; markId: string; startX: number; startY: number; moved: boolean }
    | { kind: 'place-note'; pointerId: number; rowId: string }
    | { kind: 'pinch'; startDistance: number; startZoom: number; anchor: PagePoint }
    | { kind: 'blocked' };
  type Ghost = {
    rowId: string;
    x: number;
    y: number;
    staffStep: number;
    /** Pointer position in stage pixels, used to float the pitch label above the finger. */
    labelX: number;
    labelY: number;
    touch: boolean;
  };

  const DURATIONS: Array<{ value: Duration; label: string; key: string }> = [
    { value: '1', label: 'Whole note', key: '7' },
    { value: '2', label: 'Half note', key: '6' },
    { value: '4', label: 'Quarter note', key: '5' },
    { value: '8', label: 'Eighth note', key: '4' },
    { value: '16', label: 'Sixteenth note', key: '3' },
  ];
  const ACCIDENTALS: Array<{ value: Accidental; label: string; title: string }> = [
    { value: '', label: 'Key', title: 'Follow the key signature' },
    { value: '#', label: '♯', title: 'Sharp' },
    { value: 'b', label: '♭', title: 'Flat' },
    { value: 'n', label: '♮', title: 'Natural' },
  ];
  const VOICE_COLORS: Record<ChoirVoice, string> = {
    soprano: '#2563eb',
    alto: '#9333ea',
    tenor: '#d97706',
    bass: '#059669',
  };
  const ZOOM_MIN = 0.04;
  const ZOOM_MAX = 6;
  /** Phones in portrait, and phones in landscape (short + touch). */
  const PHONE_QUERY = '(max-width: 899.98px), (max-height: 520px) and (pointer: coarse)';
  const COARSE_QUERY = '(pointer: coarse)';

  // --- trace session (project, history, selection, palette, saving) --------------
  const session = createTraceSession({
    storage: traceStorage,
    parts: {
      clefFor: clefForVoice,
      staffIdFor: voice => staffForVoice(voice)?.id ?? null,
    },
    onSaveError: text => { errorMessage = text; },
  });
  let traceState = $state.raw(session.state);
  const unsubscribeSession = session.subscribe(next => { traceState = next; });

  const project = $derived(traceState.project);
  const selectedRowId = $derived(traceState.selectedRowId);
  const selectedMarkId = $derived(traceState.selectedMarkId);
  const lastPlacedId = $derived(traceState.lastPlacedId);
  const selectedVoice = $derived(traceState.palette.voice);
  const selectedDuration = $derived(traceState.palette.duration);
  const selectedAccidental = $derived(traceState.palette.accidental);
  const dotMode = $derived(traceState.palette.dot);
  const restMode = $derived(traceState.palette.rest);
  const chordMode = $derived(traceState.palette.chord);
  const loading = $derived(traceState.loading);
  const saveStatus = $derived(traceState.saveStatus);

  // --- page images ----------------------------------------------------------------
  let pageUrls = $state<Record<string, string>>({});
  let pageIndex = $state(0);

  // --- editing state --------------------------------------------------------------
  let tool = $state<Tool>('hand');

  // --- view state -----------------------------------------------------------------
  let zoom = $state(0.5);
  let fitZoom = $state(0.5);
  let fitMode = $state(true);
  let isPhone = $state(typeof window !== 'undefined' && !!window.matchMedia?.(PHONE_QUERY).matches);
  // --- bends & barlines -------------------------------------------------------------
  /** Next tap in note mode places a barline instead of a note (one-shot). */
  let barlineMode = $state(false);
  /** The bend point last grabbed on the selected row (for "Remove bend"). */
  let selectedBend = $state<{ rowId: string; index: number } | null>(null);
  let lastRowTap: { time: number; x: number; y: number; rowId: string } | null = null;
  let lastBendTap: { time: number; rowId: string; index: number } | null = null;
  /** Screen pixels between a selected bend point and its delete button (above it). */
  const BEND_DELETE_OFFSET = { touch: 38, mouse: 26 };

  function bendDeletePoint(row: TraceRow, index: number): PagePoint | null {
    const bend = row.bends?.[index];
    if (!bend || !stageHeight) return null;
    return { x: bend.x, y: bend.y - (coarse ? BEND_DELETE_OFFSET.touch : BEND_DELETE_OFFSET.mouse) / stageHeight };
  }


  function polyline(points: PagePoint[], W: number, H: number): string {
    return points.map(point => `${point.x * W},${point.y * H}`).join(' ');
  }

  /** The row's area from line `fromLine` to `toLine` as one polygon (follows bends). */
  function rowBand(row: TraceRow, fromLine: number, toLine: number, W: number, H: number): string {
    return polyline([...rowLinePoints(row, fromLine), ...rowLinePoints(row, toLine).reverse()], W, H);
  }

  function stepPoints(row: TraceRow, step: number): PagePoint[] {
    return rowLinePoints(row, 4 - step / 2);
  }

  function addBendToSelectedRow(x?: number): void {
    const row = selectedRow;
    if (!row) return;
    const index = session.addBend(row.id, x);
    if (index === null) {
      showMessage('No room for another bend point there');
      return;
    }
    selectedBend = { rowId: row.id, index };
    showMessage('Drag the new point onto the staff line');
  }

  function removeSelectedBend(): void {
    if (!selectedRow || activeBend === null) return;
    session.removeBend(selectedRow.id, activeBend);
    selectedBend = null;
  }

  function toggleBarlineMode(): void {
    barlineMode = !barlineMode;
    if (barlineMode && tool !== 'note') setTool('note');
  }

  // --- listening to what has been traced ------------------------------------------
  type PreviewScope = 'row' | 'all';
  let previewPlaying = $state<PreviewScope | null>(null);
  /** Marks whose notes are sounding right now (note ids are mark ids in a preview). */
  let soundingMarkIds = $state.raw<ReadonlySet<string>>(new Set());

  /** The traced notes as a score: the selected row alone, or every row in reading order. */
  function tracedScore(scope: PreviewScope): Sheet | null {
    const sheet = app.currentSheet;
    if (!project) return null;
    if (scope === 'row') {
      if (!selectedPlace || !targetStaff) return null;
      return tracedExcerpt(sheet, targetStaff, selectedPlace.firstBar, selectedPlace.measures);
    }
    const validStaffIds = new Set(sheet.staves.map(staff => staff.id));
    const updates = session.staffUpdates(timeOfBar, voiceForRow, validStaffIds, { keepMarkIds: true });
    const traced = new Set(project.marks.map(mark => mark.id));
    const touched = new Set(updates.map(update => update.staffId));
    const merged = replaceStaffVoices(sheet, updates).sheet;
    return {
      ...merged,
      // Only what was traced, heard once: drop untouched staves, the score's own notes on shared staves, and repeats and endings.
      staves: merged.staves
        .filter(staff => touched.has(staff.id))
        .map(staff => ({ ...staff, measures: staff.measures.map(measure => ({ id: measure.id, notes: measure.notes.filter(note => traced.has(note.id)), ...barChanges(measure) })) })),
    };
  }

  async function togglePreview(scope: PreviewScope): Promise<void> {
    if (previewPlaying) {
      const was = previewPlaying;
      stopPlayback();
      if (was === scope) return;
    }
    const score = tracedScore(scope);
    if (!score || !score.staves.some(staff => staff.measures.some(measure => measure.notes.some(note => !note.isRest)))) {
      showMessage(scope === 'row' ? 'Place some notes on this row first' : 'Place some notes first');
      return;
    }
    await playPreview(score, {
      onStart: () => { previewPlaying = scope; },
      onFrame: ids => {
        // Only repaint when the set of sounding notes actually changes.
        if (ids.length === soundingMarkIds.size && ids.every(id => soundingMarkIds.has(id))) return;
        soundingMarkIds = new Set(ids);
      },
      onStop: () => { previewPlaying = null; soundingMarkIds = new Set(); },
    });
  }

  // The picture's key and time signature are the score's: notes are read and applied with those of the bars they land on.
  const timeOfBar = (bar: number): TimeSignature => timeAt(app.currentSheet, bar);

  const CLEF_CHOICES: Array<{ clef: Clef; label: string; short: string }> = [
    { clef: 'treble', label: 'Treble', short: 'Treble' },
    { clef: 'bass', label: 'Bass', short: 'Bass' },
    { clef: 'treble8', label: 'Treble 8vb', short: '8vb' },
  ];

  function keyLabel(value: number): string {
    return KEY_SIGNATURES.find(key => key.value === value)?.label ?? String(value);
  }

  function keyShort(value: number): string {
    return value === 0 ? '♮' : value > 0 ? `${value}♯` : `${-value}♭`;
  }

  function stepKey(direction: -1 | 1): void {
    const next = clampKey(app.currentSheet.keySignature + direction);
    if (next !== app.currentSheet.keySignature) app.setKeySignature(next);
  }

  function isTime(ts: TimeSignature): boolean {
    return sameTime(ts, app.currentSheet.timeSignature);
  }

  // Dashed ledger-line guides drawn above and below every staff row (0–3 each side).
  let guideLines = $state(readGuideLines());
  const guideLineIndices = $derived([
    ...Array.from({ length: guideLines }, (_, i) => -1 - i),
    ...Array.from({ length: guideLines }, (_, i) => 5 + i),
  ]);

  function readGuideLines(): number {
    return readNumber('traceGuides', 0, 3, 2, true);
  }

  function setGuideLines(count: number): void {
    guideLines = count;
    writePref('traceGuides', count);
  }

  // Page view: the picture as stored, or an enhanced display-only copy for blurry / pencil pages.
  const PAGE_VIEWS: Array<{ view: PageView; label: string; title: string }> = [
    { view: 'original', label: 'Original', title: 'The picture as it is' },
    { view: 'clean', label: 'Clean', title: 'Even out shadows, sharpen and raise contrast' },
    { view: 'bw', label: 'B&W', title: 'Pure black and white: pencil and faded ink stand out' },
  ];
  let pageView = $state<PageView>(readPageView());
  let darkness = $state(readDarkness());
  let enhancing = $state(false);
  let enhanceError = $state('');
  /** Enhanced copies by `${pageUrl}|${view}|${darkness}` (a few kept; oldest revoked). */
  let enhancedUrls = $state<Record<string, string>>({});
  const enhanceKey = $derived(currentPageUrlForView() && pageView !== 'original' ? `${currentPageUrlForView()}|${pageView}|${darkness.toFixed(2)}` : '');
  /** The last enhanced copy shown, kept while the next one is made (only ever for the same page). */
  let lastEnhanced = $state<{ pageUrl: string; url: string } | null>(null);
  const displayUrl = $derived.by(() => {
    if (!enhanceKey) return '';
    const ready = enhancedUrls[enhanceKey];
    if (ready) return ready;
    return lastEnhanced && lastEnhanced.pageUrl === currentPageUrlForView() ? lastEnhanced.url : '';
  });

  function readPageView(): PageView {
    return readChoice<PageView>('traceView', ['original', 'clean', 'bw'], 'original');
  }

  function readDarkness(): number {
    return readNumber('traceDarkness', 0, 1, DEFAULT_DARKNESS);
  }

  function setPageView(view: PageView): void {
    pageView = view;
    enhanceError = '';
    writePref('traceView', view);
  }

  function setDarkness(value: number): void {
    darkness = Math.round(Math.min(1, Math.max(0, value)) * 20) / 20;
    writePref('traceDarkness', darkness);
  }

  let coarse = $state(typeof window !== 'undefined' && !!window.matchMedia?.(COARSE_QUERY).matches);
  let sheetOpen = $state(false);
  /** "Type notes": the selected row's notes as editable text. */
  let textPanel = $state<{ rowId: string; text: string; error: string } | null>(null);
  let textArea = $state<HTMLTextAreaElement | null>(null);
  let menuOpen = $state(false);
  let gesture = $state.raw<Gesture | null>(null);
  let ghost = $state.raw<Ghost | null>(null);
  let hoverCursor = $state('');
  let canvasEl = $state<HTMLDivElement | null>(null);
  let stageEl = $state<HTMLDivElement | null>(null);

  // --- status ---------------------------------------------------------------------
  let importing = $state(false);
  let rotating = $state(false);
  let message = $state('');
  let errorMessage = $state('');
  let messageTimer: ReturnType<typeof setTimeout> | null = null;

  // --- non-reactive bookkeeping ---------------------------------------------------
  const pointers = new Map<number, { x: number; y: number }>();

  // --- derived --------------------------------------------------------------------
  const currentPage = $derived(project?.pages[pageIndex] ?? null);
  const currentPageUrl = $derived(currentPage ? pageUrls[currentPage.id] ?? '' : '');
  function currentPageUrlForView(): string { return currentPageUrl; }

  // Make the enhanced copy of the page on screen (debounced while the darkness slider moves).
  $effect(() => {
    const key = enhanceKey;
    const source = currentPageUrl;
    const view = pageView;
    const amount = darkness;
    if (!key || view === 'original') { enhancing = false; return; }
    const cached = untrack(() => enhancedUrls[key]);
    if (cached) { lastEnhanced = { pageUrl: source, url: cached }; enhancing = false; return; }
    let cancelled = false;
    const timer = setTimeout(async () => {
      enhancing = true;
      try {
        const blob = await (await fetch(source)).blob();
        const result = await enhancePageBlob(blob, { mode: view, darkness: amount });
        if (cancelled) return;
        const url = URL.createObjectURL(result);
        const entries = Object.entries(untrack(() => enhancedUrls));
        const keep = entries.slice(-3);
        const showing = untrack(() => lastEnhanced?.url);
        for (const [, old] of entries.slice(0, -3)) if (old !== showing) URL.revokeObjectURL(old);
        enhancedUrls = { ...Object.fromEntries(keep), [key]: url };
        lastEnhanced = { pageUrl: source, url };
        enhanceError = '';
      } catch (error) {
        if (!cancelled) enhanceError = error instanceof Error ? error.message : 'Could not enhance the page';
      } finally {
        if (!cancelled) enhancing = false;
      }
    }, 180);
    return () => { cancelled = true; clearTimeout(timer); };
  });
  const pageRows = $derived(project?.rows.filter(row => row.pageId === currentPage?.id) ?? []);
  const rowsById = $derived(new Map((project?.rows ?? []).map(row => [row.id, row])));
  const pageMarks = $derived(project?.marks.filter(mark => rowsById.get(mark.rowId)?.pageId === currentPage?.id) ?? []);
  const soundingMarks = $derived(soundingMarkIds.size ? pageMarks.filter(mark => soundingMarkIds.has(mark.id)) : []);
  const orderedRows = $derived(project ? sortedTraceRows(project) : []);
  const rowNames = $derived.by(() => {
    const counts: Partial<Record<ChoirVoice, number>> = {};
    const names = new Map<string, string>();
    for (const row of orderedRows) {
      counts[row.choirVoice] = (counts[row.choirVoice] ?? 0) + 1;
      names.set(row.id, `${CHOIR_VOICE_LABELS[row.choirVoice]} ${counts[row.choirVoice]}`);
    }
    return names;
  });
  const markCounts = $derived.by(() => {
    const counts = new Map<string, number>();
    for (const mark of project?.marks ?? []) if (!mark.barline) counts.set(mark.rowId, (counts.get(mark.rowId) ?? 0) + 1);
    return counts;
  });
  /** Notes and rests traced so far (barlines are not notes). */
  const noteCount = $derived([...markCounts.values()].reduce((sum, count) => sum + count, 0));
  const selectedRow = $derived(selectedRowId ? rowsById.get(selectedRowId) ?? null : null);
  const activeBend = $derived(selectedBend && selectedRow && selectedBend.rowId === selectedRow.id && selectedRow.bends?.[selectedBend.index] ? selectedBend.index : null);
  const selectedMark = $derived(project?.marks.find(mark => mark.id === selectedMarkId) ?? null);
  /** The note the pitch / delete / listen actions apply to: the selection, else the last placed note. */
  const activeMark = $derived(selectedMark ?? project?.marks.find(mark => mark.id === lastPlacedId) ?? null);
  const activeMarkRow = $derived(activeMark ? rowsById.get(activeMark.rowId) ?? null : null);
  const pageHasRows = $derived(pageRows.length > 0);
  const targetStaff = $derived(selectedRow
    ? app.currentSheet.staves.find(staff => staff.id === selectedRow.targetStaffId) ?? null
    : null);
  /** Every row with the bars of the score it lands on; note ids are mark ids. */
  const rowPlaces = $derived(project ? traceRowPlaces(project, timeOfBar, voiceForRow, { keepMarkIds: true }) : []);
  const selectedPlace = $derived(rowPlaces.find(place => place.row.id === selectedRowId) ?? null);
  const previewMeasures = $derived(selectedPlace?.measures ?? []);
  /** The selected row as it will be in the score; without notes yet, the first bar of its staff. */
  const previewSheet = $derived(!targetStaff || !selectedPlace ? null : previewMeasures.length
    ? tracedExcerpt(app.currentSheet, targetStaff, selectedPlace.firstBar, previewMeasures)
    : tracedExcerpt(app.currentSheet, targetStaff, 0, targetStaff.measures.slice(0, 1)));
  /** Which key and time the selected row is read with, when the score changes them: "2♯, 3/4 from bar 9". */
  const rowSignatures = $derived.by(() => {
    const sheet = app.currentSheet;
    if (!selectedPlace || !hasBarChanges(sheet)) return '';
    const { firstBar, measures } = selectedPlace;
    const bars = Array.from({ length: Math.max(1, measures.length) }, (_, index) => firstBar + index);
    return bars
      .filter(bar => bar === firstBar || changesAt(sheet, 'key', bar) || changesAt(sheet, 'time', bar))
      .map(bar => `${keyShort(keyAt(sheet, bar))}, ${timeSignatureLabel(timeAt(sheet, bar))} from bar ${bar + 1}`)
      .join(' · ');
  });
  const zoomPercent = $derived(Math.round((zoom / Math.max(fitZoom, 1e-6)) * 100));
  const stageWidth = $derived(currentPage ? currentPage.width * zoom : 0);
  const stageHeight = $derived(currentPage ? currentPage.height * zoom : 0);
  /** Convert CSS pixels to page (SVG user) units at the current zoom. */
  const unit = $derived(1 / Math.max(zoom, 1e-6));
  const draftRow = $derived(gesture?.kind === 'draw-row' && currentPage
    ? rowFromDrag(gesture.start, gesture.current, {
        id: 'draft',
        pageId: currentPage.id,
        choirVoice: selectedVoice,
        clef: 'treble',
        targetStaffId: '',
      })
    : null);
  const ghostText = $derived.by(() => {
    if (!ghost) return '';
    const row = rowsById.get(ghost.rowId);
    if (!row) return '';
    const active = gesture;
    if (active?.kind === 'move-mark') {
      const moving = project?.marks.find(mark => mark.id === active.markId);
      return moving ? markLabel(row, moving) : '';
    }
    return restMode ? 'Rest' : pitchLabel(row, ghost.staffStep, selectedAccidental);
  });
  const hint = $derived(
    tool === 'row'
      ? 'Drag from the top staff line’s left end to the bottom line’s right end'
      : tool === 'note'
        ? (coarse ? 'Touch a staff, slide to the pitch, lift to place' : 'Click a staff to place a note · drag notes to fix them')
        : (coarse ? 'Drag to pan · pinch to zoom · tap a row or note' : 'Drag to pan · Ctrl+wheel to zoom · drag rows, handles and notes'),
  );

  // --- helpers --------------------------------------------------------------------
  function clamp(value: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, value));
  }

  function showMessage(text: string): void {
    message = text;
    if (messageTimer) clearTimeout(messageTimer);
    messageTimer = setTimeout(() => { message = ''; }, 3600);
  }

  function voiceColor(voice: ChoirVoice): string {
    return VOICE_COLORS[voice];
  }

  function staffForVoice(voice: ChoirVoice) {
    const part = partForRole(app.currentSheet, voice);
    return (part && app.currentSheet.staves[part.staffIndex]) ?? app.currentSheet.staves[0] ?? null;
  }

  // ── Auto-detect: a first draft of the page's rows and notes, read from the picture.
  let detectLayout = $state<DetectLayout>(readChoice<DetectLayout>('detectLayout', DETECT_LAYOUTS, 'satb-2'));
  let detecting = $state(false);
  let detectMessage = $state('');

  function chooseDetectLayout(layout: DetectLayout): void {
    detectLayout = layout;
    writePref('detectLayout', layout);
  }

  async function runAutoDetect(options: { confirmReplace?: boolean } = {}): Promise<{ rows: number; checkBars: string[] } | null> {
    const page = currentPage;
    const url = currentPageUrl;
    if (!page || !url || detecting) return null;
    const replace = pageRows.length > 0;
    if (replace && options.confirmReplace !== false && !window.confirm('Replace the rows already on this page with the detected ones? (Undo brings them back.)')) return null;
    detecting = true;
    detectMessage = '';
    try {
      const blob = await (await fetch(url)).blob();
      // The page is read with the key and time of the bars it lands on.
      const sheet = app.currentSheet;
      const firstBar = project ? firstBarOfPage(project, rowPlaces, page.id) : 0;
      const signsAt = (bar: number) => Math.abs(keyAt(sheet, firstBar + bar));
      const readBars = (found: PageDetection) => readDetection(found, {
        keySignature: keyAt(sheet, firstBar), timeSignature: timeAt(sheet, firstBar), changes: changesFrom(sheet, firstBar), layout: detectLayout,
      });
      let detection = await detectPageBlob(blob, { keyAccidentals: signsAt(0) });
      let reading = readBars(detection);
      // Staffs further down may start in another key, with more or fewer signs to skip: look again with those.
      const signs = staffFirstBars(reading, detectLayout, detection.staffs.length).map(signsAt);
      if (signs.some(count => count !== signsAt(0))) {
        detection = await detectPageBlob(blob, { keyAccidentals: signs });
        reading = readBars(detection);
      }
      const plans = detectionToRows(detection, detectLayout, clefForVoice);
      const rows = session.addDetectedRows(page.id, plans, replace);
      const notes = plans.reduce((sum, plan) => sum + plan.marks.filter(mark => !mark.barline).length, 0);
      // Bars whose beats do not add up, or with notes unusual for the voice: where to look first.
      const checkBars = [...new Set(reading.problems.map(problem => `system ${problem.system} bar ${problem.position}`))];
      detectMessage = rows.length
        ? `Found ${detection.staffs.length} staffs, ${notes} notes. ${checkBars.length ? `Check first: ${checkBars.join(', ')}.` : 'Every bar adds up.'} Rests, accidentals and ties are not read. Undo removes it.`
        : 'No staffs found. Try a straighter, sharper photo, or draw the rows by hand.';
      if (rows.length) setTool('note');
      return { rows: rows.length, checkBars };
    } catch (error) {
      detectMessage = `Could not read the page: ${error instanceof Error ? error.message : String(error)}`;
      return null;
    } finally {
      detecting = false;
    }
  }

  function clefForVoice(voice: ChoirVoice): Clef {
    return partForRole(app.currentSheet, voice)?.homeClef ?? choirVoiceClef(voice);
  }

  /** Rows for the lower part of a merged staff (e.g. alto on an S+A staff) go to voice 2. */
  function voiceForRow(row: TraceRow): 1 | 2 {
    const staffIndex = app.currentSheet.staves.findIndex(candidate => candidate.id === row.targetStaffId);
    const staff = app.currentSheet.staves[staffIndex];
    if (!staff) return 1;
    return staffParts(staff, staffIndex).find(part => part.role === row.choirVoice)?.voice ?? 1;
  }

  function staffName(staffId: string): string {
    const index = app.currentSheet.staves.findIndex(staff => staff.id === staffId);
    const staff = app.currentSheet.staves[index];
    return staff ? staffPartsLabel(staff, index) : 'Missing staff';
  }


  function pitchLabel(row: TraceRow, staffStep: number, accidental: Accidental = ''): string {
    const pitch = markPitch(row, { staffStep } as TraceMark);
    return `${pitch.noteName}${accidentalSymbol(accidental)}${pitch.octave}`;
  }

  function markLabel(row: TraceRow, mark: TraceMark): string {
    if (mark.barline) return 'Barline';
    if (mark.isRest) return 'Rest';
    return pitchLabel(row, mark.staffStep, mark.accidental);
  }

  function durationName(duration: Duration): string {
    return DURATIONS.find(item => item.value === duration)?.label ?? duration;
  }

  // --- loading / persistence ------------------------------------------------------
  function clearPageUrls(): void {
    for (const url of Object.values(pageUrls)) URL.revokeObjectURL(url);
    pageUrls = {};
  }

  function setPageUrls(blobs: Record<string, Blob>): void {
    clearPageUrls();
    pageUrls = Object.fromEntries(Object.entries(blobs).map(([pageId, blob]) => [pageId, URL.createObjectURL(blob)]));
  }

  function resetPointerState(): void {
    gesture = null;
    ghost = null;
    pointers.clear();
  }

  async function hydrate(sheetId: string): Promise<void> {
    errorMessage = '';
    message = '';
    sheetOpen = false;
    menuOpen = false;
    resetPointerState();
    // Ask the browser not to evict saved tracings (pictures live in IndexedDB) when space runs low.
    void navigator.storage?.persist?.().catch(() => false);
    const result = await session.open(sheetId);
    if (result.status === 'stale') return;
    if (result.status === 'error') {
      errorMessage = result.message;
      return;
    }
    pageIndex = 0;
    fitMode = true;
    if (result.status === 'empty') {
      clearPageUrls();
      return;
    }
    // Another sheet started opening before this continuation ran.
    if (session.state.project !== result.project) return;
    setPageUrls(result.pageBlobs);
    tool = 'hand';
    showMessage('Reference restored from this browser');
  }

  $effect(() => {
    const open = app.traceOpen;
    const sheetId = app.currentSheetId;
    if (open) untrack(() => { void hydrate(sheetId); });
  });

  async function closeWorkspace(): Promise<void> {
    cancelGesture();
    await session.close();
    sheetOpen = false;
    menuOpen = false;
    app.closeTraceImage();
  }

  onDestroy(() => {
    if (previewPlaying) stopPlayback();
    unsubscribeSession();
    session.dispose();
    clearPageUrls();
    if (messageTimer) clearTimeout(messageTimer);
  });

  // --- history --------------------------------------------------------------------
  function undo(): void {
    cancelGesture();
    session.undo();
  }

  function redo(): void {
    cancelGesture();
    session.redo();
  }

  // --- selection ------------------------------------------------------------------
  function selectRow(row: TraceRow): void {
    session.selectRow(row.id);
  }

  function selectMark(mark: TraceMark): void {
    session.selectMark(mark.id);
  }

  function clearMarkSelection(): void {
    session.clearMarkSelection();
  }

  function setTool(next: Tool): void {
    cancelGesture();
    tool = next;
    menuOpen = false;
    if (next === 'row' || next === 'note') clearMarkSelection();
    if (next === 'note' && !selectedRow && pageRows.length === 0) showMessage('Draw a staff row first, then place notes on it');
  }

  function chooseVoice(voice: ChoirVoice): void {
    session.setVoice(voice);
    if (tool !== 'row') setTool('row');
  }

  function goToPage(nextIndex: number): void {
    const activeProject = project;
    if (!activeProject) return;
    cancelGesture();
    pageIndex = clamp(nextIndex, 0, activeProject.pages.length - 1);
    const pageId = activeProject.pages[pageIndex]?.id;
    if (pageId) session.selectPage(pageId);
    if (canvasEl) canvasEl.scrollTop = 0;
  }

  // --- saving the picture itself (without rows and notes) --------------------------
  const IMAGE_EXTENSIONS: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' };

  function pictureFileName(type: string): string {
    const base = (project?.sourceName ?? 'score').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[\\/:*?"<>|]+/g, '-') || 'score';
    const page = (project?.pages.length ?? 0) > 1 && currentPage ? `-page-${currentPage.pageNumber}` : '';
    return `${base}${page}.${IMAGE_EXTENSIONS[type] ?? 'png'}`;
  }

  /** The current page's picture as stored (no rows or notes): share sheet on phones, download elsewhere. */
  async function savePicture(): Promise<void> {
    menuOpen = false;
    if (!currentPageUrl) return;
    try {
      const blob = await (await fetch(currentPageUrl)).blob();
      const file = new File([blob], pictureFileName(blob.type), { type: blob.type || 'image/png' });
      if (isPhone && navigator.canShare?.({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: file.name });
          return;
        } catch (error) {
          if (error instanceof DOMException && error.name === 'AbortError') return;
          // Sharing refused: fall back to a download.
        }
      }
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = file.name;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      showMessage(`Saved ${file.name}`);
    } catch {
      showMessage('Could not save the picture');
    }
  }

  // --- typing a row as text ------------------------------------------------------
  function openRowText(): void {
    if (!selectedRow) return;
    sheetOpen = false;
    textPanel = { rowId: selectedRow.id, text: session.rowText(selectedRow.id), error: '' };
    void tick().then(() => {
      textArea?.focus();
      textArea?.setSelectionRange(textArea.value.length, textArea.value.length);
    });
  }

  function applyRowText(): void {
    if (!textPanel) return;
    const result = session.setRowText(textPanel.rowId, textPanel.text);
    if (!result.ok) {
      textPanel = { ...textPanel, error: result.error };
      return;
    }
    const name = rowNames.get(textPanel.rowId) ?? 'the row';
    textPanel = null;
    showMessage(`${result.notes} note${result.notes === 1 ? '' : 's'} typed into ${name}`);
  }

  function onTextKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      textPanel = null;
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      applyRowText();
    }
  }

  async function copyAiGuide(): Promise<void> {
    try {
      await navigator.clipboard.writeText(AI_TRACING_GUIDE);
      showMessage('Instructions copied: paste them to your AI assistant');
    } catch {
      showMessage('Could not copy; select the text under "For AI assistants" instead');
    }
  }

  // --- a small API for browser agents (window.hangvillaTracer) ---------------------
  $effect(() => {
    if (!app.traceOpen) return;
    const pageOf = (pageNumber: number) => project?.pages.find(page => page.pageNumber === pageNumber) ?? null;
    const findRow = (rowId: string) => project?.rows.find(row => row.id === rowId) ?? null;
    const api = {
      help: () => `${AI_TRACING_GUIDE}

window.hangvillaTracer (coordinates are fractions of the page: 0..1 from the left / top edge):
  pages() → [{ pageNumber, width, height }]
  rows() → [{ id, name, pageNumber, voice, clef, x, y, width, height, tilt, notes }]
  addRow(pageNumber, topLeft {x,y} of the top staff line, bottomRight {x,y} of the bottom staff line, voice) → row id
  setNotes(rowId, text) → { ok, notes } or { ok: false, error }
  setClef(rowId, 'treble' | 'treble8' | 'bass')
  selectRow(rowId), removeRow(rowId), undo()
  autoDetect(layout?: ${DETECT_LAYOUTS.map(layout => `'${layout}'`).join(' | ')}) → { rows, checkBars }: rows and notes found in the picture
    (replacing this page's rows); start here, then fix only the checkBars and what sounds wrong.`,
      pages: () => project?.pages.map(page => ({ pageNumber: page.pageNumber, width: page.width, height: page.height })) ?? [],
      rows: () => orderedRows.map(row => ({
        id: row.id,
        name: rowNames.get(row.id) ?? '',
        pageNumber: project?.pages.find(page => page.id === row.pageId)?.pageNumber ?? 1,
        voice: row.choirVoice,
        clef: row.clef,
        x: row.x, y: row.y, width: row.width, height: row.height, tilt: row.tilt,
        notes: session.rowText(row.id),
      })),
      addRow: (pageNumber: number, topLeft: PagePoint, bottomRight: PagePoint, voice?: ChoirVoice) => {
        const page = pageOf(pageNumber);
        if (!page) return null;
        if (voice) session.setVoice(voice);
        return session.addRow(page.id, topLeft, bottomRight)?.id ?? null;
      },
      setNotes: (rowId: string, text: string) => session.setRowText(rowId, text),
      autoDetect: async (layout?: DetectLayout) => {
        if (layout) chooseDetectLayout(layout);
        return runAutoDetect({ confirmReplace: false });
      },
      setClef: (rowId: string, clef: Clef) => {
        if (!findRow(rowId)) return false;
        session.selectRow(rowId);
        session.updateSelectedRow({ clef });
        return true;
      },
      selectRow: (rowId: string) => {
        const row = findRow(rowId);
        if (row) focusRow(row);
        return !!row;
      },
      removeRow: (rowId: string) => {
        if (!findRow(rowId)) return false;
        session.selectRow(rowId);
        return session.deleteSelectedRow();
      },
      undo: () => session.undo(),
    };
    const host = window as unknown as { hangvillaTracer?: typeof api };
    host.hangvillaTracer = api;
    return () => { if (host.hangvillaTracer === api) delete host.hangvillaTracer; };
  });

  function focusRow(row: TraceRow): void {
    if (!project) return;
    const index = project.pages.findIndex(page => page.id === row.pageId);
    if (index !== pageIndex && index >= 0) goToPage(index);
    selectRow(row);
    void tick().then(() => scrollRowIntoView(row));
  }

  function scrollRowIntoView(row: TraceRow): void {
    if (!canvasEl || !stageEl) return;
    const stageRect = stageEl.getBoundingClientRect();
    const viewRect = canvasEl.getBoundingClientRect();
    const rowTop = stageRect.top + (row.y - row.height) * stageRect.height;
    const rowBottom = stageRect.top + (row.y + row.height * 2) * stageRect.height;
    if (rowTop < viewRect.top || rowBottom > viewRect.bottom) {
      canvasEl.scrollTop += rowTop - viewRect.top - 24;
    }
  }

  // --- note editing ---------------------------------------------------------------
  function addMark(row: TraceRow, x: number, staffStep: number): void {
    const mark = session.addMark(row.id, x, staffStep);
    if (mark && !mark.isRest) void audition(row, mark);
  }

  async function audition(row: TraceRow, mark: TraceMark): Promise<void> {
    if (mark.isRest || mark.barline) return;
    const pitch = markPitch(row, mark);
    await ensureAudioReady();
    playMidi(noteToMidiInKey(pitch.noteName, mark.accidental, pitch.octave, keyAt(app.currentSheet, barOfMark(rowPlaces, mark))), 0.5);
  }

  const chooseDuration = (duration: Duration) => session.chooseDuration(duration);
  const chooseAccidental = (accidental: Accidental) => session.chooseAccidental(accidental);
  const toggleDot = () => session.toggleDot();
  const toggleRest = () => session.toggleRest();
  const toggleChord = () => session.toggleChord();

  function shiftActivePitch(amount: number): void {
    const row = activeMarkRow;
    const mark = session.shiftActivePitch(amount);
    if (mark && row) void audition(row, mark);
  }

  function deleteActiveMark(): void {
    if (session.deleteActiveMark()) showMessage('Note removed');
  }

  function listenActive(): void {
    if (activeMark && activeMarkRow) void audition(activeMarkRow, activeMark);
  }

  function stepSelection(direction: 1 | -1): void {
    const next = session.stepSelection(direction);
    const row = next ? rowsById.get(next.rowId) : null;
    if (next && row) void audition(row, next);
  }

  // --- row editing ----------------------------------------------------------------
  function deleteSelectedRow(): void {
    if (session.deleteSelectedRow()) showMessage('Staff row removed');
  }

  const updateSelectedRow = (patch: Partial<TraceRow>) => session.updateSelectedRow(patch);
  const changeRowVoice = (voice: ChoirVoice) => session.changeRowVoice(voice);

  function finishDrawRow(start: PagePoint, end: PagePoint): void {
    if (!project || !currentPage) return;
    const row = session.addRow(currentPage.id, start, end);
    if (!row) {
      errorMessage = 'Add a staff to the score before tracing rows';
      return;
    }
    tool = 'note';
    showMessage(`${CHOIR_VOICE_LABELS[row.choirVoice]} row added. Fine-tune it with the hand tool, or start placing notes.`);
  }

  // --- import / rotate / apply ----------------------------------------------------
  async function handleImport(event: Event): Promise<void> {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    menuOpen = false;
    if (!file || importing) return;
    importing = true;
    errorMessage = '';
    showMessage(file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf') ? 'Rendering PDF pages…' : 'Preparing image…');
    try {
      cancelGesture();
      const imported = await importSourceFile(file);
      const next = await session.replaceSource(imported);
      if (!next) return;
      setPageUrls(Object.fromEntries(imported.pages.map(page => [page.id, page.blob])));
      pageIndex = 0;
      resetPointerState();
      tool = 'row';
      fitMode = true;
      void tick().then(fitWidth);
      showMessage(`${imported.pages.length} page${imported.pages.length === 1 ? '' : 's'} ready. Pick a voice and draw the first staff row.`);
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : 'Could not import this source';
      message = '';
    } finally {
      importing = false;
      input.value = '';
    }
  }

  async function rotateCurrentPage(direction: 1 | -1): Promise<void> {
    menuOpen = false;
    if (!project || !currentPage || rotating) return;
    if (pageHasRows) {
      showMessage('Remove this page’s rows before rotating it');
      return;
    }
    rotating = true;
    errorMessage = '';
    try {
      cancelGesture();
      const pageId = currentPage.id;
      const blob = await session.rotatePage(pageId, source => rotatePageBlob(source, direction));
      if (!blob) return;
      const previousUrl = pageUrls[pageId];
      pageUrls = { ...pageUrls, [pageId]: URL.createObjectURL(blob) };
      if (previousUrl) URL.revokeObjectURL(previousUrl);
      fitMode = true;
      void tick().then(fitWidth);
      showMessage('Page rotated');
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : 'Could not rotate the page';
    } finally {
      rotating = false;
    }
  }

  async function applyToSheet(): Promise<void> {
    if (!project) return;
    const validStaffIds = new Set(app.currentSheet.staves.map(staff => staff.id));
    const updates = session.staffUpdates(timeOfBar, voiceForRow, validStaffIds);
    if (!updates.length) {
      errorMessage = 'Place at least one note in a row assigned to a staff of this score';
      return;
    }
    const count = app.replaceStaffVoices(updates);
    await session.flushSave();
    errorMessage = '';
    showMessage(`${count} staff${count === 1 ? '' : 's'} updated in the score. Undo in the editor restores the previous notes.`);
  }

  // --- zoom -----------------------------------------------------------------------
  function canvasPadding(): number {
    return isPhone ? 10 : 28;
  }

  function computeFitZoom(): number | null {
    if (!canvasEl || !currentPage) return null;
    const available = canvasEl.clientWidth - canvasPadding() * 2;
    if (available <= 0) return null;
    return clamp(available / currentPage.width, ZOOM_MIN, ZOOM_MAX);
  }

  function fitWidth(): void {
    const next = computeFitZoom();
    if (next === null) return;
    fitZoom = next;
    zoom = next;
    fitMode = true;
  }

  /** Zoom so that `anchor` (normalized page point) ends up under the client point. */
  function setZoomAt(nextZoom: number, anchor: PagePoint, clientX: number, clientY: number): void {
    if (!canvasEl || !stageEl) return;
    fitMode = false;
    zoom = clamp(nextZoom, ZOOM_MIN, ZOOM_MAX);
    flushSync();
    const rect = stageEl.getBoundingClientRect();
    canvasEl.scrollLeft += rect.left + anchor.x * rect.width - clientX;
    canvasEl.scrollTop += rect.top + anchor.y * rect.height - clientY;
  }

  function zoomBy(factor: number): void {
    if (!canvasEl) return;
    const view = canvasEl.getBoundingClientRect();
    const cx = view.left + view.width / 2;
    const cy = view.top + view.height / 2;
    setZoomAt(zoom * factor, toPage(cx, cy), cx, cy);
  }

  function onWheel(event: WheelEvent): void {
    if (!(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
    setZoomAt(zoom * Math.exp(-delta * 0.0022), toPage(event.clientX, event.clientY), event.clientX, event.clientY);
  }

  $effect(() => {
    const element = canvasEl;
    if (!element) return;
    element.addEventListener('wheel', onWheel, { passive: false });
    const observer = new ResizeObserver(() => {
      const next = computeFitZoom();
      if (next === null) return;
      fitZoom = next;
      if (untrack(() => fitMode)) zoom = next;
    });
    observer.observe(element);
    return () => {
      element.removeEventListener('wheel', onWheel);
      observer.disconnect();
    };
  });

  // Re-fit when the page (or layout) changes while in fit mode.
  $effect(() => {
    void currentPage?.id;
    void currentPage?.width;
    void canvasEl;
    void isPhone;
    untrack(() => {
      const next = computeFitZoom();
      if (next === null) return;
      fitZoom = next;
      if (fitMode) zoom = next;
    });
  });

  $effect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const phone = window.matchMedia(PHONE_QUERY);
    const pointer = window.matchMedia(COARSE_QUERY);
    const update = () => {
      isPhone = phone.matches;
      coarse = pointer.matches;
      if (!isPhone) sheetOpen = false;
    };
    update();
    phone.addEventListener('change', update);
    pointer.addEventListener('change', update);
    return () => {
      phone.removeEventListener('change', update);
      pointer.removeEventListener('change', update);
    };
  });

  // --- canvas geometry ------------------------------------------------------------
  function toPage(clientX: number, clientY: number): PagePoint {
    if (!stageEl) return { x: 0, y: 0 };
    const rect = stageEl.getBoundingClientRect();
    return {
      x: (clientX - rect.left) / Math.max(rect.width, 1),
      y: (clientY - rect.top) / Math.max(rect.height, 1),
    };
  }

  function clampPoint(point: PagePoint): PagePoint {
    return { x: clamp(point.x, 0, 1), y: clamp(point.y, 0, 1) };
  }

  function insidePage(point: PagePoint): boolean {
    return point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1;
  }

  /** Screen-pixel offset between two normalized page points. */
  function screenDelta(a: PagePoint, b: PagePoint): { dx: number; dy: number } {
    return { dx: (a.x - b.x) * stageWidth, dy: (a.y - b.y) * stageHeight };
  }

  function isTouchLike(event: PointerEvent): boolean {
    return event.pointerType === 'touch' || event.pointerType === 'pen';
  }

  function halfStepPx(row: TraceRow): number {
    return (row.height * stageHeight) / 8;
  }

  function handleAt(point: PagePoint, radius: number): { row: TraceRow; handle: RowHandle } | null {
    const row = selectedRow;
    if (!row || row.pageId !== currentPage?.id) return null;
    let best: { row: TraceRow; handle: RowHandle } | null = null;
    let bestDistance = radius;
    for (const [handle, position] of Object.entries(rowHandlePoints(row)) as Array<[RowHandle, PagePoint]>) {
      const { dx, dy } = screenDelta(point, position);
      const distance = Math.hypot(dx, dy);
      if (distance <= bestDistance) {
        best = { row, handle };
        bestDistance = distance;
      }
    }
    return best;
  }

  /**
   * The mark under a point. `radiusY` may depend on the row so that, while
   * placing notes, a tap a step above an existing note still creates a new one.
   */
  function markAt(point: PagePoint, radiusX: number, radiusY: number | ((row: TraceRow) => number)): TraceMark | null {
    let best: TraceMark | null = null;
    let bestScore = Infinity;
    for (const mark of pageMarks) {
      const row = rowsById.get(mark.rowId);
      if (!row) continue;
      const { dx, dy } = screenDelta(point, markPoint(row, mark));
      const ry = typeof radiusY === 'number' ? radiusY : radiusY(row);
      if (Math.abs(dx) > radiusX || Math.abs(dy) > ry) continue;
      const score = (dx / radiusX) ** 2 + (dy / ry) ** 2;
      if (score < bestScore) {
        best = mark;
        bestScore = score;
      }
    }
    return best;
  }

  function makeGhost(row: TraceRow, point: PagePoint, event: PointerEvent): Ghost {
    const snapped = snapPointToRow(row, point.x, point.y);
    const staffStep = restMode ? MIDDLE_LINE_STEP : snapped.staffStep;
    const rect = stageEl?.getBoundingClientRect();
    return {
      rowId: row.id,
      x: snapped.x,
      y: rowStepY(row, snapped.x, staffStep),
      staffStep,
      labelX: rect ? event.clientX - rect.left : snapped.x * stageWidth,
      labelY: rect ? event.clientY - rect.top : snapped.y * stageHeight,
      touch: isTouchLike(event),
    };
  }

  // --- pointer gestures -----------------------------------------------------------
  function capture(pointerId: number): void {
    try {
      canvasEl?.setPointerCapture(pointerId);
    } catch {
      // The pointer may already be gone.
    }
  }

  function release(pointerId: number): void {
    try {
      if (canvasEl?.hasPointerCapture(pointerId)) canvasEl.releasePointerCapture(pointerId);
    } catch {
      // ignore
    }
  }

  /** Abort the one-finger action in progress and undo its live preview. */
  function cancelGesture(): void {
    session.cancelGesture();
    gesture = null;
    ghost = null;
  }

  function startPan(event: PointerEvent, tapRowId: string | null = null): void {
    gesture = {
      kind: 'pan',
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      scrollLeft: canvasEl?.scrollLeft ?? 0,
      scrollTop: canvasEl?.scrollTop ?? 0,
      moved: false,
      tapRowId,
    };
  }

  function startPinch(): void {
    const [a, b] = [...pointers.values()];
    if (!a || !b) return;
    const cx = (a.x + b.x) / 2;
    const cy = (a.y + b.y) / 2;
    gesture = {
      kind: 'pinch',
      startDistance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      startZoom: zoom,
      anchor: toPage(cx, cy),
    };
  }

  function onCanvasPointerDown(event: PointerEvent): void {
    if (!project || !currentPage || !canvasEl) return;
    if (event.pointerType === 'mouse' && event.button !== 0 && event.button !== 1) return;
    // Let native scrollbars work.
    if (event.target === canvasEl && (event.offsetX > canvasEl.clientWidth || event.offsetY > canvasEl.clientHeight)) return;
    menuOpen = false;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    capture(event.pointerId);
    event.preventDefault();

    if (pointers.size >= 2) {
      cancelGesture();
      if (pointers.size === 2) startPinch();
      else gesture = { kind: 'blocked' };
      return;
    }

    if (event.button === 1) {
      startPan(event);
      return;
    }

    const point = toPage(event.clientX, event.clientY);
    const touch = isTouchLike(event);
    const radius = touch ? 22 : 11;

    if (tool !== 'note') {
      // The × above the selected bend point removes it.
      const deleteAt = selectedRow && activeBend !== null ? bendDeletePoint(selectedRow, activeBend) : null;
      if (deleteAt) {
        const { dx, dy } = screenDelta(point, deleteAt);
        if (Math.hypot(dx, dy) <= (touch ? 20 : 11)) {
          event.preventDefault();
          removeSelectedBend();
          return;
        }
      }
      const hit = handleAt(point, radius);
      if (hit) {
        const bend = bendIndexOf(hit.handle);
        // Double tap / double click on a bend point removes it.
        const now = performance.now();
        if (bend !== null && lastBendTap && lastBendTap.rowId === hit.row.id && lastBendTap.index === bend && now - lastBendTap.time < 350) {
          lastBendTap = null;
          selectedBend = { rowId: hit.row.id, index: bend };
          removeSelectedBend();
          return;
        }
        lastBendTap = bend === null ? null : { time: now, rowId: hit.row.id, index: bend };
        session.beginGesture();
        gesture = { kind: 'resize-row', pointerId: event.pointerId, rowId: hit.row.id, handle: hit.handle };
        selectedBend = bend === null ? null : { rowId: hit.row.id, index: bend };
        return;
      }
    }

    if (tool !== 'row') {
      const radiusY = tool === 'note'
        ? (row: TraceRow) => Math.max(touch ? 9 : 6, halfStepPx(row) * 1.1)
        : radius;
      const mark = markAt(point, radius, radiusY);
      if (mark) {
        selectMark(mark);
        session.beginGesture();
        gesture = { kind: 'move-mark', pointerId: event.pointerId, markId: mark.id, startX: event.clientX, startY: event.clientY, moved: false };
        return;
      }
    }

    if (tool === 'row') {
      if (insidePage(point)) {
        const start = clampPoint(point);
        gesture = { kind: 'draw-row', pointerId: event.pointerId, start, current: start };
      } else {
        startPan(event);
      }
      return;
    }

    if (tool === 'note') {
      const row = pickRowAtPoint(pageRows, point.x, point.y, 1);
      if (row) {
        if (selectedRowId !== row.id) selectRow(row);
        clearMarkSelection();
        gesture = { kind: 'place-note', pointerId: event.pointerId, rowId: row.id };
        ghost = makeGhost(row, point, event);
      } else {
        startPan(event, null);
      }
      return;
    }

    // Hand tool.
    const row = pickRowAtPoint(pageRows, point.x, point.y, 0.25);
    // A mouse can grab any row; on touch a row must be selected first so
    // one-finger panning stays possible over a page full of rows.
    if (row && (!touch || row.id === selectedRowId)) {
      // Double tap / double click on a selected row: add a bend point there.
      const now = performance.now();
      const doubleTap = lastRowTap && lastRowTap.rowId === row.id && now - lastRowTap.time < 350
        && Math.hypot(event.clientX - lastRowTap.x, event.clientY - lastRowTap.y) < (touch ? 24 : 10);
      lastRowTap = doubleTap ? null : { time: now, x: event.clientX, y: event.clientY, rowId: row.id };
      if (doubleTap && row.id === selectedRowId) {
        addBendToSelectedRow(point.x);
        return;
      }
      if (row.id !== selectedRowId) selectedBend = null;
      selectRow(row);
      clearMarkSelection();
      session.beginGesture();
      gesture = { kind: 'move-row', pointerId: event.pointerId, rowId: row.id, start: point, moved: false };
      return;
    }
    startPan(event, row?.id ?? null);
  }

  function onCanvasPointerMove(event: PointerEvent): void {
    if (!project) return;
    if (!pointers.has(event.pointerId)) {
      updateHover(event);
      return;
    }
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const active = gesture;
    if (!active || active.kind === 'blocked') return;

    if (active.kind === 'pinch') {
      if (pointers.size < 2) return;
      const [a, b] = [...pointers.values()];
      const distance = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      setZoomAt(active.startZoom * (distance / active.startDistance), active.anchor, (a.x + b.x) / 2, (a.y + b.y) / 2);
      return;
    }
    if (active.pointerId !== event.pointerId) return;
    event.preventDefault();

    if (active.kind === 'pan') {
      const dx = event.clientX - active.startX;
      const dy = event.clientY - active.startY;
      if (!active.moved && Math.hypot(dx, dy) > 4) active.moved = true;
      if (canvasEl) {
        canvasEl.scrollLeft = active.scrollLeft - dx;
        canvasEl.scrollTop = active.scrollTop - dy;
      }
      return;
    }

    const point = toPage(event.clientX, event.clientY);

    if (active.kind === 'draw-row') {
      gesture = { ...active, current: clampPoint(point) };
      return;
    }

    if (active.kind === 'move-row') {
      const dx = point.x - active.start.x;
      const dy = point.y - active.start.y;
      if (!active.moved) {
        const { dx: sx, dy: sy } = screenDelta(point, active.start);
        if (Math.hypot(sx, sy) < 4) return;
        active.moved = true;
      }
      session.dragRow(active.rowId, dx, dy);
      return;
    }

    if (active.kind === 'resize-row') {
      session.dragRowHandle(active.rowId, active.handle, clampPoint(point));
      return;
    }

    if (active.kind === 'move-mark') {
      if (!active.moved) {
        if (Math.hypot(event.clientX - active.startX, event.clientY - active.startY) < (isTouchLike(event) ? 8 : 4)) return;
        active.moved = true;
      }
      const moved = session.dragMark(active.markId, point);
      const row = moved ? rowsById.get(moved.rowId) : null;
      if (!moved || !row) return;
      ghost = { ...makeGhost(row, point, event), staffStep: moved.staffStep, y: moved.y };
      return;
    }

    if (active.kind === 'place-note') {
      const row = rowsById.get(active.rowId);
      if (row) ghost = makeGhost(row, point, event);
    }
  }

  function onCanvasPointerUp(event: PointerEvent): void {
    const known = pointers.delete(event.pointerId);
    release(event.pointerId);
    if (!known) return;
    const active = gesture;
    if (!active) return;

    if (active.kind === 'pinch' || active.kind === 'blocked') {
      gesture = pointers.size ? { kind: 'blocked' } : null;
      return;
    }
    if (active.pointerId !== event.pointerId) return;
    gesture = null;

    if (active.kind === 'pan') {
      if (active.moved) return;
      // A tap.
      if (tool === 'hand') {
        const row = active.tapRowId ? rowsById.get(active.tapRowId) : null;
        if (row) selectRow(row);
        else session.deselect();
      } else if (tool === 'note') {
        showMessage(pageRows.length ? 'Tap on (or just above / below) a staff row to place a note' : 'Draw a staff row first');
      }
      return;
    }

    if (active.kind === 'draw-row') {
      const { dx, dy } = screenDelta(active.current, active.start);
      if (Math.abs(dx) < 24 || Math.abs(dy) < 6) {
        // Too small to be a staff: treat as a tap that selects a row.
        const row = pickRowAtPoint(pageRows, active.start.x, active.start.y, 0.5);
        if (row) selectRow(row);
        else showMessage('Drag from the top line’s left end to the bottom line’s right end');
        return;
      }
      finishDrawRow(active.start, active.current);
      return;
    }

    if (active.kind === 'move-row' || active.kind === 'resize-row') {
      session.endGesture();
      return;
    }

    if (active.kind === 'move-mark') {
      ghost = null;
      const mark = project?.marks.find(candidate => candidate.id === active.markId);
      const row = mark ? rowsById.get(mark.rowId) : null;
      session.endGesture();
      if (mark && row) void audition(row, mark);
      return;
    }

    if (active.kind === 'place-note') {
      const placed = ghost;
      ghost = null;
      const row = rowsById.get(active.rowId);
      if (placed && row && barlineMode) {
        session.addBarline(row.id, placed.x);
        barlineMode = false;
      } else if (placed && row) addMark(row, placed.x, placed.staffStep);
    }
  }

  function onCanvasPointerCancel(event: PointerEvent): void {
    pointers.delete(event.pointerId);
    release(event.pointerId);
    const active = gesture;
    if (!active) return;
    if (active.kind === 'pinch' || active.kind === 'blocked') {
      gesture = pointers.size ? { kind: 'blocked' } : null;
      return;
    }
    if (active.pointerId === event.pointerId) cancelGesture();
  }

  function updateHover(event: PointerEvent): void {
    if (event.pointerType !== 'mouse' || gesture || !project || !currentPage) return;
    const point = toPage(event.clientX, event.clientY);
    if (tool !== 'note' && handleAt(point, 11)) {
      hoverCursor = 'crosshair';
      return;
    }
    if (tool !== 'row' && markAt(point, 11, 11)) {
      hoverCursor = 'grab';
      ghost = null;
      return;
    }
    if (tool === 'note') {
      const row = pickRowAtPoint(pageRows, point.x, point.y, 1);
      ghost = row ? makeGhost(row, point, event) : null;
      hoverCursor = row ? 'none' : '';
      return;
    }
    if (tool === 'hand') {
      hoverCursor = pickRowAtPoint(pageRows, point.x, point.y, 0.25) ? 'move' : '';
      return;
    }
    hoverCursor = '';
  }

  function onCanvasPointerLeave(event: PointerEvent): void {
    if (event.pointerType === 'mouse' && !gesture) {
      ghost = null;
      hoverCursor = '';
    }
  }

  // --- keyboard -------------------------------------------------------------------
  $effect(() => {
    if (!app.traceOpen) return;
    function onKeydown(event: KeyboardEvent): void {
      const element = event.target as HTMLElement | null;
      const tag = element?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || element?.isContentEditable) return;
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key;
      let handled = true;

      if (mod && key.toLowerCase() === 'z') {
        if (event.shiftKey) redo();
        else undo();
      } else if (mod && key.toLowerCase() === 'y') {
        redo();
      } else if (mod || event.altKey) {
        handled = false;
      } else if (key === 'Escape') {
        if (gesture) cancelGesture();
        else if (menuOpen) menuOpen = false;
        else if (sheetOpen) sheetOpen = false;
        else if (selectedMarkId) clearMarkSelection();
        else if (tool !== 'hand') tool = 'hand';
        else void closeWorkspace();
      } else if (!project) {
        handled = false;
      } else if (key === 'Delete' || key === 'Backspace') {
        if (tool !== 'note' && activeBend !== null) removeSelectedBend();
        else if (activeMark) deleteActiveMark();
        else if (selectedRowId) deleteSelectedRow();
      } else if (key === 'ArrowUp' || key === 'ArrowDown') {
        shiftActivePitch((key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 7 : 1));
      } else if (key === 'ArrowLeft' || key === 'ArrowRight') {
        stepSelection(key === 'ArrowRight' ? 1 : -1);
      } else if (key === 'h' || key === 'v') {
        setTool('hand');
      } else if (key === 'r') {
        setTool('row');
      } else if (key === 'n') {
        setTool('note');
      } else if (key === 'f') {
        fitWidth();
      } else if (key === '.') {
        toggleDot();
      } else if (key === '0') {
        toggleRest();
      } else if (key === 'c') {
        toggleChord();
      } else if (key === 'b') {
        toggleBarlineMode();
      } else if (key === 't' && selectedRow) {
        openRowText();
      } else if (DURATIONS.some(item => item.key === key)) {
        chooseDuration(DURATIONS.find(item => item.key === key)!.value);
      } else if (key === 'p') {
        listenActive();
      } else {
        handled = false;
      }

      if (handled) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
    document.addEventListener('keydown', onKeydown, { capture: true });
    return () => document.removeEventListener('keydown', onKeydown, { capture: true });
  });
</script>

<!-- ========================================================================== -->
<!-- Snippets                                                                   -->
<!-- ========================================================================== -->

{#snippet durationIcon(duration: Duration)}
  <svg class="dur-icon" viewBox="0 0 20 26" aria-hidden="true">
    <ellipse
      cx="8" cy="20" rx="5.2" ry="3.7"
      transform="rotate(-20 8 20)"
      fill={duration === '1' || duration === '2' ? 'none' : 'currentColor'}
      stroke="currentColor" stroke-width="1.8"
    />
    {#if duration !== '1'}<line x1="12.8" y1="19" x2="12.8" y2="3" stroke="currentColor" stroke-width="1.8" />{/if}
    {#if duration === '8' || duration === '16'}<path d="M12.8 3 q5.5 3.5 3.8 9" fill="none" stroke="currentColor" stroke-width="1.8" />{/if}
    {#if duration === '16'}<path d="M12.8 7.5 q5.5 3.5 3.8 9" fill="none" stroke="currentColor" stroke-width="1.8" />{/if}
  </svg>
{/snippet}

{#snippet restIcon()}
  <svg class="dur-icon" viewBox="0 0 20 26" aria-hidden="true">
    <path d="M8 3 l5 6 l-4 4.5 l5 6 q-5 -2 -4.5 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
  </svg>
{/snippet}

{#snippet keyStepper(compact: boolean)}
  <div class={['key-stepper', { compact }]} role="group" aria-label="Key signature">
    <button type="button" class="chip" onclick={() => stepKey(-1)} disabled={app.currentSheet.keySignature <= -7} aria-label="One more flat (or one less sharp)">♭</button>
    <span class="key-value" title={keyLabel(app.currentSheet.keySignature)}>{compact ? keyShort(app.currentSheet.keySignature) : keyLabel(app.currentSheet.keySignature)}</span>
    <button type="button" class="chip" onclick={() => stepKey(1)} disabled={app.currentSheet.keySignature >= 7} aria-label="One more sharp (or one less flat)">♯</button>
  </div>
{/snippet}

{#snippet timeChips()}
  <div class="chip-group time-chips" role="group" aria-label="Time signature">
    {#each TIME_SIGNATURES as ts (timeSignatureKey(ts))}
      <button type="button" class={['chip text-chip', { active: isTime(ts) }]} aria-pressed={isTime(ts)} onclick={() => app.setTimeSignature(ts)}>{timeSignatureLabel(ts)}</button>
    {/each}
  </div>
{/snippet}

{#snippet timeSelect()}
  <select class="time-select" aria-label="Time signature" value={timeSignatureKey(app.currentSheet.timeSignature)} onchange={(event) => app.setTimeSignature(timeSignatureFromKey(event.currentTarget.value))}>
    {#each TIME_SIGNATURES as ts (timeSignatureKey(ts))}
      <option value={timeSignatureKey(ts)}>{timeSignatureLabel(ts)}</option>
    {/each}
  </select>
{/snippet}

{#snippet clefChips(compact: boolean)}
  {#if selectedRow}
    <div class="chip-group clef-chips" role="group" aria-label={`Clef of ${rowNames.get(selectedRow.id) ?? 'the row'} in the picture`}>
      {#if !compact}<span class="guide-label">Clef</span>{/if}
      {#each CLEF_CHOICES as choice (choice.clef)}
        <button
          type="button"
          class={['chip text-chip', { active: selectedRow.clef === choice.clef }]}
          aria-pressed={selectedRow.clef === choice.clef}
          title={`${choice.label} clef`}
          onclick={() => updateSelectedRow({ clef: choice.clef })}
        >{compact ? choice.short : choice.label}</button>
      {/each}
    </div>
  {/if}
{/snippet}

{#snippet musicSettings()}
  <div class="music-settings">
    <div class="control-label">Key (sharps / flats)</div>
    {@render keyStepper(false)}
    <div class="control-label">Time</div>
    {@render timeChips()}
    {#if rowSignatures}
      <p class="muted-text">This row is read with {rowSignatures}. The choices above are what the score opens with; to change another bar, select it in the editor and open Marks.</p>
    {/if}
  </div>
{/snippet}

{#snippet signaturesHint()}
  {#if rowSignatures}
    <span class="sep"></span>
    <span class="dock-hint signatures-hint">Row: {rowSignatures}</span>
  {/if}
{/snippet}

{#snippet autoDetect()}
  <div class="auto-detect">
    <button type="button" class="button full-button button-primary" disabled={detecting || !currentPageUrl} onclick={() => runAutoDetect()}>
      <WandSparkles size={15} /> {detecting ? 'Reading the page…' : 'Auto-detect this page'}
    </button>
    <div class="chip-row" role="group" aria-label="How the voices sit on the staffs">
      <button type="button" class={['chip', { active: detectLayout === 'satb-2' }]} onclick={() => chooseDetectLayout('satb-2')} title="Soprano + alto on the upper staff, tenor + bass on the lower">Hymn: S+A / T+B</button>
      <button type="button" class={['chip', { active: detectLayout === 'sa-t-b' }]} onclick={() => chooseDetectLayout('sa-t-b')} title="Three staffs: soprano + alto, then tenor, then bass">S+A / T / B</button>
      <button type="button" class={['chip', { active: detectLayout === 's-a-tb' }]} onclick={() => chooseDetectLayout('s-a-tb')} title="Three staffs: soprano, then alto, then tenor + bass">S / A / T+B</button>
      <button type="button" class={['chip', { active: detectLayout === 's-a-b' }]} onclick={() => chooseDetectLayout('s-a-b')} title="Three voices, each on its own staff: soprano, alto, bass">S / A / B</button>
      <button type="button" class={['chip', { active: detectLayout === 'one-per-staff' }]} onclick={() => chooseDetectLayout('one-per-staff')} title="Each staff is one voice: soprano, alto, tenor, bass, then again">One voice per staff</button>
      <button type="button" class={['chip', { active: detectLayout === 'melody' }]} onclick={() => chooseDetectLayout('melody')} title="Only a melody: every staff goes on where the one above ended">Melody only</button>
    </div>
    {#if detectMessage}<p class="detect-message">{detectMessage}</p>{/if}
  </div>
{/snippet}

{#snippet pageViewControls()}
  <div class="page-view" role="group" aria-label="Page view">
    <div class="chip-group">
      <span class="guide-label">View</span>
      {#each PAGE_VIEWS as item (item.view)}
        <button type="button" class={['chip text-chip', { active: pageView === item.view }]} aria-pressed={pageView === item.view} title={item.title} onclick={() => setPageView(item.view)}>{item.label}</button>
      {/each}
      {#if enhancing}<span class="enhance-status" aria-live="polite">Enhancing…</span>{/if}
    </div>
    {#if pageView !== 'original'}
      <label class="darkness">
        <span class="guide-label">Lighter</span>
        <input type="range" min="0" max="1" step="0.05" value={darkness} oninput={(event) => setDarkness(Number(event.currentTarget.value))} aria-label="How dark faint strokes are drawn" />
        <span class="guide-label">Darker</span>
      </label>
    {/if}
    {#if enhanceError}<p class="enhance-error">{enhanceError}</p>{/if}
  </div>
{/snippet}

{#snippet guideChips(compact: boolean)}
  {#if compact}
    <button
      type="button"
      class="chip text-chip"
      title="Dashed ledger lines above and below each row (tap to change)"
      aria-label={`Extra lines: ${guideLines}. Tap to change`}
      onclick={() => setGuideLines((guideLines + 1) % 4)}
    >Lines ±{guideLines}</button>
  {:else}
  <div class="chip-group guide-chips" role="group" aria-label="Dashed ledger lines above and below each row">
    <span class="guide-label">Extra lines</span>
    {#each [0, 1, 2, 3] as count}
      <button
        type="button"
        class={['chip', { active: guideLines === count }]}
        aria-pressed={guideLines === count}
        title={count ? `${count} dashed ledger line${count > 1 ? 's' : ''} above and below each row` : 'No extra lines'}
        onclick={() => setGuideLines(count)}
      >{count}</button>
    {/each}
  </div>
  {/if}
{/snippet}

{#snippet voiceChips(compact: boolean)}
  <div class={['voice-chips', { compact }]} role="group" aria-label="Voice for new rows">
    {#each CHOIR_VOICES as voice}
      <button
        type="button"
        class={['chip voice-chip', { active: selectedVoice === voice }]}
        style={`--voice-color:${voiceColor(voice)}`}
        aria-pressed={selectedVoice === voice}
        title={CHOIR_VOICE_LABELS[voice]}
        onclick={() => chooseVoice(voice)}
      >{compact ? CHOIR_VOICE_LABELS[voice][0] : CHOIR_VOICE_LABELS[voice]}</button>
    {/each}
  </div>
{/snippet}

{#snippet durationChips()}
  <div class="chip-group" role="group" aria-label="Duration">
    {#each DURATIONS as duration}
      <button
        type="button"
        class={['chip icon-chip', { active: selectedDuration === duration.value }]}
        aria-pressed={selectedDuration === duration.value}
        aria-label={duration.label}
        title={`${duration.label} (${duration.key})`}
        onclick={() => chooseDuration(duration.value)}
      >{@render durationIcon(duration.value)}</button>
    {/each}
  </div>
{/snippet}

{#snippet modifierChips()}
  <div class="chip-group" role="group" aria-label="Note modifiers">
    <button type="button" class={['chip', { active: dotMode }]} aria-pressed={dotMode} title="Dotted (.)" onclick={toggleDot}>
      <span class="dot-glyph" aria-hidden="true">♩.</span><span class="sr-only">Dotted</span>
    </button>
    <button type="button" class={['chip text-chip rest-chip', { active: restMode }]} aria-pressed={restMode} aria-label="Rest" title="Rest / pause (0)" onclick={toggleRest}>{@render restIcon()}<span>Rest</span></button>
    {#if !isPhone}{@render barChip()}{/if}
    <button type="button" class={['chip text-chip', { active: chordMode }]} aria-pressed={chordMode} title="Add to the previous note as a chord (c)" onclick={toggleChord}>Chord</button>
  </div>
{/snippet}

{#snippet barChip()}
  <button type="button" class={['chip text-chip', { active: barlineMode }]} aria-pressed={barlineMode} title="Tap the picture once to place a barline (b)" onclick={toggleBarlineMode}><span class="bar-glyph" aria-hidden="true">|</span>Bar</button>
{/snippet}

{#snippet accidentalChips()}
  <div class="chip-group" role="group" aria-label="Accidental">
    {#each ACCIDENTALS as accidental}
      <button
        type="button"
        class={['chip', { 'text-chip': accidental.value === '', active: selectedAccidental === accidental.value }]}
        aria-pressed={selectedAccidental === accidental.value}
        title={accidental.title}
        onclick={() => chooseAccidental(accidental.value)}
      >{accidental.label}</button>
    {/each}
  </div>
{/snippet}

{#snippet markActions()}
  <div class="chip-group" role="group" aria-label="Selected note">
    <span class={['mark-pill', { last: !selectedMark }]}>
      {#if activeMark && activeMarkRow}
        <small>{selectedMark ? 'Selected' : 'Last'}</small>{markLabel(activeMarkRow, activeMark)}
      {/if}
    </span>
    <button type="button" class="chip" aria-label="Pitch up" title="Pitch up (↑)" onclick={() => shiftActivePitch(1)} disabled={!activeMark || activeMark.isRest || !!activeMark.barline}><ChevronUp size={18} /></button>
    <button type="button" class="chip" aria-label="Pitch down" title="Pitch down (↓)" onclick={() => shiftActivePitch(-1)} disabled={!activeMark || activeMark.isRest || !!activeMark.barline}><ChevronDown size={18} /></button>
    <button type="button" class="chip" aria-label="Listen" title="Listen (p)" onclick={listenActive} disabled={!activeMark || activeMark.isRest || !!activeMark.barline}><Volume2 size={17} /></button>
    <button type="button" class="chip danger-chip" aria-label={activeMark?.barline ? 'Delete barline' : 'Delete note'} title="Delete (Del)" onclick={deleteActiveMark} disabled={!activeMark}><Trash2 size={17} /></button>
  </div>
{/snippet}

{#snippet toolButtons(showLabels: boolean)}
  <div class="tool-switch" role="group" aria-label="Canvas tool">
    <button type="button" class={{ active: tool === 'hand' }} aria-pressed={tool === 'hand'} title="Hand: pan, select and adjust (H)" onclick={() => setTool('hand')}>
      <Hand size={17} />{#if showLabels}<span>Hand</span>{/if}
    </button>
    <button type="button" class={{ active: tool === 'row' }} aria-pressed={tool === 'row'} title="Draw a staff row (R)" onclick={() => setTool('row')}>
      <Rows3 size={17} />{#if showLabels}<span>Row</span>{/if}
    </button>
    <button type="button" class={{ active: tool === 'note' }} aria-pressed={tool === 'note'} title="Place notes (N)" onclick={() => setTool('note')}>
      <Music2 size={17} />{#if showLabels}<span>Note</span>{/if}
    </button>
  </div>
{/snippet}

{#snippet rowList()}
  {#if orderedRows.length}
    <div class="row-list">
      {#each orderedRows as row (row.id)}
        {const page = $derived(project?.pages.find(candidate => candidate.id === row.pageId))}
        <button
          type="button"
          class={{ active: row.id === selectedRowId }}
          style={`--voice-color:${voiceColor(row.choirVoice)}`}
          onclick={() => focusRow(row)}
        >
          <span class="voice-dot"></span>
          <span class="row-name">{rowNames.get(row.id)}</span>
          {#if (project?.pages.length ?? 0) > 1}<small>p.{page?.pageNumber}</small>{/if}
          <small>{markCounts.get(row.id) ?? 0} ♪</small>
        </button>
      {/each}
    </div>
  {:else}
    <p class="muted-text">No rows yet. Choose a voice, then drag over a staff: from the top line’s left end to the bottom line’s right end.</p>
  {/if}
{/snippet}

{#snippet rowSettings()}
  {#if selectedRow}
    <div class="row-settings">
      <label>Voice
        <select value={selectedRow.choirVoice} onchange={(event) => changeRowVoice(event.currentTarget.value as ChoirVoice)}>
          {#each CHOIR_VOICES as voice}
            <option value={voice}>{CHOIR_VOICE_LABELS[voice]}</option>
          {/each}
        </select>
      </label>
      <label>Destination
        <select value={selectedRow.targetStaffId} onchange={(event) => updateSelectedRow({ targetStaffId: event.currentTarget.value })}>
          {#if !app.currentSheet.staves.some(staff => staff.id === selectedRow.targetStaffId)}
            <option value={selectedRow.targetStaffId} disabled>Missing staff</option>
          {/if}
          {#each app.currentSheet.staves as staff (staff.id)}
            <option value={staff.id}>{staffName(staff.id)}</option>
          {/each}
        </select>
      </label>
      <div class="row-clef">{@render clefChips(false)}</div>
      <button type="button" class="button button-secondary type-notes" onclick={openRowText} title="Type this row's notes as text (T)"><TypeIcon size={15} /> Type notes</button>
      <div class="row-bends">
        <span class="guide-label">Bends {selectedRow.bends?.length ? `(${selectedRow.bends.length})` : ''}</span>
        <button type="button" class="chip text-chip" onclick={() => addBendToSelectedRow()} title="Add a bend point (or double-click the row), then drag it onto the curved staff line">+ Bend point</button>
        <button type="button" class="chip text-chip" onclick={removeSelectedBend} disabled={activeBend === null} title="Remove the selected bend point (or double-click it, or press Delete)">Remove bend</button>
      </div>
      <button type="button" class="danger-link" onclick={deleteSelectedRow}><Trash2 size={14} /> Remove row</button>
    </div>
  {/if}
{/snippet}

{#snippet preview()}
  {#if previewSheet && selectedRow}
    <section class="preview-card">
      <div class="preview-heading">
        <strong>{rowNames.get(selectedRow.id)} preview</strong>
        <span>{previewMeasures.length} measure{previewMeasures.length === 1 ? '' : 's'}</span>
        <button type="button" class={['chip text-chip play-chip', { active: previewPlaying === 'row' }]} onclick={() => togglePreview('row')} disabled={!previewMeasures.length} aria-label={previewPlaying === 'row' ? 'Stop' : 'Play this row'}>
          {#if previewPlaying === 'row'}<Square size={13} fill="currentColor" /> Stop{:else}<Play size={13} fill="currentColor" /> Play row{/if}
        </button>
      </div>
      <div class="preview-scroll">
        {#key selectedRow.id}
          <OsmdStaffRenderer staff={previewSheet.staves[0]} sheet={previewSheet} />
        {/key}
      </div>
    </section>
  {/if}
{/snippet}

{#snippet applyBlock()}
  <div class="apply-block">
    <button type="button" class="button button-secondary full-button listen-button" onclick={() => togglePreview('all')} disabled={!noteCount}>
      {#if previewPlaying === 'all'}<Square size={15} fill="currentColor" /> Stop{:else}<Play size={15} fill="currentColor" /> Listen to everything traced{/if}
    </button>
    <button type="button" class="button button-primary full-button apply-button" onclick={applyToSheet} disabled={!noteCount}>
      <Check size={16} /> Apply to score
    </button>
    <p>Replaces the notes of each destination staff with the traced rows, in reading order. Undo in the editor brings the old notes back.</p>
  </div>
{/snippet}

{#snippet fileInputs(primary: boolean)}
  <label class={['button', { 'button-primary': primary, 'button-secondary': !primary, disabled: importing }]}>
    <FileUp size={16} /> {importing ? 'Preparing…' : project ? 'Replace source' : 'Choose image or PDF'}
    <input type="file" accept="image/*,application/pdf,.pdf" onchange={handleImport} disabled={importing} />
  </label>
  {#if coarse || isPhone}
    <label class={['button button-secondary', { disabled: importing }]}>
      <Camera size={16} /> Take photo
      <input type="file" accept="image/*" capture="environment" onchange={handleImport} disabled={importing} />
    </label>
  {/if}
{/snippet}

{#snippet statusBanners()}
  <div class="banners" aria-live="polite">
    {#if errorMessage}
      <div class="banner error-banner">
        <span>{errorMessage}</span>
        <button type="button" aria-label="Dismiss" onclick={() => { errorMessage = ''; }}><X size={14} /></button>
      </div>
    {/if}
    {#if message}<div class="banner status-banner">{message}</div>{/if}
  </div>
{/snippet}

{#snippet noteGlyph(cx: number, cy: number, ry: number, duration: Duration, dotted: boolean, isRest: boolean, accidental: Accidental)}
  {#if isRest}
    <rect class="glyph-fill" x={cx - ry * 1.1} y={cy - ry * 1.7} width={ry * 2.2} height={ry * 3.4} rx={ry * 0.5} />
  {:else}
    <ellipse
      class={['glyph-fill', { hollow: duration === '1' || duration === '2' }]}
      cx={cx} cy={cy} rx={ry * 1.35} ry={ry}
      transform={`rotate(-20 ${cx} ${cy})`}
    />
    {#if duration !== '1'}
      <line class="glyph-stroke" x1={cx + ry * 1.22} x2={cx + ry * 1.22} y1={cy - ry * 0.3} y2={cy - ry * 7} />
    {/if}
    {#if duration === '8' || duration === '16'}
      <path class="glyph-stroke" fill="none" d={`M${cx + ry * 1.22} ${cy - ry * 7} q${ry * 2.2} ${ry * 1.6} ${ry * 1.6} ${ry * 4}`} />
    {/if}
    {#if duration === '16'}
      <path class="glyph-stroke" fill="none" d={`M${cx + ry * 1.22} ${cy - ry * 5.2} q${ry * 2.2} ${ry * 1.6} ${ry * 1.6} ${ry * 4}`} />
    {/if}
    {#if accidental}
      <text class="glyph-text" x={cx - ry * 1.9} y={cy + ry * 0.9} font-size={ry * 2.8} text-anchor="end">{accidentalSymbol(accidental)}</text>
    {/if}
  {/if}
  {#if dotted}
    <circle class="glyph-dot" cx={cx + ry * 2.3} cy={cy - ry * 0.3} r={Math.max(ry * 0.38, unit * 1.5)} />
  {/if}
{/snippet}

<!-- ========================================================================== -->
<!-- Markup                                                                     -->
<!-- ========================================================================== -->

{#if app.traceOpen}
  <div class={['trace-backdrop', { phone: isPhone, coarse }]} role="presentation">
    <div class="trace-workspace" role="dialog" aria-modal="true" aria-labelledby="trace-title">
      {#if isPhone}
        <header class="phone-header">
          <button type="button" class="icon-button" onclick={closeWorkspace} aria-label="Close tracing"><X size={20} /></button>
          <div class="phone-title">
            <h2 id="trace-title">{project?.sourceName ?? 'Trace from a picture'}</h2>
            {#if project}
              <span class={{ 'save-error': saveStatus === 'error' }}>{saveStatus === 'saving' ? 'Saving…' : saveStatus === 'error' ? 'Save failed' : 'Saved with this score · reopen any time'}</span>
            {/if}
          </div>
          {#if project && project.pages.length > 1}
            <div class="page-control" aria-label="Source page">
              <button type="button" class="icon-button" onclick={() => goToPage(pageIndex - 1)} disabled={pageIndex === 0} aria-label="Previous page"><ChevronLeft size={18} /></button>
              <span>{pageIndex + 1}/{project.pages.length}</span>
              <button type="button" class="icon-button" onclick={() => goToPage(pageIndex + 1)} disabled={pageIndex >= project.pages.length - 1} aria-label="Next page"><ChevronRight size={18} /></button>
            </div>
          {/if}
          {#if project}
            <div class="menu-anchor">
              <button type="button" class="icon-button" aria-label="More actions" aria-expanded={menuOpen} onclick={() => { menuOpen = !menuOpen; }}><EllipsisVertical size={20} /></button>
              {#if menuOpen}
                <button type="button" class="menu-scrim" aria-label="Close menu" onclick={() => { menuOpen = false; }}></button>
                <div class="trace-menu">
                  <label class="menu-item">
                    <FileUp size={17} /> Replace with image or PDF
                    <input type="file" accept="image/*,application/pdf,.pdf" onchange={handleImport} disabled={importing} />
                  </label>
                  <label class="menu-item">
                    <Camera size={17} /> Take a new photo
                    <input type="file" accept="image/*" capture="environment" onchange={handleImport} disabled={importing} />
                  </label>
                  <button type="button" class="menu-item" onclick={() => rotateCurrentPage(-1)} disabled={pageHasRows || rotating}><RotateCcw size={17} /> Rotate page left</button>
                  <button type="button" class="menu-item" onclick={() => rotateCurrentPage(1)} disabled={pageHasRows || rotating}><RotateCw size={17} /> Rotate page right</button>
                  {#if pageHasRows}<p class="menu-note">Rotation is available while the page has no rows.</p>{/if}
                  <button type="button" class="menu-item" onclick={() => { fitWidth(); menuOpen = false; }}><Maximize2 size={17} /> Fit page width</button>
                  <div class="menu-block">{@render pageViewControls()}</div>
                  <div class="menu-block">{@render autoDetect()}</div>
                  <button type="button" class="menu-item" onclick={savePicture} disabled={!currentPageUrl}><ImageDown size={17} /> Save picture{(project?.pages.length ?? 0) > 1 ? ' (this page)' : ''}</button>
                </div>
              {/if}
            </div>
          {/if}
        </header>
      {:else}
        <header class="trace-header">
          <div class="trace-heading">
            <div class="trace-logo"><Music2 size={17} strokeWidth={2} /></div>
            <div>
              <h2 id="trace-title">Trace from a picture</h2>
              <p>{project?.sourceName ?? 'Import a photo or PDF of the score and tap in your part'}</p>
            </div>
          </div>
          {#if project && project.pages.length > 1}
            <div class="page-control" aria-label="Source page">
              <button type="button" class="icon-button" onclick={() => goToPage(pageIndex - 1)} disabled={pageIndex === 0} aria-label="Previous page"><ChevronLeft size={16} /></button>
              <span>Page {pageIndex + 1} / {project.pages.length}</span>
              <button type="button" class="icon-button" onclick={() => goToPage(pageIndex + 1)} disabled={pageIndex >= project.pages.length - 1} aria-label="Next page"><ChevronRight size={16} /></button>
            </div>
          {/if}
          <div class="header-actions">
            {#if project}
              <span class={['save-state', { 'save-error': saveStatus === 'error' }]} title="Your picture, rows and notes are kept with this score on this device. Close any time and reopen with From picture to carry on.">
                <Save size={13} /> {saveStatus === 'saving' ? 'Saving…' : saveStatus === 'error' ? 'Save failed' : 'Saved with this score'}
              </span>
            {/if}
            <button type="button" class="icon-button close-button" onclick={closeWorkspace} aria-label="Close tracing"><X size={18} /></button>
          </div>
        </header>
      {/if}

      {#if loading}
        <div class="workspace-empty"><span class="spinner"></span><p>Opening saved reference…</p></div>
      {:else if !project}
        <div class="workspace-empty">
          <div class="empty-icon"><FileUp size={26} /></div>
          <h3>Add the score you want to learn</h3>
          <p>Use a photo or a PDF. Then mark each staff row, pick its voice, and tap the notes. Everything stays on this device.</p>
          <div class="empty-actions">{@render fileInputs(true)}</div>
          {#if errorMessage}<p class="banner error-banner">{errorMessage}</p>{/if}
        </div>
      {:else}
        <div class="trace-body">
          {#if !isPhone}
            <aside class="trace-sidebar">
              <section class="step-card">
                <div class="step-heading"><span>1</span><div><h3>Source</h3><p>{project.pages.length} page{project.pages.length === 1 ? '' : 's'} · {project.sourceType.toUpperCase()}</p></div></div>
                <div class="button-row">
                  {@render fileInputs(false)}
                </div>
                <div class="button-row">
                  <button type="button" class="button button-secondary" onclick={() => rotateCurrentPage(-1)} disabled={pageHasRows || rotating} title={pageHasRows ? 'Remove this page’s rows to rotate it' : 'Rotate page counter-clockwise'}><RotateCcw size={15} /> Left</button>
                  <button type="button" class="button button-secondary" onclick={() => rotateCurrentPage(1)} disabled={pageHasRows || rotating} title={pageHasRows ? 'Remove this page’s rows to rotate it' : 'Rotate page clockwise'}><RotateCw size={15} /> Right</button>
                </div>
                {@render pageViewControls()}
                <button type="button" class="button button-secondary full-button" onclick={savePicture} disabled={!currentPageUrl} title="Download the picture itself, without the rows and notes drawn on it"><ImageDown size={15} /> Save picture{(project?.pages.length ?? 0) > 1 ? ` (page ${currentPage?.pageNumber ?? 1})` : ''}</button>
              </section>

              <section class="step-card">
                <div class="step-heading"><span>♯♭</span><div><h3>Key & time</h3><p>As printed in the picture</p></div></div>
                {@render musicSettings()}
              </section>

              <section class="step-card">
                <div class="step-heading"><span>2</span><div><h3>Staff rows</h3><p>Top line → bottom line, one per voice</p></div></div>
                {@render autoDetect()}
                {@render voiceChips(false)}
                <button type="button" class={['button full-button', { 'button-primary': tool !== 'row', 'button-active': tool === 'row' }]} onclick={() => setTool('row')}>
                  <Rows3 size={15} /> {tool === 'row' ? 'Drag over a staff…' : `Draw ${CHOIR_VOICE_LABELS[selectedVoice]} row`}
                </button>
                {@render guideChips(false)}
                {@render rowList()}
                {@render rowSettings()}
              </section>

              <section class={['step-card', { 'muted-step': !pageRows.length }]}>
                <div class="step-heading"><span>3</span><div><h3>Notes</h3><p>{selectedRow ? `${rowNames.get(selectedRow.id)} · ${markCounts.get(selectedRow.id) ?? 0} placed` : 'Pick a row'}</p></div></div>
                <button type="button" class={['button full-button', { 'button-primary': tool !== 'note', 'button-active': tool === 'note' }]} disabled={!pageRows.length} onclick={() => setTool('note')}>
                  <Music2 size={15} /> {tool === 'note' ? 'Click the notes, left to right' : 'Place notes'}
                </button>
                <div class="control-label">Duration</div>
                {@render durationChips()}
                <div class="control-label">Modifiers</div>
                {@render modifierChips()}
                <div class="control-label">Accidental</div>
                {@render accidentalChips()}
                {#if activeMark}
                  <div class="control-label">{selectedMark ? 'Selected note' : 'Last placed note'}</div>
                  {@render markActions()}
                {/if}
                <p class="shortcut-hint">Keys: 3–7 duration · . dot · 0 rest · ↑↓ pitch · ←→ previous/next · Del remove</p>
              </section>

              <section class="step-card">
                <div class="step-heading"><span>4</span><div><h3>Preview</h3><p>{selectedRow ? 'How the selected row will read' : 'Select a row to preview it'}</p></div></div>
                {@render preview()}
              </section>

              <div class="sidebar-footer">
                <div class="step-heading"><span>5</span><div><h3>Apply</h3><p>{noteCount} note{noteCount === 1 ? '' : 's'} in {project.rows.length} row{project.rows.length === 1 ? '' : 's'}</p></div></div>
                {@render applyBlock()}
              </div>
            </aside>
          {/if}

          <main class="canvas-area">
            {#if !isPhone}
              <div class="canvas-toolbar">
                {@render toolButtons(true)}
                <div class="toolbar-group">
                  <button type="button" class="icon-button" onclick={undo} disabled={!traceState.canUndo} aria-label="Undo" title="Undo (Ctrl+Z)"><Undo2 size={16} /></button>
                  <button type="button" class="icon-button" onclick={redo} disabled={!traceState.canRedo} aria-label="Redo" title="Redo (Ctrl+Y)"><Redo2 size={16} /></button>
                </div>
                <div class="toolbar-group">
                  <button type="button" class="icon-button" onclick={() => zoomBy(1 / 1.25)} aria-label="Zoom out"><ZoomOut size={16} /></button>
                  <span class="zoom-label">{zoomPercent}%</span>
                  <button type="button" class="icon-button" onclick={() => zoomBy(1.25)} aria-label="Zoom in"><ZoomIn size={16} /></button>
                  <button type="button" class={['button button-secondary fit-button', { 'button-active': fitMode }]} onclick={fitWidth} title="Fit width (F)"><Maximize2 size={14} /> Fit</button>
                </div>
                <span class="canvas-hint">{hint}</span>
              </div>
            {/if}

            <div class="canvas-wrap">
              <div
                class={['canvas-scroll', { 'tool-hand': tool === 'hand', 'tool-row': tool === 'row', 'tool-note': tool === 'note', panning: gesture?.kind === 'pan' || gesture?.kind === 'pinch' }]}
                style={hoverCursor ? `cursor:${hoverCursor}` : ''}
                bind:this={canvasEl}
                role="application"
                aria-label="Tracing canvas"
                onpointerdown={onCanvasPointerDown}
                onpointermove={onCanvasPointerMove}
                onpointerup={onCanvasPointerUp}
                onpointercancel={onCanvasPointerCancel}
                onpointerleave={onCanvasPointerLeave}
                onlostpointercapture={onCanvasPointerCancel}
                oncontextmenu={(event) => event.preventDefault()}
              >
                {#if currentPage}
                  <div class="stage-pad" style={`padding:${isPhone ? 10 : 28}px`}>
                    <div class="page-stage" bind:this={stageEl} style={`width:${stageWidth}px;height:${stageHeight}px`}>
                      {#if currentPageUrl}
                        <img src={displayUrl || currentPageUrl} alt={`Reference page ${currentPage.pageNumber}`} draggable="false" />
                      {/if}
                      <svg viewBox={`0 0 ${currentPage.width} ${currentPage.height}`} preserveAspectRatio="none" aria-hidden="true">
                        {@render pageOverlay(currentPage.width, currentPage.height)}
                      </svg>
                      <!-- Playback highlight: small layers of their own above the picture, so a phone
                           does not repaint the whole page-sized overlay on every note. -->
                      {#each soundingMarks as mark (mark.id)}
                        {const row = $derived(rowsById.get(mark.rowId))}
                        {#if row}
                          {const point = $derived(markPoint(row, mark))}
                          {const size = $derived(Math.max(row.height * stageHeight * 0.5, coarse ? 22 : 16))}
                          <div
                            class="sounding-ring"
                            style={`width:${size * 1.25}px;height:${size}px;transform:translate(${point.x * stageWidth - size * 0.625}px,${point.y * stageHeight - size / 2}px)`}
                          ></div>
                        {/if}
                      {/each}
                      {#if ghost && ghostText}
                        <div
                          class={['ghost-label', { touch: ghost.touch }]}
                          style={`left:${ghost.labelX}px;top:${ghost.labelY}px`}
                        >{ghostText}</div>
                      {/if}
                    </div>
                  </div>
                {/if}
              </div>
              {@render statusBanners()}
              {#if isPhone}
                <button type="button" class={['trace-fab fit-fab', { active: fitMode }]} onclick={fitWidth} aria-label="Fit page width"><Maximize2 size={18} /></button>
              {/if}
            </div>

            {#if isPhone}
              <div class="trace-dock">
                <div class="dock-context">
                  {#if tool === 'row'}
                    <div class="dock-line scroll-x">
                      {@render voiceChips(true)}
                      <span class="sep"></span>
                      {@render guideChips(true)}
                      <span class="dock-hint">Drag top-left → bottom-right of the staff</span>
                    </div>
                    <div class="dock-line scroll-x">
                      {#if selectedRow}
                        {@render clefChips(true)}
                        <span class="sep"></span>
                      {/if}
                      {@render keyStepper(true)}
                      <span class="sep"></span>
                      {@render timeSelect()}
                      {@render signaturesHint()}
                    </div>
                  {:else if tool === 'note' || selectedMark}
                    <div class="dock-line scroll-x">
                      {@render durationChips()}
                      <span class="sep"></span>
                      {@render modifierChips()}
                    </div>
                    <div class="dock-line scroll-x">
                      {@render accidentalChips()}
                      <span class="sep"></span>
                      {@render barChip()}
                      <span class="sep"></span>
                      {#if activeMark}
                        {@render markActions()}
                      {:else}
                        <span class="dock-hint">{pageRows.length ? 'Touch a staff, slide to the pitch, lift' : 'Draw a staff row first'}</span>
                      {/if}
                    </div>
                  {:else}
                    {#if selectedRow}
                      <div class="dock-line">
                        <span class="row-pill" style={`--voice-color:${voiceColor(selectedRow.choirVoice)}`}>
                          <span class="voice-dot"></span>{rowNames.get(selectedRow.id)} · {markCounts.get(selectedRow.id) ?? 0} notes
                        </span>
                        <button type="button" class="button button-secondary" onclick={() => { sheetOpen = true; }}>Settings</button>
                        <button type="button" class="chip text-chip" onclick={openRowText} aria-label="Type notes"><TypeIcon size={14} /> Type</button>
                        <button type="button" class="chip text-chip" onclick={() => addBendToSelectedRow()} aria-label="Add a bend point">+ Bend</button>
                        {#if activeBend !== null}
                          <button type="button" class="chip text-chip" onclick={removeSelectedBend} aria-label="Remove the bend point">− Bend</button>
                        {:else}
                          <span class="dock-hint">{rowSignatures || 'Double-tap row: bend'}</span>
                        {/if}
                      </div>
                      <div class="dock-line scroll-x">
                        {@render clefChips(true)}
                        <span class="sep"></span>
                        {@render keyStepper(true)}
                        <span class="sep"></span>
                        {@render timeSelect()}
                      </div>
                    {:else}
                      <div class="dock-line">
                        <span class="dock-hint">{hint}</span>
                      </div>
                    {/if}
                  {/if}
                </div>
                <div class="dock-main">
                  {@render toolButtons(true)}
                  <div class="dock-actions">
                    <button type="button" class={['icon-button play-button', { playing: previewPlaying === 'all' }]} onclick={() => togglePreview('all')} disabled={!noteCount} aria-label={previewPlaying === 'all' ? 'Stop' : 'Listen to everything traced'}>
                      {#if previewPlaying === 'all'}<Square size={17} fill="currentColor" />{:else}<Play size={18} fill="currentColor" />{/if}
                    </button>
                    <button type="button" class="icon-button" onclick={undo} disabled={!traceState.canUndo} aria-label="Undo"><Undo2 size={19} /></button>
                    <button type="button" class="icon-button" onclick={redo} disabled={!traceState.canRedo} aria-label="Redo"><Redo2 size={19} /></button>
                    <button type="button" class="icon-button sheet-button" onclick={() => { sheetOpen = true; }} aria-label="Rows, preview and apply">
                      <List size={19} />
                      {#if orderedRows.length}<span class="trace-count">{orderedRows.length}</span>{/if}
                    </button>
                  </div>
                </div>
              </div>
            {/if}
          </main>
        </div>

        {#if isPhone}
          <button type="button" class={['sheet-scrim', { open: sheetOpen }]} tabindex="-1" aria-label="Close panel" onclick={() => { sheetOpen = false; }}></button>
          <section class={['bottom-sheet', { open: sheetOpen }]} aria-label="Rows, preview and apply" aria-hidden={!sheetOpen} inert={!sheetOpen}>
            <div class="sheet-grip" aria-hidden="true"></div>
            <div class="sheet-header">
              <h3>Rows & preview</h3>
              <button type="button" class="icon-button" onclick={() => { sheetOpen = false; }} aria-label="Close panel"><ChevronDown size={20} /></button>
            </div>
            <div class="sheet-body">
              {@render musicSettings()}
              {@render rowList()}
              {@render rowSettings()}
              {@render preview()}
            </div>
            <div class="sheet-footer">{@render applyBlock()}</div>
          </section>
        {/if}
        {@render rowTextPanel()}
      {/if}
    </div>
  </div>
{/if}

{#snippet rowTextPanel()}
  {#if textPanel}
    <div class="row-text-panel" role="dialog" tabindex="-1" aria-label={`Type the notes of ${rowNames.get(textPanel.rowId) ?? 'the row'}`}>
      <header>
        <strong><TypeIcon size={15} /> Notes of {rowNames.get(textPanel.rowId) ?? 'the row'}</strong>
        <button type="button" class="icon-button" onclick={() => { textPanel = null; }} aria-label="Close"><X size={18} /></button>
      </header>
      <textarea
        bind:this={textArea}
        bind:value={textPanel.text}
        oninput={() => { if (textPanel?.error) textPanel.error = ''; }}
        onkeydown={onTextKeydown}
        aria-label="Notes of this row as text"
        spellcheck="false"
        autocapitalize="characters"
        autocomplete="off"
        rows="3"
        placeholder="G4:q A4:e B4 | C5:h. r:q"
      ></textarea>
      {#if textPanel.error}<p class="text-error" role="alert">{textPanel.error}</p>{/if}
      <p class="text-help">{ROW_TEXT_HELP}</p>
      <div class="text-actions">
        <button type="button" class="link-button" onclick={copyAiGuide} title="Copy step-by-step instructions for an AI assistant that uses your computer or browser">Copy instructions for an AI</button>
        <span class="spacer"></span>
        <button type="button" class="button button-secondary" onclick={() => { textPanel = null; }}>Cancel</button>
        <button type="button" class="button button-primary" onclick={applyRowText} title="Replace the row's notes (Ctrl+Enter)"><Check size={15} /> Apply</button>
      </div>
    </div>
  {/if}
{/snippet}

{#snippet pageOverlay(W: number, H: number)}
  {#each pageRows as row (row.id)}
    {const selected = $derived(row.id === selectedRowId)}
    {const handles = $derived(rowHandlePoints(row))}
    {const x1 = $derived(row.x * W)}
    {const x2 = $derived((row.x + row.width) * W)}
    {const topL = $derived(row.y * H)}
    {const topR = $derived((row.y + row.tilt) * H)}
    {const h = $derived(row.height * H)}
    <g class={['source-row', { selected }]} style={`--row-color:${voiceColor(row.choirVoice)}`}>
      {#if selected && tool === 'note'}
        <polygon class="row-reach" points={rowBand(row, -4, 8, W, H)} />
      {/if}
      <polygon class="row-body" points={rowBand(row, 0, 4, W, H)} />
      {#each [0, 1, 2, 3, 4] as line}
        <polyline class="staff-guide" points={polyline(rowLinePoints(row, line), W, H)} />
      {/each}
      {#each guideLineIndices as line (line)}
        <polyline class="ledger-guide" points={polyline(rowLinePoints(row, line), W, H)} />
      {/each}
      <text class="row-label" x={x1} y={topL - (guideLines * h) / 4 - unit * 7} font-size={unit * (coarse ? 13 : 11)}>{rowNames.get(row.id)}</text>
      {#if selected && tool !== 'note'}
        {#each Object.entries(handles) as [name, position] (name)}
          {#if position}
            {const bend = $derived(bendIndexOf(name as RowHandle))}
            {#if bend !== null}
              {const r = $derived(unit * (coarse ? 10 : 6))}
              <rect
                class={['row-handle bend-handle', { active: activeBend === bend }]}
                x={position.x * W - r}
                y={position.y * H - r}
                width={r * 2}
                height={r * 2}
                transform={`rotate(45 ${position.x * W} ${position.y * H})`}
              />
            {:else}
              <circle
                class={['row-handle', { top: name === 'tl' || name === 'tr' }]}
                cx={position.x * W}
                cy={position.y * H}
                r={unit * (coarse ? 10 : 6)}
              />
            {/if}
          {/if}
        {/each}
        {#if activeBend !== null}
          {const at = $derived(bendDeletePoint(row, activeBend))}
          {#if at}
            {const r = $derived(unit * (coarse ? 13 : 9))}
            {const bx = $derived(at.x * W)}
            {const by = $derived(at.y * H)}
            <g class="bend-delete">
              <circle cx={bx} cy={by} {r} />
              <line x1={bx - r * 0.4} x2={bx + r * 0.4} y1={by - r * 0.4} y2={by + r * 0.4} />
              <line x1={bx - r * 0.4} x2={bx + r * 0.4} y1={by + r * 0.4} y2={by - r * 0.4} />
            </g>
          {/if}
        {/if}
      {/if}
    </g>
  {/each}

  {#each pageMarks as mark (mark.id)}
    {const row = $derived(rowsById.get(mark.rowId))}
    {#if row}
      {const point = $derived(markPoint(row, mark))}
      {const cx = $derived(point.x * W)}
      {const cy = $derived(point.y * H)}
      {const ry = $derived(Math.max((row.height * H) / 8 * 0.95, unit * (coarse ? 5.5 : 4)))}
      {const isSelected = $derived(mark.id === selectedMarkId)}
      {const showLabel = $derived(isSelected || ry * zoom >= 6)}
      <g
        class={['trace-note', { selected: isSelected, last: mark.id === lastPlacedId && !isSelected, chord: mark.chord, rest: mark.isRest }]}
      >
        {#if isSelected}<circle class="note-halo" cx={cx} cy={cy} r={Math.max(ry * 2.6, unit * (coarse ? 20 : 12))} />{/if}
        {#if mark.barline}
          <line class="barline-hit" x1={cx} x2={cx} y1={rowLineY(row, mark.x, 0) * H} y2={rowLineY(row, mark.x, 4) * H} />
          <line class="barline-mark" x1={cx} x2={cx} y1={rowLineY(row, mark.x, 0) * H} y2={rowLineY(row, mark.x, 4) * H} />
        {:else if !mark.isRest}
          {#each ledgerSteps(mark.staffStep) as step}
            <line class="ledger" x1={cx - ry * 2.3} x2={cx + ry * 2.3} y1={rowStepY(row, mark.x, step) * H} y2={rowStepY(row, mark.x, step) * H} />
          {/each}
        {/if}
        {#if !mark.barline}{@render noteGlyph(cx, cy, ry, mark.duration, mark.dotted, mark.isRest, mark.accidental)}{/if}
        {#if showLabel && !mark.barline}
          <text class="note-label" x={cx} y={cy + ry * 2.2 + unit * 10} font-size={unit * (coarse ? 12 : 10)} text-anchor="middle">{markLabel(row, mark)}{mark.chord ? ' +' : ''}</text>
        {/if}
      </g>
    {/if}
  {/each}

  {#if ghost && gesture?.kind !== 'move-mark'}
    {const row = $derived(rowsById.get(ghost.rowId))}
    {#if row}
      {const cx = $derived(ghost.x * W)}
      {const cy = $derived(ghost.y * H)}
      {const ry = $derived(Math.max((row.height * H) / 8 * 0.95, unit * (coarse ? 5.5 : 4)))}
      <g class="ghost-note">
        {#if barlineMode}
          <line class="barline-mark ghost-bar" x1={cx} x2={cx} y1={rowLineY(row, ghost.x, 0) * H} y2={rowLineY(row, ghost.x, 4) * H} />
        {:else}
        <polyline class="ghost-guide" points={polyline(stepPoints(row, ghost.staffStep), W, H)} />
        {#if !restMode}
          {#each ledgerSteps(ghost.staffStep) as step}
            <line class="ledger" x1={cx - ry * 2.3} x2={cx + ry * 2.3} y1={rowStepY(row, ghost.x, step) * H} y2={rowStepY(row, ghost.x, step) * H} />
          {/each}
        {/if}
        {@render noteGlyph(cx, cy, ry, selectedDuration, dotMode, restMode, restMode ? '' : selectedAccidental)}
        {/if}
      </g>
    {/if}
  {/if}

  {#if draftRow}
    {const x1 = $derived(draftRow.x * W)}
    {const x2 = $derived((draftRow.x + draftRow.width) * W)}
    <g class="draft-row" style={`--row-color:${voiceColor(selectedVoice)}`}>
      <rect class="draft-body" x={x1} y={draftRow.y * H} width={x2 - x1} height={draftRow.height * H} />
      {#each [0, 1, 2, 3, 4] as line}
        <line class="staff-guide" x1={x1} x2={x2} y1={rowLineY(draftRow, draftRow.x, line) * H} y2={rowLineY(draftRow, draftRow.x, line) * H} />
      {/each}
      {#each guideLineIndices as line (line)}
        <line class="ledger-guide" x1={x1} x2={x2} y1={rowLineY(draftRow, draftRow.x, line) * H} y2={rowLineY(draftRow, draftRow.x, line) * H} />
      {/each}
    </g>
  {/if}
{/snippet}

<style>
  /* ---------- shell ---------- */
  .trace-backdrop { position: fixed; inset: 0; z-index: 90; padding: 12px; background: rgb(15 23 42 / .58); backdrop-filter: blur(5px); }
  .trace-workspace { position: relative; display: grid; grid-template-rows: auto minmax(0, 1fr); width: 100%; height: 100%; overflow: clip; border: 1px solid color-mix(in oklch, var(--line) 82%, white); border-radius: 14px; background: var(--surface); box-shadow: 0 30px 90px rgb(15 23 42 / .32); color: var(--ink); font-family: Inter, ui-sans-serif, system-ui, sans-serif; }
  .trace-backdrop.phone { padding: 0; background: var(--surface); backdrop-filter: none; }
  .phone .trace-workspace { border: 0; border-radius: 0; box-shadow: none; }

  .trace-header { display: flex; min-height: 60px; align-items: center; gap: 18px; padding: 9px 12px 9px 16px; border-bottom: 1px solid var(--line); background: color-mix(in oklch, var(--surface) 94%, var(--bg)); }
  .trace-heading { display: flex; min-width: 0; align-items: center; gap: 10px; }
  .trace-logo { display: grid; width: 34px; height: 34px; flex: none; place-items: center; border-radius: 9px; background: var(--accent); color: white; }
  .trace-heading h2 { margin: 0; color: var(--ink); font-size: 15px; font-weight: 750; }
  .trace-heading p { max-width: 380px; margin: 3px 0 0; overflow: hidden; color: var(--ink-3); font: 11px/1.2 "JetBrains Mono", ui-monospace, monospace; text-overflow: ellipsis; white-space: nowrap; }
  .page-control { display: flex; align-items: center; gap: 6px; margin: auto; color: var(--ink-2); font: 600 12px Inter, sans-serif; white-space: nowrap; }
  .header-actions { display: flex; align-items: center; gap: 8px; margin-left: auto; }
  .save-state { display: flex; align-items: center; gap: 5px; color: var(--ink-3); font: 600 11px Inter, sans-serif; }
  .save-error { color: #b91c1c !important; }

  .phone-header { display: flex; min-width: 0; height: 52px; align-items: center; gap: 4px; padding: 0 4px; padding-top: env(safe-area-inset-top); border-bottom: 1px solid var(--line); background: var(--surface); box-sizing: content-box; }
  .phone-title { display: grid; min-width: 0; flex: 1; gap: 1px; padding-left: 2px; }
  .phone-title h2 { margin: 0; overflow: hidden; color: var(--ink); font-size: 14px; font-weight: 700; text-overflow: ellipsis; white-space: nowrap; }
  .phone-title span { overflow: hidden; color: var(--ink-3); font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
  .phone .page-control { flex: none; gap: 0; margin: 0; font-size: 12px; }
  .phone .page-control span { min-width: 30px; text-align: center; font-variant-numeric: tabular-nums; }
  .menu-anchor { position: relative; flex: none; }
  .menu-scrim { position: fixed; inset: 0; z-index: 4; border: 0; background: transparent; }
  .trace-menu { position: absolute; top: calc(100% + 4px); right: 0; z-index: 5; display: grid; width: min(280px, calc(100vw - 16px)); padding: 6px; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); box-shadow: 0 16px 40px rgb(15 23 42 / .22); }
  .menu-item { display: flex; min-height: 44px; align-items: center; gap: 10px; padding: 0 10px; border: 0; border-radius: 8px; background: transparent; color: var(--ink-2); cursor: pointer; font: 600 14px Inter, sans-serif; text-align: left; }
  .menu-item:hover:not(:disabled), .menu-item:focus-visible { background: var(--surface-2); }
  .menu-note { margin: 0 10px 6px; color: var(--ink-3); font-size: 11px; line-height: 1.35; }

  /* ---------- buttons ---------- */
  input[type="file"] { display: none; }
  .button, .icon-button { display: inline-flex; align-items: center; justify-content: center; border: 1px solid var(--line); background: var(--surface); color: var(--ink-2); cursor: pointer; font: 650 12px Inter, ui-sans-serif, sans-serif; transition: background 120ms ease, color 120ms ease, border-color 120ms ease; -webkit-tap-highlight-color: transparent; }
  .button { min-height: 34px; gap: 7px; padding: 0 12px; border-radius: 8px; white-space: nowrap; }
  .icon-button { width: 34px; height: 34px; flex: none; padding: 0; border-radius: 8px; }
  .phone .icon-button { width: 42px; height: 42px; border-color: transparent; background: transparent; }
  .button:hover:not(:disabled), .icon-button:hover:not(:disabled) { border-color: color-mix(in oklch, var(--accent) 45%, var(--line)); color: var(--accent); }
  .button-primary { border-color: var(--accent); background: var(--accent); color: white; }
  .button-primary:hover:not(:disabled) { background: color-mix(in oklch, var(--accent) 86%, black); color: white; }
  .button-secondary { background: var(--surface-2); }
  .button-active { border-color: var(--accent); background: color-mix(in oklch, var(--accent) 10%, var(--surface)); color: var(--accent); }
  .full-button { width: 100%; }
  button:disabled, .disabled { cursor: not-allowed; opacity: .42; }
  .close-button { border-color: transparent; background: transparent; }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

  /* ---------- empty / loading ---------- */
  .workspace-empty { display: grid; place-content: center; justify-items: center; padding: 30px 20px; text-align: center; overflow-y: auto; }
  .workspace-empty h3 { margin: 16px 0 0; color: var(--ink); font-size: 20px; }
  .workspace-empty > p { max-width: 460px; margin: 8px 0 20px; color: var(--ink-3); font: 13px/1.55 Inter, sans-serif; }
  .empty-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 10px; }
  .empty-actions .button { min-height: 46px; padding-inline: 18px; font-size: 14px; }
  .empty-icon { display: grid; width: 58px; height: 58px; place-items: center; border: 1px solid color-mix(in oklch, var(--accent) 20%, var(--line)); border-radius: 16px; background: color-mix(in oklch, var(--accent) 8%, var(--surface)); color: var(--accent); }
  .spinner { width: 24px; height: 24px; border: 2px solid var(--line); border-top-color: var(--accent); border-radius: 50%; animation: spin .8s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }

  /* ---------- body / sidebar ---------- */
  .trace-body { display: grid; min-height: 0; grid-template-columns: 320px minmax(0, 1fr); }
  .phone .trace-body { grid-template-columns: minmax(0, 1fr); }
  .trace-sidebar { display: flex; min-height: 0; flex-direction: column; overflow-y: auto; border-right: 1px solid var(--line); background: color-mix(in oklch, var(--surface-2) 40%, var(--surface)); scrollbar-color: var(--line) transparent; }
  .step-card { padding: 14px; border-bottom: 1px solid var(--line); }
  .step-card.muted-step { opacity: .62; }
  .step-heading { display: flex; align-items: center; gap: 9px; margin-bottom: 11px; }
  .step-heading > span { display: grid; width: 24px; height: 24px; flex: none; place-items: center; border-radius: 7px; background: color-mix(in oklch, var(--accent) 10%, var(--surface)); color: var(--accent); font: 750 11px Inter, sans-serif; }
  .step-heading h3 { margin: 0; color: var(--ink); font-size: 12.5px; font-weight: 750; }
  .step-heading p { margin: 2px 0 0; color: var(--ink-3); font: 10.5px/1.25 "JetBrains Mono", monospace; }
  .button-row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
  .button-row .button { flex: 1 1 auto; }
  .control-label { margin: 12px 0 5px; color: var(--ink-3); font: 700 9.5px Inter, sans-serif; letter-spacing: .06em; text-transform: uppercase; }
  .shortcut-hint { margin: 12px 0 0; color: var(--ink-3); font: 10px/1.45 "JetBrains Mono", monospace; }
  .muted-text { margin: 10px 0 0; color: var(--ink-3); font-size: 12px; line-height: 1.45; }
  .sidebar-footer { position: sticky; bottom: 0; margin-top: auto; padding: 14px; border-top: 1px solid var(--line); background: var(--surface); }

  /* ---------- chips ---------- */
  .voice-chips { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 5px; margin-bottom: 9px; }
  .voice-chips.compact { display: flex; flex: none; margin: 0; gap: 5px; }
  .chip-group { display: flex; flex: none; flex-wrap: wrap; gap: 5px; }
  .chip { display: inline-flex; min-width: 36px; min-height: 34px; align-items: center; justify-content: center; gap: 4px; padding: 0 7px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); color: var(--ink-2); cursor: pointer; font: 650 13px Inter, sans-serif; -webkit-tap-highlight-color: transparent; }
  .chip.text-chip { font-size: 11.5px; }
  .chip:hover:not(:disabled) { border-color: color-mix(in oklch, var(--accent) 45%, var(--line)); }
  .chip.active { border-color: var(--accent); background: var(--accent); color: white; }
  .danger-chip { color: #b91c1c; }
  .voice-chip { font-size: 11.5px; }
  .voice-chip.active { border-color: var(--voice-color); background: var(--voice-color); color: white; }
  .voice-chips.compact .voice-chip { width: 44px; font-size: 14px; font-weight: 750; }
  .dur-icon { width: 17px; height: 22px; }
  .dot-glyph { font-size: 16px; line-height: 1; }
  .mark-pill { display: inline-flex; min-width: 48px; min-height: 34px; align-items: center; gap: 5px; padding: 0 8px; border-radius: 8px; background: color-mix(in oklch, #d97706 14%, var(--surface)); color: var(--ink); font: 750 13px "JetBrains Mono", monospace; }
  .mark-pill.last { background: var(--surface-2); }
  .mark-pill small { color: var(--ink-3); font: 600 9px Inter, sans-serif; text-transform: uppercase; }

  /* ---------- row list / settings ---------- */
  .row-list { display: grid; gap: 5px; margin-top: 10px; }
  .row-list button { display: grid; grid-template-columns: auto minmax(0, 1fr) auto auto; align-items: center; gap: 8px; min-height: 36px; padding: 0 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); color: var(--ink-2); cursor: pointer; font: 650 12px Inter, sans-serif; text-align: left; }
  .row-list button.active { border-color: var(--voice-color); background: color-mix(in oklch, var(--voice-color) 8%, var(--surface)); color: var(--ink); }
  .row-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .row-list small { color: var(--ink-3); font: 10px "JetBrains Mono", monospace; }
  .voice-dot { width: 8px; height: 8px; flex: none; border-radius: 50%; background: var(--voice-color); }
  .row-settings { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 7px; margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--line); }
  .row-settings label { display: grid; min-width: 0; gap: 4px; color: var(--ink-3); font: 650 9.5px Inter, sans-serif; text-transform: uppercase; }
  .row-settings select { width: 100%; min-width: 0; height: 32px; padding: 0 4px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); color: var(--ink-2); font: 12px Inter, sans-serif; text-transform: none; }
  .danger-link { display: inline-flex; grid-column: 1 / -1; align-items: center; gap: 6px; width: max-content; min-height: 32px; padding: 0; border: 0; background: transparent; color: #b91c1c; cursor: pointer; font: 600 12px Inter, sans-serif; }

  /* ---------- preview / apply ---------- */
  .preview-card { min-width: 0; padding: 10px; border: 1px solid var(--line); border-radius: 10px; background: white; }
  .preview-heading { display: flex; justify-content: space-between; gap: 8px; margin-bottom: 6px; color: var(--ink-2); font: 11px Inter, sans-serif; }
  .preview-heading span { color: var(--ink-3); }
  .preview-scroll { max-height: 180px; overflow: auto; pointer-events: none; }
  .apply-block p { margin: 7px 2px 0; color: var(--ink-3); font: 10.5px/1.4 Inter, sans-serif; }
  .apply-button { min-height: 40px; font-size: 13px; }

  /* ---------- canvas ---------- */
  .canvas-area { display: flex; min-width: 0; min-height: 0; flex-direction: column; background: #d9dde3; }
  .canvas-toolbar { display: flex; flex: none; min-width: 0; min-height: 50px; align-items: center; gap: 10px; padding: 7px 10px; border-bottom: 1px solid var(--line); background: var(--surface); }
  .toolbar-group { display: flex; flex: none; align-items: center; gap: 4px; }
  .zoom-label { min-width: 44px; color: var(--ink-3); font: 11px "JetBrains Mono", monospace; text-align: center; }
  .fit-button { min-height: 34px; padding: 0 9px; }
  .canvas-hint { min-width: 0; overflow: hidden; color: var(--ink-3); font: 10.5px "JetBrains Mono", monospace; text-overflow: ellipsis; white-space: nowrap; }

  .tool-switch { display: inline-flex; flex: none; overflow: hidden; border: 1px solid var(--line); border-radius: 9px; background: var(--surface); }
  .tool-switch button { display: flex; min-height: 34px; align-items: center; gap: 6px; padding: 0 11px; border: 0; border-right: 1px solid var(--line); background: transparent; color: var(--ink-3); cursor: pointer; font: 650 11.5px Inter, sans-serif; -webkit-tap-highlight-color: transparent; }
  .tool-switch button:last-child { border-right: 0; }
  .tool-switch button.active { background: var(--accent); color: white; }

  .canvas-wrap { position: relative; min-width: 0; min-height: 0; flex: 1 1 auto; }
  .canvas-scroll { position: absolute; inset: 0; overflow: auto; overscroll-behavior: contain; touch-action: none; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; scrollbar-color: #a9afb7 transparent; }
  .canvas-scroll.tool-hand { cursor: grab; }
  .canvas-scroll.tool-row, .canvas-scroll.tool-note { cursor: crosshair; }
  .canvas-scroll.panning { cursor: grabbing; }
  .stage-pad { box-sizing: border-box; width: max-content; min-width: 100%; }
  .page-stage { position: relative; margin: 0 auto; background: white; box-shadow: 0 8px 30px rgb(30 41 59 / .18); }
  .page-stage img { display: block; width: 100%; height: 100%; pointer-events: none; user-select: none; -webkit-user-drag: none; }
  .page-stage svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; pointer-events: none; }

  .banners { position: absolute; top: 8px; right: 8px; left: 8px; z-index: 3; display: grid; justify-items: center; gap: 6px; pointer-events: none; }
  .banner { display: flex; max-width: min(560px, 100%); align-items: center; gap: 8px; padding: 8px 12px; border-radius: 10px; box-shadow: 0 6px 20px rgb(15 23 42 / .12); font: 600 12px/1.4 Inter, sans-serif; pointer-events: auto; }
  .banner button { display: grid; width: 28px; height: 28px; flex: none; place-items: center; border: 0; border-radius: 6px; background: transparent; color: inherit; cursor: pointer; }
  .error-banner { border: 1px solid #fecaca; background: #fef2f2; color: #991b1b; }
  .status-banner { border: 1px solid #bfdbfe; background: #eff6ff; color: #1e40af; }

  .row-text-panel { position: absolute; z-index: 30; left: 50%; bottom: 16px; display: grid; gap: 8px; width: min(640px, calc(100% - 24px)); transform: translateX(-50%); padding: 12px; border: 1px solid var(--line); border-radius: 14px; background: var(--surface); box-shadow: 0 18px 48px rgb(15 23 42 / .28); }
  .row-text-panel header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .row-text-panel header strong { display: inline-flex; align-items: center; gap: 6px; font-size: 14px; }
  .row-text-panel textarea { width: 100%; min-height: 76px; resize: vertical; padding: 10px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface-2, #f8fafc); color: var(--ink); font: 600 16px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; }
  .row-text-panel textarea:focus { outline: 2px solid #2563eb; outline-offset: 1px; }
  .row-text-panel .text-help { margin: 0; color: var(--ink-3, #64748b); font-size: 12px; line-height: 1.45; }
  .row-text-panel .text-error { margin: 0; color: #b91c1c; font-size: 13px; font-weight: 600; }
  .row-text-panel .text-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .row-text-panel .spacer { flex: 1; }
  .row-text-panel .link-button { padding: 4px 0; border: 0; background: none; color: #2563eb; font-size: 13px; font-weight: 600; text-decoration: underline; cursor: pointer; }
  @media (max-width: 520px) {
    .row-text-panel { bottom: 8px; }
    .row-text-panel .link-button { flex-basis: 100%; text-align: left; }
  }
  .page-view { display: grid; gap: 6px; margin: 4px 0; }
  .page-view .chip-group { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .page-view .darkness { display: flex; align-items: center; gap: 6px; }
  .page-view .darkness input { flex: 1; min-width: 0; accent-color: #2563eb; }
  .enhance-status { color: var(--ink-3); font-size: 12px; font-weight: 600; }
  .enhance-error { margin: 0; color: #b91c1c; font-size: 12px; }
  .auto-detect { display: grid; gap: 6px; margin-bottom: 8px; }
  .auto-detect .chip-row { display: flex; flex-wrap: wrap; gap: 4px; }
  .detect-message { margin: 0; font-size: 12px; line-height: 1.35; color: color-mix(in srgb, currentColor 75%, transparent); }
  .menu-block { padding: 6px 12px; border-bottom: 1px solid var(--line); }
  .type-notes { justify-self: start; display: inline-flex; align-items: center; gap: 6px; }
  .workspace-empty .error-banner { margin-top: 16px; }

  .trace-fab { position: absolute; right: 12px; bottom: 12px; z-index: 2; display: grid; width: 44px; height: 44px; place-items: center; border: 1px solid var(--line); border-radius: 50%; background: var(--surface); color: var(--ink-2); box-shadow: 0 6px 18px rgb(15 23 42 / .18); cursor: pointer; }
  .trace-fab.active { color: var(--accent); }

  .ghost-label { position: absolute; z-index: 2; padding: 3px 9px; border-radius: 8px; background: rgb(15 23 42 / .86); color: white; font: 750 14px "JetBrains Mono", monospace; pointer-events: none; transform: translate(-50%, calc(-100% - 26px)); white-space: nowrap; }
  .ghost-label.touch { padding: 6px 14px; border-radius: 12px; font-size: 22px; transform: translate(-50%, calc(-100% - 64px)); }

  /* ---------- SVG overlay (user units = page pixels) ---------- */
  .row-body { fill: color-mix(in srgb, var(--row-color) 7%, transparent); stroke: var(--row-color); stroke-width: 1px; stroke-dasharray: 4 3; vector-effect: non-scaling-stroke; }
  .source-row.selected .row-body { fill: color-mix(in srgb, var(--row-color) 11%, transparent); stroke-width: 1.5px; stroke-dasharray: none; }
  .row-reach { fill: color-mix(in srgb, var(--row-color) 5%, transparent); stroke: none; }
  .staff-guide { stroke: var(--row-color); stroke-width: 1.2px; opacity: .8; vector-effect: non-scaling-stroke; }
  .key-stepper { display: flex; flex: none; align-items: center; gap: 6px; }
  .key-stepper .chip { min-width: 40px; font-size: 18px; }
  .key-value { min-width: 92px; color: var(--ink); font: 650 13px Inter, sans-serif; text-align: center; white-space: nowrap; }
  .key-stepper.compact { gap: 3px; }
  .key-stepper.compact .key-value { min-width: 30px; font-size: 13px; }
  .trace-dock .clef-chips .chip { min-width: 40px; padding: 0 8px; }
  .time-select { flex: none; height: 42px; padding: 0 6px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); color: var(--ink); font: 650 14px Inter, sans-serif; }
  .time-chips .chip { min-width: 40px; }
  .dock-line .clef-chips { flex-wrap: nowrap; }
  .music-settings { display: grid; gap: 7px; }
  .music-settings .control-label { margin: 0; }
  .row-clef { grid-column: 1 / -1; }
  .row-bends { display: flex; grid-column: 1 / -1; flex-wrap: wrap; align-items: center; gap: 6px; }
  .row-clef .clef-chips { align-items: center; }
  .staff-guide, .ledger-guide, .ghost-guide { fill: none; }
  .bend-handle { fill: white; stroke: var(--row-color); stroke-width: 2px; vector-effect: non-scaling-stroke; }
  .bend-handle.active { fill: var(--row-color); }
  .bend-delete circle { fill: #dc2626; stroke: white; stroke-width: 2px; vector-effect: non-scaling-stroke; }
  .bend-delete line { stroke: white; stroke-width: 2.2px; stroke-linecap: round; vector-effect: non-scaling-stroke; }
  .barline-mark { stroke: #16a34a; stroke-width: 3px; stroke-linecap: round; vector-effect: non-scaling-stroke; }
  .trace-note.selected .barline-mark { stroke: #d97706; }
  .trace-note.last .barline-mark { stroke: #15803d; }
  .barline-hit { stroke: transparent; stroke-width: 18px; vector-effect: non-scaling-stroke; }
  .ghost-bar { stroke: #2563eb; stroke-dasharray: 4 3; }
  .rest-chip { gap: 5px; }
  .bar-glyph { margin-right: 4px; font-weight: 800; }
  .ledger-guide { stroke: var(--row-color); stroke-width: 1.1px; stroke-dasharray: 5 4; opacity: .7; vector-effect: non-scaling-stroke; }
  .guide-chips { align-items: center; margin: 10px 0 2px; }
  .trace-dock .chip.text-chip { white-space: nowrap; }
  .guide-label { margin-right: 4px; color: var(--ink-3); font: 600 11px Inter, sans-serif; }
  .row-label { fill: var(--row-color); font-family: Inter, sans-serif; font-weight: 750; paint-order: stroke; stroke: white; stroke-width: 3px; stroke-linejoin: round; vector-effect: non-scaling-stroke; }
  .row-handle { fill: white; stroke: var(--row-color); stroke-width: 2.5px; vector-effect: non-scaling-stroke; }
  .row-handle.top { fill: var(--row-color); stroke: white; }
  .draft-body { fill: color-mix(in srgb, var(--row-color) 10%, transparent); stroke: var(--row-color); stroke-width: 1.5px; stroke-dasharray: 6 4; vector-effect: non-scaling-stroke; }

  .trace-note { --note: #15803d; }
  .trace-note.chord { --note: #0e7490; }
  .trace-note.rest { --note: #475569; }
  .trace-note.last { --note: #16a34a; }
  .trace-note.selected { --note: #d97706; }
  .sounding-ring { position: absolute; top: 0; left: 0; z-index: 2; border: 2.5px solid #dc2626; border-radius: 50%; background: color-mix(in srgb, #dc2626 22%, transparent); pointer-events: none; will-change: transform; contain: strict; }
  .play-chip { min-height: 26px; margin-left: auto; gap: 5px; font-size: 11px; }
  .preview-heading { align-items: center; }
  .listen-button { margin-bottom: 7px; }
  .icon-button.play-button { color: var(--accent); }
  .icon-button.play-button.playing { background: var(--accent); color: white; }
  .trace-note .glyph-fill { fill: var(--note); stroke: white; stroke-width: 1px; vector-effect: non-scaling-stroke; }
  .trace-note .glyph-fill.hollow { fill: white; stroke: var(--note); stroke-width: 2px; }
  .trace-note .glyph-stroke { stroke: var(--note); stroke-width: 1.8px; vector-effect: non-scaling-stroke; }
  .trace-note .glyph-dot { fill: var(--note); }
  .trace-note .glyph-text { fill: var(--note); font-family: Inter, sans-serif; font-weight: 700; }
  .trace-note.last .glyph-fill:not(.hollow) { stroke: #052e16; stroke-width: 1.5px; }
  .note-halo { fill: color-mix(in srgb, #f59e0b 16%, transparent); stroke: #f59e0b; stroke-width: 1.5px; vector-effect: non-scaling-stroke; }
  .ledger { stroke: currentColor; color: #334155; stroke-width: 1.4px; vector-effect: non-scaling-stroke; }
  .note-label { fill: var(--note); font-family: "JetBrains Mono", monospace; font-weight: 700; paint-order: stroke; stroke: white; stroke-width: 3px; stroke-linejoin: round; vector-effect: non-scaling-stroke; }

  .ghost-note { --note: #2563eb; opacity: .75; }
  .ghost-note .glyph-fill { fill: var(--note); stroke: white; stroke-width: 1px; vector-effect: non-scaling-stroke; }
  .ghost-note .glyph-fill.hollow { fill: white; stroke: var(--note); stroke-width: 2px; }
  .ghost-note .glyph-stroke { stroke: var(--note); stroke-width: 1.8px; vector-effect: non-scaling-stroke; }
  .ghost-note .glyph-dot { fill: var(--note); }
  .ghost-note .glyph-text { fill: var(--note); font-family: Inter, sans-serif; font-weight: 700; }
  .ghost-guide { stroke: #2563eb; stroke-width: 1.5px; stroke-dasharray: 5 4; vector-effect: non-scaling-stroke; }

  /* ---------- phone dock ---------- */
  .trace-dock { display: grid; flex: none; min-width: 0; gap: 6px; padding: 6px 8px calc(6px + env(safe-area-inset-bottom)); border-top: 1px solid var(--line); background: var(--surface); box-shadow: 0 -6px 20px rgb(15 23 42 / .06); }
  .dock-context { display: grid; min-width: 0; gap: 6px; }
  .dock-line { display: flex; min-width: 0; min-height: 42px; align-items: center; gap: 6px; }
  .dock-line.scroll-x { overflow-x: auto; overflow-y: hidden; scrollbar-width: none; overscroll-behavior-x: contain; }
  .dock-line.scroll-x::-webkit-scrollbar { display: none; }
  .dock-line .chip-group { flex-wrap: nowrap; }
  .trace-dock .chip { min-width: 42px; min-height: 42px; border-radius: 10px; }
  .trace-dock .chip.text-chip { padding: 0 10px; }
  .trace-dock .mark-pill { min-height: 42px; }
  .dock-hint { min-width: 0; overflow: hidden; color: var(--ink-3); font-size: 12px; line-height: 1.3; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; }
  .signatures-hint { flex: none; display: block; white-space: nowrap; }
  .sep { width: 1px; height: 26px; flex: none; background: var(--line); }
  .row-pill { display: inline-flex; min-width: 0; align-items: center; gap: 7px; overflow: hidden; color: var(--ink); font: 650 13px Inter, sans-serif; text-overflow: ellipsis; white-space: nowrap; }
  .dock-line .button { min-height: 42px; flex: none; }
  .dock-main { display: flex; min-width: 0; align-items: center; justify-content: space-between; gap: 6px; }
  .trace-dock .tool-switch { border-radius: 12px; }
  .trace-dock .tool-switch button { min-width: 52px; min-height: 46px; flex-direction: column; justify-content: center; gap: 2px; padding: 0 10px; font-size: 10.5px; }
  .dock-actions { display: flex; flex: none; align-items: center; gap: 2px; }
  .sheet-button { position: relative; }
  .trace-count { position: absolute; top: 3px; right: 2px; min-width: 17px; height: 17px; padding: 0 4px; border-radius: 9px; background: var(--accent); color: white; font: 700 10px/17px Inter, sans-serif; text-align: center; }

  /* ---------- bottom sheet ---------- */
  .sheet-scrim { position: absolute; inset: 0; z-index: 20; border: 0; background: rgb(15 23 42 / .38); opacity: 0; pointer-events: none; transition: opacity 180ms ease; }
  .sheet-scrim.open { opacity: 1; pointer-events: auto; }
  .bottom-sheet { position: absolute; right: 0; bottom: 0; left: 0; z-index: 21; display: grid; max-height: 72vh; max-height: 72dvh; grid-template-rows: auto auto minmax(0, 1fr) auto; border-radius: 18px 18px 0 0; background: var(--surface); box-shadow: 0 -16px 40px rgb(15 23 42 / .25); transform: translateY(102%); transition: transform 220ms cubic-bezier(.2, .8, .2, 1); visibility: hidden; }
  .bottom-sheet.open { transform: translateY(0); visibility: visible; }
  .sheet-grip { width: 40px; height: 4px; margin: 8px auto 0; border-radius: 2px; background: var(--line); }
  .sheet-header { display: flex; align-items: center; justify-content: space-between; padding: 2px 8px 2px 16px; }
  .sheet-header h3 { margin: 0; font-size: 15px; font-weight: 750; }
  .sheet-body { display: grid; min-height: 0; align-content: start; gap: 12px; overflow-y: auto; padding: 0 14px 12px; overscroll-behavior: contain; }
  .sheet-body .row-list { margin-top: 0; }
  .sheet-body .row-list button { min-height: 46px; font-size: 14px; }
  .sheet-body .row-settings { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); margin-top: 0; }
  .sheet-body .row-settings label { font-size: 10.5px; }
  .sheet-body .row-settings select { height: 44px; font-size: 15px; }
  .sheet-body .danger-link { min-height: 44px; font-size: 14px; }
  .sheet-footer { padding: 10px 14px calc(12px + env(safe-area-inset-bottom)); border-top: 1px solid var(--line); }
  .sheet-footer .apply-button { min-height: 48px; font-size: 15px; }

  @media (prefers-reduced-motion: reduce) {
    .bottom-sheet, .sheet-scrim { transition: none; }
  }

  @media (max-width: 1100px) and (min-width: 900px) {
    .trace-body { grid-template-columns: 290px minmax(0, 1fr); }
    .canvas-hint { display: none; }
  }
</style>
