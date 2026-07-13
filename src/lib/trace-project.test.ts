import { describe, expect, test } from 'bun:test';
import { createNewSheet } from './music';
import {
  createTraceProject,
  markPitch,
  rowMarksToMeasures,
  snapPointToRow,
  sortedTraceRows,
  traceProjectToStaffUpdates,
  type TraceMark,
  type TraceRow,
} from './trace-project';

const row: TraceRow = {
  id: 'row-1',
  pageId: 'page-1',
  x: 0.1,
  y: 0.2,
  width: 0.8,
  height: 0.2,
  choirVoice: 'soprano',
  clef: 'treble',
  targetStaffId: 'staff-1',
};

function mark(overrides: Partial<TraceMark> = {}): TraceMark {
  return {
    id: Math.random().toString(36),
    rowId: row.id,
    x: 0.2,
    y: 0.36,
    staffStep: 0,
    duration: '4',
    dotted: false,
    isRest: false,
    accidental: '',
    chord: false,
    ...overrides,
  };
}

describe('manual trace project', () => {
  test('snaps row positions to treble staff pitches', () => {
    const bottomLine = snapPointToRow(row, 0.4, row.y + row.height * 0.8);
    expect(bottomLine.staffStep).toBe(0);
    expect(bottomLine.noteName).toBe('E');
    expect(bottomLine.octave).toBe(4);
  });

  test('recomputes pitch when a row clef changes', () => {
    const bassRow = { ...row, clef: 'bass' as const };
    expect(markPitch(bassRow, mark({ staffStep: 0 }))).toEqual({ noteName: 'G', octave: 2 });
  });

  test('packs durations into measures and preserves explicit chords', () => {
    const marks = [
      mark({ x: 0.2, duration: '2' }),
      mark({ x: 0.21, staffStep: 2, duration: '2', chord: true }),
      mark({ x: 0.4, duration: '2' }),
      mark({ x: 0.6, duration: '2' }),
    ];
    const measures = rowMarksToMeasures(row, marks, [4, 4]);
    expect(measures).toHaveLength(2);
    expect(measures[0].notes).toHaveLength(3);
    expect(measures[0].notes[1].chord).toBe(true);
  });

  test('keeps an exact dotted-duration measure together', () => {
    const measures = rowMarksToMeasures(row, [
      mark({ x: 0.2, duration: '4' }),
      mark({ x: 0.4, duration: '4', dotted: true }),
      mark({ x: 0.6, duration: '4', dotted: true }),
    ], [4, 4]);
    expect(measures).toHaveLength(1);
    expect(measures[0].notes.map(note => note.dotted)).toEqual([false, true, true]);
  });

  test('orders regions by page then vertical position', () => {
    const project = createTraceProject('sheet', 'scan.pdf', 'pdf', [
      { id: 'p1', assetId: 'a1', width: 100, height: 200, pageNumber: 1 },
      { id: 'p2', assetId: 'a2', width: 100, height: 200, pageNumber: 2 },
    ]);
    project.rows = [
      { ...row, id: 'third', pageId: 'p2', y: 0.1 },
      { ...row, id: 'second', pageId: 'p1', y: 0.6 },
      { ...row, id: 'first', pageId: 'p1', y: 0.2 },
    ];
    expect(sortedTraceRows(project).map(item => item.id)).toEqual(['first', 'second', 'third']);
  });

  test('combines multiple source rows for the same destination staff', () => {
    const sheet = createNewSheet();
    const project = createTraceProject('sheet', 'scan.png', 'image', [
      { id: 'page-1', assetId: 'asset', width: 100, height: 100, pageNumber: 1 },
    ]);
    const second = { ...row, id: 'row-2', y: 0.5 };
    project.rows = [row, second];
    project.marks = [mark(), mark({ id: 'two', rowId: second.id })];
    const updates = traceProjectToStaffUpdates(project, sheet.timeSignature);
    expect(updates).toHaveLength(1);
    expect(updates[0].measures).toHaveLength(2);
  });
});
