import { hasBarChanges } from '$lib/bar-changes';
import {
  CHOIR_VOICES,
  barChanges,
  choirVoiceClef,
  durationToBeats,
  genId,
  getMeasureCapacity,
  keyAt,
  packIntoMeasures,
  staffStepToNote,
  tempoAt,
  timeAt,
  type Accidental,
  type ChoirVoice,
  type Clef,
  type Duration,
  type Measure,
  type Note,
  type Sheet,
  type Staff,
  type TimeSignature,
} from '$lib/music';

/**
 * v1: a row was an axis-aligned rectangle with the five staff lines drawn at
 *     20%..80% of its height.
 * v2: `y` is the top staff line at the row's left edge, `height` is the
 *     distance from the top to the bottom staff line and `tilt` is how much
 *     lower (positive) the lines are at the right edge than at the left edge.
 */
export const TRACE_PROJECT_VERSION = 2 as const;

/** Lowest / highest staff step a mark can snap to (ledger lines included). */
export const MIN_STAFF_STEP = -8;
export const MAX_STAFF_STEP = 16;
/** Staff step of the middle staff line (used for rests). */
export const MIDDLE_LINE_STEP = 4;

const MIN_ROW_WIDTH = 0.02;
const MIN_ROW_HEIGHT = 0.004;
const MAX_ROW_HEIGHT = 0.5;
const MAX_TILT = 0.25;
/** A chord mark tapped slightly left of its root (normalized page width) still joins it. */
export const CHORD_X_TOLERANCE = 0.015;

export interface TracePage {
  id: string;
  assetId: string;
  width: number;
  height: number;
  pageNumber: number;
}

export interface TraceRow {
  id: string;
  pageId: string;
  /** Left edge of the staff (normalized page width). */
  x: number;
  /** Top staff line at the left edge (normalized page height). */
  y: number;
  width: number;
  /** Distance from the top staff line to the bottom staff line. */
  height: number;
  /** Vertical offset of the lines at the right edge relative to the left edge. */
  tilt: number;
  /**
   * Bend points of the top staff line between the two ends (page coordinates,
   * left to right), for staves that curve on a photographed page. The lines run
   * straight from point to point; each section can take its own direction.
   */
  bends?: PagePoint[];
  choirVoice: ChoirVoice;
  clef: Clef;
  targetStaffId: string;
}

export interface TraceMark {
  id: string;
  rowId: string;
  x: number;
  /** Cached display position; the pitch is always derived from staffStep + row clef. */
  y: number;
  staffStep: number;
  duration: Duration;
  dotted: boolean;
  isRest: boolean;
  accidental: Accidental;
  chord: boolean;
  /** A barline drawn on the picture: measures split here instead of by counting beats. */
  barline?: boolean;
}

export interface TraceProject {
  version: typeof TRACE_PROJECT_VERSION;
  sheetId: string;
  sourceName: string;
  sourceType: 'image' | 'pdf';
  pages: TracePage[];
  rows: TraceRow[];
  marks: TraceMark[];
  updatedAt: number;
}

export interface TraceStaffUpdate {
  staffId: string;
  /** Notation voice the notes belong to (2 = lower voice of a merged staff). */
  voice: 1 | 2;
  measures: Measure[];
}

/** The four corners, plus `b0`, `b1`… for the bend points of the top line. */
export type RowHandle = 'tl' | 'tr' | 'bl' | 'br' | `b${number}`;

/** Closest a bend point may sit to an end or another bend (normalized page width). */
const MIN_BEND_GAP = 0.01;

export interface PagePoint {
  x: number;
  y: number;
}

function finite(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function clamp01(value: number): number {
  return clamp(Number.isFinite(value) ? value : 0, 0, 1);
}

export function clampStaffStep(step: number): number {
  return clamp(Math.round(finite(step)), MIN_STAFF_STEP, MAX_STAFF_STEP);
}

export function createTraceProject(
  sheetId: string,
  sourceName: string,
  sourceType: 'image' | 'pdf',
  pages: TracePage[],
): TraceProject {
  return {
    version: TRACE_PROJECT_VERSION,
    sheetId,
    sourceName,
    sourceType,
    pages,
    rows: [],
    marks: [],
    updatedAt: Date.now(),
  };
}

export function normalizeTraceRow(row: TraceRow): TraceRow {
  const width = clamp(finite(row.width, MIN_ROW_WIDTH), MIN_ROW_WIDTH, 1);
  const x = clamp(finite(row.x), 0, 1 - width);
  const height = clamp(finite(row.height, MIN_ROW_HEIGHT), MIN_ROW_HEIGHT, MAX_ROW_HEIGHT);
  const tilt = clamp(finite(row.tilt), -MAX_TILT, MAX_TILT);
  // Keep both ends of the top and bottom lines on the page.
  const minY = Math.max(0, -tilt);
  const maxY = Math.min(1 - height, 1 - height - tilt);
  const y = clamp(finite(row.y), minY, Math.max(minY, maxY));
  const right = x + width;
  const bends: PagePoint[] = [];
  for (const bend of [...(row.bends ?? [])].sort((a, b) => a.x - b.x)) {
    const bx = finite(bend.x, -1);
    const previous = bends[bends.length - 1]?.x ?? x;
    if (bx < previous + MIN_BEND_GAP || bx > right - MIN_BEND_GAP) continue;
    bends.push({ x: bx, y: clamp(finite(bend.y), 0, 1 - height) });
  }
  const next: TraceRow = { ...row, x, y, width, height, tilt };
  if (bends.length) next.bends = bends;
  else delete next.bends;
  return next;
}

/** The top staff line as a polyline: left end, bend points, right end. */
export function rowTopPoints(row: TraceRow): PagePoint[] {
  return [{ x: row.x, y: row.y }, ...(row.bends ?? []), { x: row.x + row.width, y: row.y + row.tilt }];
}

/** Staff line k (0 = top, 4 = bottom; outside 0..4 for ledger guides) as a polyline. */
export function rowLinePoints(row: TraceRow, line: number): PagePoint[] {
  return rowTopPoints(row).map(point => ({ x: point.x, y: point.y + (line * row.height) / 4 }));
}

/** A bend point on the top line at page x, keeping the line where it is (drag it afterwards). */
export function addRowBend(row: TraceRow, pageX: number): { row: TraceRow; index: number } | null {
  const x = clamp(pageX, row.x, row.x + row.width);
  const points = rowTopPoints(row);
  if (points.some(point => Math.abs(point.x - x) < MIN_BEND_GAP)) return null;
  const bends = [...(row.bends ?? []), { x, y: rowTopAt(row, x) }].sort((a, b) => a.x - b.x);
  const next = normalizeTraceRow({ ...row, bends });
  const index = next.bends?.findIndex(bend => bend.x === x) ?? -1;
  return index === -1 ? null : { row: next, index };
}

export function removeRowBend(row: TraceRow, index: number): TraceRow {
  return normalizeTraceRow({ ...row, bends: (row.bends ?? []).filter((_, i) => i !== index) });
}

/** Where a new bend goes when none is pointed at: the middle of the longest section. */
export function longestSectionMiddle(row: TraceRow): number {
  const points = rowTopPoints(row);
  let best = { length: -1, x: row.x + row.width / 2 };
  for (let i = 1; i < points.length; i++) {
    const length = points[i].x - points[i - 1].x;
    if (length > best.length) best = { length, x: (points[i].x + points[i - 1].x) / 2 };
  }
  return best.x;
}

/** Fraction (0..1) of the way along the row at page x. */
export function rowProgress(row: TraceRow, pageX: number): number {
  return clamp((pageX - row.x) / Math.max(row.width, 1e-6), 0, 1);
}

/** y of the top staff line at page x (straight between the ends and bend points). */
export function rowTopAt(row: TraceRow, pageX: number): number {
  if (!row.bends?.length) return row.y + row.tilt * rowProgress(row, pageX);
  const points = rowTopPoints(row);
  const x = clamp(pageX, row.x, row.x + row.width);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (x <= b.x || i === points.length - 1) {
      const t = b.x - a.x > 1e-9 ? (x - a.x) / (b.x - a.x) : 0;
      return a.y + (b.y - a.y) * clamp(t, 0, 1);
    }
  }
  return row.y;
}

/** y of staff line k (0 = top, 4 = bottom) at page x. */
export function rowLineY(row: TraceRow, pageX: number, line: number): number {
  return rowTopAt(row, pageX) + (line * row.height) / 4;
}

/** y of a staff step (0 = bottom line, 8 = top line, half a line spacing per step) at page x. */
export function rowStepY(row: TraceRow, pageX: number, staffStep: number): number {
  return rowTopAt(row, pageX) + row.height - (staffStep * row.height) / 8;
}

/** Fractional staff step under a page point (unclamped, unrounded). */
export function rowStepAt(row: TraceRow, pageX: number, pageY: number): number {
  const bottom = rowTopAt(row, pageX) + row.height;
  return (bottom - pageY) / Math.max(row.height / 8, 1e-6);
}

/**
 * Whether a point falls inside the row's clickable region: the staff itself
 * plus `margin` staff heights above and below (ledger-line territory).
 */
export function rowContainsPoint(row: TraceRow, pageX: number, pageY: number, margin = 1, xTolerance = 0.01): boolean {
  if (pageX < row.x - xTolerance || pageX > row.x + row.width + xTolerance) return false;
  const top = rowTopAt(row, pageX);
  return pageY >= top - row.height * margin && pageY <= top + row.height * (1 + margin);
}

/** Vertical distance (page units) from a point to the row's middle line. */
export function rowCenterDistance(row: TraceRow, pageX: number, pageY: number): number {
  return Math.abs(pageY - rowLineY(row, pageX, 2));
}

/** The row whose clickable region contains the point, nearest middle line first. */
export function pickRowAtPoint(rows: TraceRow[], pageX: number, pageY: number, margin = 1): TraceRow | null {
  let best: TraceRow | null = null;
  let bestDistance = Infinity;
  for (const row of rows) {
    if (!rowContainsPoint(row, pageX, pageY, margin)) continue;
    const distance = rowCenterDistance(row, pageX, pageY);
    if (distance < bestDistance) {
      best = row;
      bestDistance = distance;
    }
  }
  return best;
}

export function snapPointToRow(
  row: TraceRow,
  pageX: number,
  pageY: number,
): { x: number; y: number; staffStep: number; noteName: Note['noteName']; octave: number } {
  const normalized = normalizeTraceRow(row);
  const x = clamp(pageX, normalized.x, normalized.x + normalized.width);
  const staffStep = clampStaffStep(rowStepAt(normalized, x, pageY));
  const y = rowStepY(normalized, x, staffStep);
  const pitch = staffStepToNote(staffStep, normalized.clef);
  return { x, y, staffStep, noteName: pitch.name, octave: pitch.octave };
}

/** Where a mark is drawn: its x and the y of its staff step (middle line for rests). */
export function markPoint(row: TraceRow, mark: Pick<TraceMark, 'x' | 'staffStep' | 'isRest' | 'barline'>): PagePoint {
  return { x: mark.x, y: rowStepY(row, mark.x, mark.isRest || mark.barline ? MIDDLE_LINE_STEP : mark.staffStep) };
}

/** Ledger-line steps needed to display a note at `staffStep`. */
export function ledgerSteps(staffStep: number): number[] {
  const steps: number[] = [];
  for (let step = -2; step >= staffStep; step -= 2) steps.push(step);
  for (let step = 10; step <= staffStep; step += 2) steps.push(step);
  return steps;
}

export function markPitch(row: TraceRow, mark: TraceMark): { noteName: Note['noteName']; octave: number } {
  const pitch = staffStepToNote(mark.staffStep, row.clef);
  return { noteName: pitch.name, octave: pitch.octave };
}

/**
 * Build a row from the draw gesture: from the top staff line's left end to the
 * bottom staff line's right end. Direction does not matter; tilt starts at 0.
 */
export function rowFromDrag(
  start: PagePoint,
  end: PagePoint,
  base: Omit<TraceRow, 'x' | 'y' | 'width' | 'height' | 'tilt'>,
): TraceRow {
  return normalizeTraceRow({
    ...base,
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
    tilt: 0,
  });
}

/** Page positions of the row handles: four corners and one per bend point. */
export function rowHandlePoints(row: TraceRow): Partial<Record<RowHandle, PagePoint>> {
  const right = row.x + row.width;
  const handles: Partial<Record<RowHandle, PagePoint>> = {
    tl: { x: row.x, y: row.y },
    tr: { x: right, y: row.y + row.tilt },
    bl: { x: row.x, y: row.y + row.height },
    br: { x: right, y: row.y + row.tilt + row.height },
  };
  (row.bends ?? []).forEach((bend, index) => { handles[`b${index}`] = bend; });
  return handles;
}

export function bendIndexOf(handle: RowHandle): number | null {
  return handle.startsWith('b') && handle !== 'bl' && handle !== 'br' ? Number(handle.slice(1)) : null;
}

/**
 * Drag a handle of `original` to `point`.
 * - tl / tr move that end of the top line (tr changes width + tilt; tl keeps the right end fixed).
 * - bl / br change the staff height and that side's x / width.
 */
export function resizeRowWithHandle(original: TraceRow, handle: RowHandle, point: PagePoint): TraceRow {
  const bendIndex = bendIndexOf(handle);
  if (bendIndex !== null) {
    // A bend point moves freely between its neighbours; the sections either side follow it.
    const points = rowTopPoints(original);
    const before = points[bendIndex];
    const after = points[bendIndex + 2];
    if (!before || !after) return original;
    const x = clamp(point.x, before.x + MIN_BEND_GAP, after.x - MIN_BEND_GAP);
    const bends = (original.bends ?? []).map((bend, i) => i === bendIndex ? { x, y: point.y } : bend);
    return normalizeTraceRow({ ...original, bends });
  }
  const right = original.x + original.width;
  const rightTop = original.y + original.tilt;
  let { x, y, width, height, tilt } = original;

  if (handle === 'tl') {
    x = Math.min(point.x, right - MIN_ROW_WIDTH);
    width = right - x;
    y = point.y;
    tilt = rightTop - y;
  } else if (handle === 'tr') {
    width = Math.max(MIN_ROW_WIDTH, point.x - original.x);
    tilt = point.y - original.y;
  } else if (handle === 'bl') {
    x = Math.min(point.x, right - MIN_ROW_WIDTH);
    width = right - x;
    height = Math.max(MIN_ROW_HEIGHT, point.y - original.y);
  } else {
    width = Math.max(MIN_ROW_WIDTH, point.x - original.x);
    height = Math.max(MIN_ROW_HEIGHT, point.y - rightTop);
  }

  return normalizeTraceRow({ ...original, x, y, width, height, tilt });
}

/** Move a row (and keep it on the page). */
export function moveRow(original: TraceRow, dx: number, dy: number): TraceRow {
  // Keep the whole row (bends included) on the page while dragging.
  const points = rowTopPoints(original);
  const minDx = -Math.min(...points.map(p => p.x));
  const maxDx = 1 - Math.max(...points.map(p => p.x));
  const minDy = -Math.min(...points.map(p => p.y));
  const maxDy = 1 - original.height - Math.max(...points.map(p => p.y));
  const mx = clamp(dx, minDx, Math.max(minDx, maxDx));
  const my = clamp(dy, minDy, Math.max(minDy, maxDy));
  return normalizeTraceRow({
    ...original,
    x: original.x + mx,
    y: original.y + my,
    bends: original.bends?.map(bend => ({ x: bend.x + mx, y: bend.y + my })),
  });
}

/** Refresh cached mark positions after their row changed. */
export function syncRowMarks(row: TraceRow, marks: TraceMark[], dx = 0): TraceMark[] {
  return marks.map(mark => {
    if (mark.rowId !== row.id) return mark;
    const x = clamp(mark.x + dx, row.x, row.x + row.width);
    return { ...mark, x, y: markPoint(row, { ...mark, x }).y };
  });
}

/** One time signature for every bar, or the one that holds in each bar of the score (0-based). */
export type BarTimes = TimeSignature | ((bar: number) => TimeSignature);

/**
 * Turn the marks of one row into measures.
 * Marks are read left to right (by x, which is the position along the row even
 * when it is tilted). A chord mark stacks on the closest onset to its left
 * (with a small tolerance for imprecise taps). Measures are packed by the time
 * signature of the bar they become: a note that does not fit starts a new measure.
 */
export interface TraceToNotesOptions {
  /** Give each note its mark's id (for previews that point back at the picture). */
  keepMarkIds?: boolean;
  /** The bar of the score the row starts in (0-based). */
  firstBar?: number;
}

export function rowMarksToMeasures(
  row: TraceRow,
  marks: TraceMark[],
  times: BarTimes,
  options: TraceToNotesOptions = {},
): Measure[] {
  const firstBar = options.firstBar ?? 0;
  const capacityOf = (bar: number) => getMeasureCapacity(typeof times === 'function' ? times(firstBar + bar) : times);
  const rowMarks = marks.filter(mark => mark.rowId === row.id && !mark.barline);
  if (!rowMarks.length) return [];
  const barlineXs = marks.filter(mark => mark.rowId === row.id && mark.barline).map(mark => mark.x).sort((a, b) => a - b);

  const byX = (a: TraceMark, b: TraceMark) => a.x - b.x || b.staffStep - a.staffStep;
  const isChordMark = (mark: TraceMark) => mark.chord && !mark.isRest;
  const groups = rowMarks
    .filter(mark => !isChordMark(mark))
    .sort(byX)
    .map(root => ({ root, stacked: [] as TraceMark[] }));

  for (const chordMark of rowMarks.filter(isChordMark).sort(byX)) {
    let target: (typeof groups)[number] | undefined;
    for (const group of groups) {
      if (group.root.x <= chordMark.x + CHORD_X_TOLERANCE) target = group;
      else break;
    }
    if (target && !target.root.isRest) {
      target.stacked.push(chordMark);
    } else {
      // Nothing to stack on: it becomes its own onset.
      const index = groups.findIndex(group => group.root.x > chordMark.x);
      const group = { root: { ...chordMark, chord: false }, stacked: [] as TraceMark[] };
      if (index === -1) groups.push(group);
      else groups.splice(index, 0, group);
    }
  }

  const toNote = (mark: TraceMark, chord: boolean): Note => {
    const pitch = markPitch(row, mark);
    return {
      id: options.keepMarkIds ? mark.id : genId(),
      noteName: pitch.noteName,
      accidental: mark.isRest ? '' : mark.accidental,
      octave: pitch.octave,
      duration: mark.duration,
      dotted: mark.dotted,
      isRest: mark.isRest,
      chord: chord || undefined,
    };
  };

  // Barlines on the picture decide the measures (a pickup stays short); beats are
  // counted only inside a bar that holds too much, or when no barlines were drawn.
  const bars: Array<typeof groups> = [[]];
  let nextBarline = 0;
  for (const group of groups) {
    while (nextBarline < barlineXs.length && barlineXs[nextBarline] < group.root.x) {
      bars.push([]);
      nextBarline += 1;
    }
    bars[bars.length - 1].push(group);
  }

  const packed: Array<typeof groups> = [];
  for (const bar of bars) {
    const before = packed.length;
    if (bar.length) packed.push(...packIntoMeasures(bar, group => durationToBeats(group.root.duration, group.root.dotted), index => capacityOf(before + index)));
  }
  return packed.map(measureGroups => ({
    id: genId(),
    notes: measureGroups.flatMap(group => [
      toNote(group.root, false),
      ...group.stacked.map(stacked => toNote({ ...stacked, duration: group.root.duration, dotted: group.root.dotted }, true)),
    ]),
  }));
}

export function sortedTraceRows(project: TraceProject): TraceRow[] {
  const pageOrder = new Map(project.pages.map((page, index) => [page.id, index]));
  return [...project.rows].sort((a, b) =>
    (pageOrder.get(a.pageId) ?? 0) - (pageOrder.get(b.pageId) ?? 0)
    || a.y - b.y
    || a.x - b.x
  );
}

/** Where a row lands in the score, and the measures its marks make there. */
export interface TraceRowPlace {
  row: TraceRow;
  /** Notation voice the notes belong to. */
  voice: 1 | 2;
  /** The bar its first note goes to (0-based): the rows of a part follow one another from bar 1 on. */
  firstBar: number;
  measures: Measure[];
}

/** Every row with the bars it lands on, in reading order. A row without notes yet: where they will go. */
export function traceRowPlaces(
  project: TraceProject,
  times: BarTimes,
  voiceOf: (row: TraceRow) => 1 | 2 = () => 1,
  options: TraceToNotesOptions = {},
): TraceRowPlace[] {
  const nextBar = new Map<string, number>();
  return sortedTraceRows(project).map(row => {
    const voice = voiceOf(row);
    const part = `${row.targetStaffId}|${voice}`;
    const firstBar = nextBar.get(part) ?? 0;
    const measures = rowMarksToMeasures(row, project.marks, times, { ...options, firstBar });
    nextBar.set(part, firstBar + measures.length);
    return { row, voice, firstBar, measures };
  });
}

export function traceProjectToStaffUpdates(
  project: TraceProject,
  times: BarTimes,
  voiceOf: (row: TraceRow) => 1 | 2 = () => 1,
  options: TraceToNotesOptions = {},
): TraceStaffUpdate[] {
  const updates = new Map<string, TraceStaffUpdate>();
  for (const { row, voice, measures } of traceRowPlaces(project, times, voiceOf, options)) {
    if (!measures.length) continue;
    const key = `${row.targetStaffId}|${voice}`;
    const update = updates.get(key) ?? { staffId: row.targetStaffId, voice, measures: [] };
    update.measures = [...update.measures, ...measures];
    updates.set(key, update);
  }
  return [...updates.values()];
}

/** The bar of the score a mark's note is in. Needs places made with `keepMarkIds`. */
export function barOfMark(places: TraceRowPlace[], mark: Pick<TraceMark, 'id' | 'rowId'>): number {
  const place = places.find(candidate => candidate.row.id === mark.rowId);
  if (!place) return 0;
  return place.firstBar + Math.max(0, place.measures.findIndex(measure => measure.notes.some(note => note.id === mark.id)));
}

/** The first bar a page adds to: after the longest part traced on the pages before it. */
export function firstBarOfPage(project: TraceProject, places: TraceRowPlace[], pageId: string): number {
  const page = project.pages.findIndex(candidate => candidate.id === pageId);
  const earlier = new Set(project.pages.slice(0, Math.max(0, page)).map(candidate => candidate.id));
  return Math.max(0, ...places.filter(place => earlier.has(place.row.pageId)).map(place => place.firstBar + place.measures.length));
}

/**
 * Traced measures alone on their staff, as a score to show or play: it opens with what
 * holds in bar `firstBar`, and changes where the score does.
 */
export function tracedExcerpt(sheet: Sheet, staff: Staff, firstBar: number, measures: Measure[]): Sheet {
  if (!hasBarChanges(sheet)) return { ...sheet, staves: [{ ...staff, measures }] };
  const { pickup, ...rest } = sheet;
  const bars = sheet.staves[0].measures;
  return {
    ...rest,
    ...(pickup && firstBar === 0 ? { pickup } : {}),
    keySignature: keyAt(sheet, firstBar),
    timeSignature: timeAt(sheet, firstBar),
    tempo: tempoAt(sheet, firstBar),
    staves: [{
      ...staff,
      measures: measures.map((measure, index) => ({ ...measure, ...(index > 0 ? barChanges(bars[firstBar + index]) : {}) })),
    }],
  };
}

// ---------------------------------------------------------------------------
// Migration
// ---------------------------------------------------------------------------

type Raw = Record<string, unknown>;

function isObject(value: unknown): value is Raw {
  return typeof value === 'object' && value !== null;
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

const VOICES = CHOIR_VOICES;
const DURATIONS: Duration[] = ['1', '2', '4', '8', '16'];
const ACCIDENTALS: Accidental[] = ['', '#', 'b', 'n'];

/**
 * Bring a stored project (any version) to the current shape.
 * v1 rows: the staff lines sat at 20%..80% of the rectangle, so
 * newY = y + 0.2h and newHeight = 0.6h. Marks keep x / staffStep (their
 * snapped y lands on the same spot under the new geometry).
 */
export function normalizeTraceProject(raw: unknown): TraceProject {
  const source: Raw = isObject(raw) ? raw : {};
  const version = finite(source.version, 1);
  const legacy = version < 2;

  const pages: TracePage[] = (Array.isArray(source.pages) ? source.pages : [])
    .filter(isObject)
    .map((page, index) => ({
      id: str(page.id, `page-${index + 1}`),
      assetId: str(page.assetId),
      width: Math.max(1, finite(page.width, 1)),
      height: Math.max(1, finite(page.height, 1)),
      pageNumber: finite(page.pageNumber, index + 1),
    }));
  const pageIds = new Set(pages.map(page => page.id));

  const rows: TraceRow[] = (Array.isArray(source.rows) ? source.rows : [])
    .filter(isObject)
    .filter(row => pageIds.has(str(row.pageId)))
    .map(row => {
      const choirVoice = VOICES.includes(row.choirVoice as ChoirVoice) ? row.choirVoice as ChoirVoice : 'soprano';
      const y = finite(row.y);
      const height = finite(row.height, 0.05);
      return normalizeTraceRow({
        id: str(row.id) || genId(),
        pageId: str(row.pageId),
        x: finite(row.x),
        y: legacy ? y + height * 0.2 : y,
        width: finite(row.width, 0.5),
        height: legacy ? height * 0.6 : height,
        tilt: legacy ? 0 : finite(row.tilt),
        bends: Array.isArray(row.bends)
          ? row.bends.filter(isObject).map(bend => ({ x: finite(bend.x, -1), y: finite(bend.y) }))
          : undefined,
        choirVoice,
        clef: typeof row.clef === 'string' ? row.clef as Clef : choirVoiceClef(choirVoice),
        targetStaffId: str(row.targetStaffId),
      });
    });
  const rowsById = new Map(rows.map(row => [row.id, row]));

  const marks: TraceMark[] = (Array.isArray(source.marks) ? source.marks : [])
    .filter(isObject)
    .filter(mark => rowsById.has(str(mark.rowId)))
    .map(mark => {
      const row = rowsById.get(str(mark.rowId))!;
      const barline = mark.barline === true;
      const isRest = mark.isRest === true && !barline;
      const staffStep = barline ? MIDDLE_LINE_STEP : clampStaffStep(finite(mark.staffStep));
      const x = clamp(finite(mark.x, row.x), row.x, row.x + row.width);
      return {
        ...(barline ? { barline: true } : {}),
        id: str(mark.id) || genId(),
        rowId: row.id,
        x,
        y: rowStepY(row, x, isRest ? MIDDLE_LINE_STEP : staffStep),
        staffStep,
        duration: DURATIONS.includes(mark.duration as Duration) ? mark.duration as Duration : '4',
        dotted: mark.dotted === true,
        isRest,
        accidental: ACCIDENTALS.includes(mark.accidental as Accidental) ? mark.accidental as Accidental : '',
        chord: mark.chord === true && !isRest && !barline,
      };
    });

  return {
    version: TRACE_PROJECT_VERSION,
    sheetId: str(source.sheetId),
    sourceName: str(source.sourceName, 'Reference'),
    sourceType: source.sourceType === 'pdf' ? 'pdf' : 'image',
    pages,
    rows,
    marks,
    updatedAt: finite(source.updatedAt, Date.now()),
  };
}
