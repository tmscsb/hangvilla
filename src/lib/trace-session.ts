/**
 * The editing session of the "trace notes over a picture" tool: the trace
 * project, its undo history, selection, the note palette, every command that
 * changes the project, and debounced persistence through a storage adapter.
 *
 * Plain TypeScript (no runes, no DOM). The overlay component translates
 * pointer gestures into these commands and mirrors `state` for rendering.
 */
import {
  choirVoiceClef,
  genId,
  type Accidental,
  type ChoirVoice,
  type Clef,
  type Duration,
} from '$lib/music';
import {
  MAX_STAFF_STEP,
  MIDDLE_LINE_STEP,
  MIN_STAFF_STEP,
  addRowBend,
  createTraceProject,
  longestSectionMiddle,
  removeRowBend,
  markPoint,
  moveRow,
  normalizeTraceRow,
  resizeRowWithHandle,
  rowFromDrag,
  rowStepY,
  snapPointToRow,
  sortedTraceRows,
  syncRowMarks,
  traceProjectToStaffUpdates,
  type BarTimes,
  type PagePoint,
  type RowHandle,
  type TraceMark,
  type TracePage,
  type TraceProject,
  type TraceRow,
  type TraceStaffUpdate,
  type TraceToNotesOptions,
} from '$lib/trace-project';
import { formatRowText, rowMarksFromText, type RowTextResult } from '$lib/trace-text';
import type { DetectedRowPlan } from '$lib/page-detect';

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

export interface TraceAsset {
  id: string;
  blob: Blob;
}

/** Where trace projects and their page images live (IndexedDB in the app). */
export interface TraceStorage {
  load(sheetId: string): Promise<TraceProject | null>;
  save(project: TraceProject): Promise<void>;
  loadAsset(assetId: string): Promise<Blob | null>;
  /** Replace the sheet's project and all its page images. */
  replace(project: TraceProject, assets: TraceAsset[]): Promise<void>;
  /** Swap one page image and save the project in one go. */
  replaceAsset(project: TraceProject, oldAssetId: string, asset: TraceAsset): Promise<void>;
}

/** How a voice maps onto the score (reads the current sheet's parts). */
export interface TraceParts {
  clefFor(voice: ChoirVoice): Clef;
  staffIdFor(voice: ChoirVoice): string | null;
}

/** Run `task` after `delayMs`; returns a cancel function. */
export type TraceScheduler = (task: () => void, delayMs: number) => () => void;

export interface TraceSessionOptions {
  storage: TraceStorage;
  parts?: TraceParts;
  schedule?: TraceScheduler;
  saveDelayMs?: number;
  historyLimit?: number;
  now?: () => number;
  /** A save of the latest revision failed. */
  onSaveError?: (message: string) => void;
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

export type TraceSaveStatus = 'idle' | 'saving' | 'saved' | 'error';

/** Input settings for the next placed note (or, while inspecting, the selected note). */
export interface TracePalette {
  voice: ChoirVoice;
  duration: Duration;
  accidental: Accidental;
  dot: boolean;
  rest: boolean;
  chord: boolean;
}

export interface TraceSessionState {
  sheetId: string | null;
  project: TraceProject | null;
  loading: boolean;
  selectedRowId: string | null;
  selectedMarkId: string | null;
  lastPlacedId: string | null;
  palette: TracePalette;
  canUndo: boolean;
  canRedo: boolean;
  saveStatus: TraceSaveStatus;
}

export type TraceOpenResult =
  | { status: 'ready'; project: TraceProject; pageBlobs: Record<string, Blob> }
  | { status: 'empty' }
  | { status: 'stale' }
  | { status: 'error'; message: string };

export interface TraceSource {
  name: string;
  type: 'image' | 'pdf';
  pages: Array<TracePage & { blob: Blob }>;
}

export interface TraceSession {
  readonly state: TraceSessionState;
  /** Svelte store contract: called now and after every change. */
  subscribe(listener: (state: TraceSessionState) => void): () => void;

  // persistence
  open(sheetId: string): Promise<TraceOpenResult>;
  replaceSource(source: TraceSource): Promise<TraceProject | null>;
  rotatePage(
    pageId: string,
    rotate: (blob: Blob) => Promise<{ blob: Blob; width: number; height: number }>,
  ): Promise<Blob | null>;
  flushSave(): Promise<void>;
  close(): Promise<void>;
  dispose(): void;

  // history
  undo(): boolean;
  redo(): boolean;

  // selection & palette
  selectRow(rowId: string): void;
  selectMark(markId: string): void;
  clearMarkSelection(): void;
  deselect(): void;
  selectPage(pageId: string): void;
  setVoice(voice: ChoirVoice): void;
  chooseDuration(duration: Duration): void;
  chooseAccidental(accidental: Accidental): void;
  toggleDot(): void;
  toggleRest(): void;
  toggleChord(): void;

  // marks
  addMark(rowId: string, x: number, staffStep: number): TraceMark | null;
  /** A barline at page x on the row (measures split there). */
  addBarline(rowId: string, x: number): TraceMark | null;
  shiftActivePitch(amount: number): TraceMark | null;
  /** The row's notes as text (see trace-text). */
  rowText(rowId: string): string;
  /** Replace the row's notes with notes typed as text: one undo step. Nothing changes on an error. */
  setRowText(rowId: string, text: string): RowTextResult;
  deleteActiveMark(): boolean;
  stepSelection(direction: 1 | -1): TraceMark | null;

  // rows
  addRow(pageId: string, start: PagePoint, end: PagePoint): TraceRow | null;
  /**
   * Rows with their notes, as found by Auto-detect; one undo step. With `replace`, the
   * page's own rows (and their notes) go first. Returns the rows added.
   */
  addDetectedRows(pageId: string, plans: DetectedRowPlan[], replace?: boolean): TraceRow[];
  updateSelectedRow(patch: Partial<TraceRow>): void;
  /** Add a bend point to the row's lines at page x (middle of the longest section if omitted). Returns its index. */
  addBend(rowId: string, x?: number): number | null;
  removeBend(rowId: string, index: number): boolean;
  changeRowVoice(voice: ChoirVoice): void;
  deleteSelectedRow(): boolean;

  // drags: one gesture = one undo step
  beginGesture(): void;
  dragRow(rowId: string, dx: number, dy: number): void;
  dragRowHandle(rowId: string, handle: RowHandle, point: PagePoint): void;
  dragMark(markId: string, point: PagePoint): TraceMark | null;
  endGesture(): boolean;
  cancelGesture(): void;

  // apply
  /** The traced parts, divided by the time signature of the bars they land on. */
  staffUpdates(
    times: BarTimes,
    voiceOf: (row: TraceRow) => 1 | 2,
    staffIds?: ReadonlySet<string>,
    options?: TraceToNotesOptions,
  ): TraceStaffUpdate[];
}

const DEFAULT_PALETTE: TracePalette = {
  voice: 'soprano',
  duration: '4',
  accidental: '',
  dot: false,
  rest: false,
  chord: false,
};

type InputDefaults = Omit<TracePalette, 'voice'>;

const defaultScheduler: TraceScheduler = (task, delayMs) => {
  const timer = setTimeout(task, delayMs);
  return () => clearTimeout(timer);
};

const defaultParts: TraceParts = {
  clefFor: choirVoiceClef,
  staffIdFor: () => null,
};

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function sameContent(a: TraceProject, b: TraceProject): boolean {
  return JSON.stringify(a.rows) === JSON.stringify(b.rows) && JSON.stringify(a.marks) === JSON.stringify(b.marks);
}

/** Patch a mark and refresh its cached display position. */
function patchMark(project: TraceProject, markId: string, patch: Partial<TraceMark>): TraceProject {
  return {
    ...project,
    marks: project.marks.map(mark => {
      if (mark.id !== markId) return mark;
      const next = { ...mark, ...patch };
      const row = project.rows.find(candidate => candidate.id === next.rowId);
      return row ? { ...next, y: markPoint(row, next).y } : next;
    }),
  };
}

function patchRow(project: TraceProject, rowId: string, patch: Partial<TraceRow>): TraceProject {
  const rows = project.rows.map(row => row.id === rowId ? normalizeTraceRow({ ...row, ...patch }) : row);
  const row = rows.find(candidate => candidate.id === rowId);
  return { ...project, rows, marks: row ? syncRowMarks(row, project.marks) : project.marks };
}

function withRow(project: TraceProject, row: TraceRow, marks: TraceMark[]): TraceProject {
  return { ...project, rows: project.rows.map(candidate => candidate.id === row.id ? row : candidate), marks };
}

/**
 * Projects are treated as immutable: every change builds a new object, so
 * history entries and state snapshots can share references safely.
 */
export function createTraceSession(options: TraceSessionOptions): TraceSession {
  const storage = options.storage;
  const parts = options.parts ?? defaultParts;
  const schedule = options.schedule ?? defaultScheduler;
  const saveDelayMs = options.saveDelayMs ?? 320;
  const historyLimit = options.historyLimit ?? 100;
  const now = options.now ?? Date.now;

  let state: TraceSessionState = {
    sheetId: null,
    project: null,
    loading: false,
    selectedRowId: null,
    selectedMarkId: null,
    lastPlacedId: null,
    palette: DEFAULT_PALETTE,
    canUndo: false,
    canRedo: false,
    saveStatus: 'idle',
  };
  const listeners = new Set<(state: TraceSessionState) => void>();

  let undoStack: TraceProject[] = [];
  let redoStack: TraceProject[] = [];
  /** Project before the drag in progress (null when no drag is active). */
  let gestureBefore: TraceProject | null = null;
  /** Note-input settings to restore once an inspected note is deselected. */
  let inputDefaults: InputDefaults | null = null;

  let generation = 0;
  let dirtyRevision = 0;
  let savedRevision = 0;
  let saveQueue: Promise<void> = Promise.resolve();
  let cancelSaveTimer: (() => void) | null = null;

  /**
   * The one place state changes. Drops selection that points at removed rows
   * or marks, and restores the input defaults once no note is inspected.
   */
  function update(patch: Partial<TraceSessionState>): void {
    const next: TraceSessionState = { ...state, ...patch };
    const project = next.project;
    if (!project || (next.selectedRowId && !project.rows.some(row => row.id === next.selectedRowId))) next.selectedRowId = null;
    if (!project || (next.selectedMarkId && !project.marks.some(mark => mark.id === next.selectedMarkId))) next.selectedMarkId = null;
    if (!project || (next.lastPlacedId && !project.marks.some(mark => mark.id === next.lastPlacedId))) next.lastPlacedId = null;
    if (!next.selectedMarkId && inputDefaults) {
      next.palette = { ...next.palette, ...inputDefaults };
      inputDefaults = null;
    }
    next.canUndo = undoStack.length > 0;
    next.canRedo = redoStack.length > 0;
    state = next;
    for (const listener of listeners) listener(state);
  }

  function pushLimited(stack: TraceProject[], value: TraceProject): TraceProject[] {
    return [...stack, value].slice(-historyLimit);
  }

  /** Apply one undoable change. */
  function commit(change: (project: TraceProject) => TraceProject, extra: Partial<TraceSessionState> = {}): boolean {
    if (gestureBefore) endGesture();
    const project = state.project;
    if (!project) return false;
    const next = { ...change(project), updatedAt: now() };
    undoStack = pushLimited(undoStack, project);
    redoStack = [];
    update({ ...extra, project: next });
    scheduleSave();
    return true;
  }

  /** Live preview during a drag: no history, no save. */
  function preview(next: TraceProject): void {
    update({ project: { ...next, updatedAt: now() } });
  }

  function findMark(markId: string | null): TraceMark | null {
    if (!markId) return null;
    return state.project?.marks.find(mark => mark.id === markId) ?? null;
  }

  function findRow(rowId: string | null, project = state.project): TraceRow | null {
    if (!rowId) return null;
    return project?.rows.find(row => row.id === rowId) ?? null;
  }

  function activeMark(): TraceMark | null {
    return findMark(state.selectedMarkId) ?? findMark(state.lastPlacedId);
  }

  // --- persistence ----------------------------------------------------------

  function stopSaveTimer(): void {
    cancelSaveTimer?.();
    cancelSaveTimer = null;
  }

  function scheduleSave(): void {
    if (!state.project) return;
    dirtyRevision += 1;
    update({ saveStatus: 'saving' });
    stopSaveTimer();
    cancelSaveTimer = schedule(() => {
      cancelSaveTimer = null;
      void flushSave();
    }, saveDelayMs);
  }

  async function flushSave(): Promise<void> {
    stopSaveTimer();
    const project = state.project;
    if (!project || savedRevision === dirtyRevision) return;
    const revision = dirtyRevision;
    const saveGeneration = generation;
    update({ saveStatus: 'saving' });
    const task = saveQueue.catch(() => undefined).then(() => storage.save(project));
    saveQueue = task;
    try {
      await task;
      if (saveGeneration !== generation) return;
      savedRevision = Math.max(savedRevision, revision);
      update({ saveStatus: savedRevision === dirtyRevision ? 'saved' : 'saving' });
    } catch (error) {
      if (saveGeneration !== generation || revision !== dirtyRevision) return;
      update({ saveStatus: 'error' });
      options.onSaveError?.(errorText(error, 'Could not save the trace project'));
    }
  }

  function resetHistory(): void {
    gestureBefore = null;
    undoStack = [];
    redoStack = [];
  }

  async function open(sheetId: string): Promise<TraceOpenResult> {
    // Keep unsaved edits of the previous project.
    if (cancelSaveTimer || savedRevision !== dirtyRevision) void flushSave();
    stopSaveTimer();
    const openGeneration = ++generation;
    resetHistory();
    dirtyRevision = 0;
    savedRevision = 0;
    update({
      sheetId,
      project: null,
      loading: true,
      selectedRowId: null,
      selectedMarkId: null,
      lastPlacedId: null,
      saveStatus: 'idle',
    });
    try {
      // Do not read a project that is still being written.
      await saveQueue.catch(() => undefined);
      const stored = await storage.load(sheetId);
      if (openGeneration !== generation) return { status: 'stale' };
      if (!stored) {
        update({ loading: false });
        return { status: 'empty' };
      }
      const pageBlobs: Record<string, Blob> = {};
      for (const page of stored.pages) {
        const blob = await storage.loadAsset(page.assetId);
        if (!blob) throw new Error(`The saved image for page ${page.pageNumber} is missing`);
        pageBlobs[page.id] = blob;
      }
      if (openGeneration !== generation) return { status: 'stale' };
      const firstRow = sortedTraceRows(stored).find(row => row.pageId === stored.pages[0]?.id) ?? null;
      update({
        project: stored,
        loading: false,
        selectedRowId: firstRow?.id ?? null,
        palette: firstRow ? { ...state.palette, voice: firstRow.choirVoice } : state.palette,
      });
      return { status: 'ready', project: stored, pageBlobs };
    } catch (error) {
      if (openGeneration !== generation) return { status: 'stale' };
      update({ project: null, loading: false });
      return { status: 'error', message: errorText(error, 'Could not open the saved reference') };
    }
  }

  async function replaceSource(source: TraceSource): Promise<TraceProject | null> {
    const sheetId = state.sheetId;
    if (sheetId === null) throw new Error('No sheet is open');
    cancelGesture();
    await flushSave();
    const sourceGeneration = generation;
    const pages = source.pages.map(({ blob: _blob, ...page }) => page);
    const next = createTraceProject(sheetId, source.name, source.type, pages);
    await storage.replace(next, source.pages.map(page => ({ id: page.assetId, blob: page.blob })));
    if (sourceGeneration !== generation) return null;
    stopSaveTimer();
    resetHistory();
    dirtyRevision = 0;
    savedRevision = 0;
    update({
      project: next,
      selectedRowId: null,
      selectedMarkId: null,
      lastPlacedId: null,
      palette: { ...state.palette, voice: 'soprano' },
      saveStatus: 'saved',
    });
    return next;
  }

  async function rotatePage(
    pageId: string,
    rotate: (blob: Blob) => Promise<{ blob: Blob; width: number; height: number }>,
  ): Promise<Blob | null> {
    cancelGesture();
    await flushSave();
    const rotateGeneration = generation;
    const page = state.project?.pages.find(candidate => candidate.id === pageId);
    if (!page) return null;
    if (state.project?.rows.some(row => row.pageId === pageId)) throw new Error('Remove this page’s rows before rotating it');
    const blob = await storage.loadAsset(page.assetId);
    if (!blob) throw new Error('The page image is missing');
    const rotated = await rotate(blob);
    const project = state.project;
    if (!project || rotateGeneration !== generation) return null;
    const assetId = `trace-${genId()}`;
    const next: TraceProject = {
      ...project,
      pages: project.pages.map(candidate => candidate.id === page.id
        ? { ...candidate, assetId, width: rotated.width, height: rotated.height }
        : candidate),
    };
    await storage.replaceAsset(next, page.assetId, { id: assetId, blob: rotated.blob });
    if (rotateGeneration !== generation) return null;
    // History snapshots still point at the old image.
    resetHistory();
    update({ project: next });
    return rotated.blob;
  }

  async function close(): Promise<void> {
    cancelGesture();
    await flushSave();
  }

  function dispose(): void {
    if (cancelSaveTimer) void flushSave();
    generation += 1;
    listeners.clear();
  }

  // --- history --------------------------------------------------------------

  function undo(): boolean {
    cancelGesture();
    const project = state.project;
    const previous = undoStack[undoStack.length - 1];
    if (!project || !previous) return false;
    redoStack = pushLimited(redoStack, project);
    undoStack = undoStack.slice(0, -1);
    update({ project: previous });
    scheduleSave();
    return true;
  }

  function redo(): boolean {
    cancelGesture();
    const project = state.project;
    const next = redoStack[redoStack.length - 1];
    if (!project || !next) return false;
    undoStack = pushLimited(undoStack, project);
    redoStack = redoStack.slice(0, -1);
    update({ project: next });
    scheduleSave();
    return true;
  }

  // --- selection & palette --------------------------------------------------

  function selectRow(rowId: string): void {
    const row = findRow(rowId);
    if (!row) return;
    const mark = findMark(state.selectedMarkId);
    update({
      selectedRowId: row.id,
      selectedMarkId: mark && mark.rowId !== row.id ? null : state.selectedMarkId,
      palette: { ...state.palette, voice: row.choirVoice },
    });
  }

  function selectMark(markId: string): void {
    const mark = findMark(markId);
    if (!mark) return;
    if (mark.barline) {
      // A barline has no duration or pitch: select it without touching the palette.
      update({ selectedMarkId: mark.id, selectedRowId: mark.rowId });
      return;
    }
    const { voice, ...defaults } = state.palette;
    if (!state.selectedMarkId || !inputDefaults) inputDefaults = defaults;
    const row = findRow(mark.rowId);
    update({
      selectedMarkId: mark.id,
      selectedRowId: mark.rowId,
      palette: {
        voice: row?.choirVoice ?? voice,
        duration: mark.duration,
        accidental: mark.accidental,
        dot: mark.dotted,
        rest: mark.isRest,
        chord: mark.chord,
      },
    });
  }

  function clearMarkSelection(): void {
    update({ selectedMarkId: null });
  }

  function deselect(): void {
    update({ selectedRowId: null, selectedMarkId: null });
  }

  function selectPage(pageId: string): void {
    const project = state.project;
    if (!project) return;
    const row = sortedTraceRows(project).find(candidate => candidate.pageId === pageId);
    update({ selectedRowId: row?.id ?? null, selectedMarkId: null });
  }

  function setVoice(voice: ChoirVoice): void {
    update({ palette: { ...state.palette, voice } });
  }

  /** Change the palette; while a note is inspected, the note changes too (one undo step). */
  function setPalette(palette: TracePalette, markPatch: ((mark: TraceMark) => Partial<TraceMark> | null) | null): void {
    const mark = findMark(state.selectedMarkId);
    const patch = mark && markPatch && !mark.barline ? markPatch(mark) : null;
    if (mark && patch) commit(project => patchMark(project, mark.id, patch), { palette });
    else update({ palette });
  }

  function chooseDuration(duration: Duration): void {
    setPalette({ ...state.palette, duration }, () => ({ duration }));
  }

  function chooseAccidental(accidental: Accidental): void {
    setPalette({ ...state.palette, accidental }, mark => mark.isRest ? null : { accidental });
  }

  function toggleDot(): void {
    const dot = !state.palette.dot;
    setPalette({ ...state.palette, dot }, () => ({ dotted: dot }));
  }

  function toggleRest(): void {
    const rest = !state.palette.rest;
    const accidental = state.palette.accidental;
    setPalette({ ...state.palette, rest }, mark => ({
      isRest: rest,
      chord: false,
      accidental: rest ? '' : accidental,
      staffStep: rest ? MIDDLE_LINE_STEP : mark.staffStep,
    }));
  }

  function toggleChord(): void {
    const chord = !state.palette.chord;
    setPalette({ ...state.palette, chord }, mark => mark.isRest ? null : { chord });
  }

  // --- marks ----------------------------------------------------------------

  function addMark(rowId: string, x: number, staffStep: number): TraceMark | null {
    const row = findRow(rowId);
    if (!row) return null;
    const { duration, dot, rest, accidental, chord } = state.palette;
    const step = rest ? MIDDLE_LINE_STEP : staffStep;
    const mark: TraceMark = {
      id: genId(),
      rowId: row.id,
      x,
      y: rowStepY(row, x, step),
      staffStep: step,
      duration,
      dotted: dot,
      isRest: rest,
      accidental: rest ? '' : accidental,
      chord: chord && !rest,
    };
    commit(project => ({ ...project, marks: [...project.marks, mark] }), { lastPlacedId: mark.id });
    return mark;
  }

  function addBarline(rowId: string, x: number): TraceMark | null {
    const row = findRow(rowId);
    if (!row) return null;
    const bx = Math.max(row.x, Math.min(row.x + row.width, x));
    const mark: TraceMark = {
      id: genId(),
      rowId: row.id,
      x: bx,
      y: rowStepY(row, bx, MIDDLE_LINE_STEP),
      staffStep: MIDDLE_LINE_STEP,
      duration: '4',
      dotted: false,
      isRest: false,
      accidental: '',
      chord: false,
      barline: true,
    };
    commit(project => ({ ...project, marks: [...project.marks, mark] }), { lastPlacedId: mark.id });
    return mark;
  }

  function rowText(rowId: string): string {
    const row = findRow(rowId);
    return row && state.project ? formatRowText(row, state.project.marks) : '';
  }

  function setRowText(rowId: string, text: string): RowTextResult {
    const row = findRow(rowId);
    if (!row || !state.project) return { ok: false, error: 'That row no longer exists' };
    const result = rowMarksFromText(row, text, state.project.marks);
    if (!result.ok) return result;
    commit(
      project => ({ ...project, marks: [...project.marks.filter(mark => mark.rowId !== row.id), ...result.marks] }),
      { selectedRowId: row.id, selectedMarkId: null },
    );
    return result;
  }

  function shiftActivePitch(amount: number): TraceMark | null {
    const mark = activeMark();
    if (!mark || mark.isRest || mark.barline) return null;
    const staffStep = Math.max(MIN_STAFF_STEP, Math.min(MAX_STAFF_STEP, mark.staffStep + amount));
    if (staffStep === mark.staffStep) return null;
    commit(project => patchMark(project, mark.id, { staffStep }));
    return findMark(mark.id);
  }

  function deleteActiveMark(): boolean {
    const mark = activeMark();
    if (!mark) return false;
    return commit(project => ({ ...project, marks: project.marks.filter(candidate => candidate.id !== mark.id) }));
  }

  function stepSelection(direction: 1 | -1): TraceMark | null {
    const project = state.project;
    const reference = activeMark();
    const rowId = reference?.rowId ?? state.selectedRowId;
    if (!project || !rowId) return null;
    const marks = project.marks
      .filter(mark => mark.rowId === rowId)
      .sort((a, b) => a.x - b.x || b.staffStep - a.staffStep);
    if (!marks.length) return null;
    const index = reference ? marks.findIndex(mark => mark.id === reference.id) : -1;
    const target = index === -1 ? (direction > 0 ? 0 : marks.length - 1) : index + direction;
    const next = marks[Math.max(0, Math.min(marks.length - 1, target))];
    selectMark(next.id);
    return next;
  }

  // --- rows -----------------------------------------------------------------

  function addRow(pageId: string, start: PagePoint, end: PagePoint): TraceRow | null {
    if (!state.project) return null;
    const voice = state.palette.voice;
    const targetStaffId = parts.staffIdFor(voice);
    if (!targetStaffId) return null;
    const row = rowFromDrag(start, end, {
      id: genId(),
      pageId,
      choirVoice: voice,
      clef: parts.clefFor(voice),
      targetStaffId,
    });
    commit(project => ({ ...project, rows: [...project.rows, row] }), { selectedRowId: row.id, selectedMarkId: null });
    return row;
  }

  function addDetectedRows(pageId: string, plans: DetectedRowPlan[], replace = false): TraceRow[] {
    if (!state.project) return [];
    const rows: TraceRow[] = [];
    const marks: TraceMark[] = [];
    for (const plan of plans) {
      const targetStaffId = parts.staffIdFor(plan.voice);
      if (!targetStaffId) continue;
      const row = normalizeTraceRow({
        id: genId(),
        pageId,
        x: plan.x,
        y: plan.y,
        width: plan.width,
        height: plan.height,
        tilt: plan.tilt,
        bends: plan.bends.length ? plan.bends : undefined,
        choirVoice: plan.voice,
        clef: plan.clef,
        targetStaffId,
      });
      rows.push(row);
      for (const planned of plan.marks) {
        const staffStep = planned.barline ? MIDDLE_LINE_STEP : Math.max(MIN_STAFF_STEP, Math.min(MAX_STAFF_STEP, planned.staffStep));
        marks.push({
          id: genId(),
          rowId: row.id,
          x: planned.x,
          y: rowStepY(row, planned.x, staffStep),
          staffStep,
          duration: planned.duration,
          dotted: planned.dotted,
          isRest: false,
          accidental: '',
          chord: false,
          ...(planned.barline ? { barline: true } : {}),
        });
      }
    }
    if (!rows.length) return [];
    commit(
      project => {
        const gone = new Set(replace ? project.rows.filter(row => row.pageId === pageId).map(row => row.id) : []);
        return {
          ...project,
          rows: [...project.rows.filter(row => !gone.has(row.id)), ...rows],
          marks: [...project.marks.filter(mark => !gone.has(mark.rowId)), ...marks],
        };
      },
      { selectedRowId: rows[0].id, selectedMarkId: null },
    );
    return rows;
  }

  function updateSelectedRow(patch: Partial<TraceRow>): void {
    const rowId = state.selectedRowId;
    if (!rowId) return;
    commit(project => patchRow(project, rowId, patch));
  }

  function addBend(rowId: string, x?: number): number | null {
    const row = findRow(rowId);
    if (!row) return null;
    const added = addRowBend(row, x ?? longestSectionMiddle(row));
    if (!added) return null;
    commit(project => withRow(project, added.row, syncRowMarks(added.row, project.marks)));
    return added.index;
  }

  function removeBend(rowId: string, index: number): boolean {
    const row = findRow(rowId);
    if (!row?.bends?.[index]) return false;
    const next = removeRowBend(row, index);
    return commit(project => withRow(project, next, syncRowMarks(next, project.marks)));
  }

  function changeRowVoice(voice: ChoirVoice): void {
    const row = findRow(state.selectedRowId);
    update({ palette: { ...state.palette, voice } });
    if (!row) return;
    updateSelectedRow({
      choirVoice: voice,
      clef: parts.clefFor(voice),
      targetStaffId: parts.staffIdFor(voice) ?? row.targetStaffId,
    });
  }

  function deleteSelectedRow(): boolean {
    const rowId = state.selectedRowId;
    if (!rowId) return false;
    return commit(project => ({
      ...project,
      rows: project.rows.filter(row => row.id !== rowId),
      marks: project.marks.filter(mark => mark.rowId !== rowId),
    }), { selectedRowId: null, selectedMarkId: null });
  }

  // --- drags ----------------------------------------------------------------

  function beginGesture(): void {
    if (gestureBefore) endGesture();
    gestureBefore = state.project;
  }

  function gestureBase(): TraceProject | null {
    if (!gestureBefore) beginGesture();
    return gestureBefore;
  }

  function dragRow(rowId: string, dx: number, dy: number): void {
    const before = gestureBase();
    const project = state.project;
    const original = findRow(rowId, before);
    if (!before || !project || !original) return;
    const moved = moveRow(original, dx, dy);
    preview(withRow(project, moved, syncRowMarks(moved, before.marks, moved.x - original.x)));
  }

  function dragRowHandle(rowId: string, handle: RowHandle, point: PagePoint): void {
    const before = gestureBase();
    const project = state.project;
    const original = findRow(rowId, before);
    if (!before || !project || !original) return;
    const resized = resizeRowWithHandle(original, handle, point);
    preview(withRow(project, resized, syncRowMarks(resized, before.marks)));
  }

  function dragMark(markId: string, point: PagePoint): TraceMark | null {
    gestureBase();
    const project = state.project;
    const mark = findMark(markId);
    const row = mark ? findRow(mark.rowId) : null;
    if (!project || !mark || !row) return null;
    const snapped = snapPointToRow(row, point.x, point.y);
    const staffStep = mark.isRest || mark.barline ? MIDDLE_LINE_STEP : snapped.staffStep;
    const moved = { ...mark, x: snapped.x, staffStep, y: rowStepY(row, snapped.x, staffStep) };
    preview({ ...project, marks: project.marks.map(candidate => candidate.id === mark.id ? moved : candidate) });
    return moved;
  }

  function endGesture(): boolean {
    const before = gestureBefore;
    gestureBefore = null;
    const project = state.project;
    if (!before || !project || sameContent(before, project)) return false;
    undoStack = pushLimited(undoStack, before);
    redoStack = [];
    update({});
    scheduleSave();
    return true;
  }

  function cancelGesture(): void {
    const before = gestureBefore;
    gestureBefore = null;
    if (before) update({ project: before });
  }

  // --- apply ----------------------------------------------------------------

  function staffUpdates(
    times: BarTimes,
    voiceOf: (row: TraceRow) => 1 | 2,
    staffIds?: ReadonlySet<string>,
    options: TraceToNotesOptions = {},
  ): TraceStaffUpdate[] {
    const project = state.project;
    if (!project) return [];
    return traceProjectToStaffUpdates(project, times, voiceOf, options)
      .filter(update => !staffIds || staffIds.has(update.staffId));
  }

  return {
    get state() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      listener(state);
      return () => listeners.delete(listener);
    },
    open,
    replaceSource,
    rotatePage,
    flushSave,
    close,
    dispose,
    undo,
    redo,
    selectRow,
    selectMark,
    clearMarkSelection,
    deselect,
    selectPage,
    setVoice,
    chooseDuration,
    chooseAccidental,
    toggleDot,
    toggleRest,
    toggleChord,
    addMark,
    shiftActivePitch,
    deleteActiveMark,
    stepSelection,
    addRow,
    addDetectedRows,
    updateSelectedRow,
    changeRowVoice,
    deleteSelectedRow,
    beginGesture,
    dragRow,
    dragRowHandle,
    dragMark,
    endGesture,
    cancelGesture,
    staffUpdates,
    addBarline,
    rowText,
    setRowText,
    addBend,
    removeBend,
  };
}
