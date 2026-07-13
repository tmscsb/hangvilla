import {
  durationToBeats,
  genId,
  getMeasureCapacity,
  staffStepToNote,
  type Accidental,
  type ChoirVoice,
  type Clef,
  type Duration,
  type Measure,
  type Note,
} from '$lib/music';

export const TRACE_PROJECT_VERSION = 1 as const;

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
  x: number;
  y: number;
  width: number;
  height: number;
  choirVoice: ChoirVoice;
  clef: Clef;
  targetStaffId: string;
}

export interface TraceMark {
  id: string;
  rowId: string;
  x: number;
  y: number;
  staffStep: number;
  duration: Duration;
  dotted: boolean;
  isRest: boolean;
  accidental: Accidental;
  chord: boolean;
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
  measures: Measure[];
}

export function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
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
  const x = clamp01(row.x);
  const y = clamp01(row.y);
  const width = Math.max(0.02, Math.min(1 - x, row.width));
  const height = Math.max(0.03, Math.min(1 - y, row.height));
  return { ...row, x, y, width, height };
}

export function snapPointToRow(
  row: TraceRow,
  pageX: number,
  pageY: number,
): { x: number; y: number; staffStep: number; noteName: Note['noteName']; octave: number } {
  const normalized = normalizeTraceRow(row);
  const x = Math.max(normalized.x, Math.min(normalized.x + normalized.width, pageX));
  const lineSpacing = normalized.height * 0.15;
  const bottomLineY = normalized.y + normalized.height * 0.8;
  const halfStep = Math.max(0.0001, lineSpacing / 2);
  const staffStep = Math.max(-8, Math.min(16, Math.round((bottomLineY - pageY) / halfStep)));
  const y = bottomLineY - staffStep * halfStep;
  const pitch = staffStepToNote(staffStep, normalized.clef);
  return { x, y, staffStep, noteName: pitch.name, octave: pitch.octave };
}

export function markPitch(row: TraceRow, mark: TraceMark): { noteName: Note['noteName']; octave: number } {
  const pitch = staffStepToNote(mark.staffStep, row.clef);
  return { noteName: pitch.name, octave: pitch.octave };
}

export function rowMarksToMeasures(
  row: TraceRow,
  marks: TraceMark[],
  timeSignature: [number, number],
): Measure[] {
  const capacity = getMeasureCapacity(timeSignature);
  const ordered = marks
    .filter(mark => mark.rowId === row.id)
    .sort((a, b) => a.x - b.x || a.y - b.y);
  if (!ordered.length) return [];

  const measures: Measure[] = [{ id: genId(), notes: [] }];
  let used = 0;
  let hasOnset = false;

  for (const mark of ordered) {
    const chord = mark.chord && hasOnset && !mark.isRest;
    const beats = durationToBeats(mark.duration, mark.dotted);
    if (!chord && used > 0 && used + beats > capacity + 0.001) {
      measures.push({ id: genId(), notes: [] });
      used = 0;
      hasOnset = false;
    }

    const pitch = markPitch(row, mark);
    measures[measures.length - 1].notes.push({
      id: genId(),
      noteName: pitch.noteName,
      accidental: mark.isRest ? '' : mark.accidental,
      octave: pitch.octave,
      duration: mark.duration,
      dotted: mark.dotted,
      isRest: mark.isRest,
      chord: chord || undefined,
    });
    if (!chord) {
      used += beats;
      hasOnset = true;
    }
  }

  return measures;
}

export function sortedTraceRows(project: TraceProject): TraceRow[] {
  const pageOrder = new Map(project.pages.map((page, index) => [page.id, index]));
  return [...project.rows].sort((a, b) =>
    (pageOrder.get(a.pageId) ?? 0) - (pageOrder.get(b.pageId) ?? 0)
    || a.y - b.y
    || a.x - b.x
  );
}

export function traceProjectToStaffUpdates(
  project: TraceProject,
  timeSignature: [number, number],
): TraceStaffUpdate[] {
  const updates = new Map<string, Measure[]>();
  for (const row of sortedTraceRows(project)) {
    const measures = rowMarksToMeasures(row, project.marks, timeSignature);
    if (!measures.length) continue;
    updates.set(row.targetStaffId, [...(updates.get(row.targetStaffId) ?? []), ...measures]);
  }
  return [...updates].map(([staffId, measures]) => ({ staffId, measures }));
}
