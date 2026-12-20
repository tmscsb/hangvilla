import { describe, expect, test } from 'bun:test';
import { createNewSheet } from './music';
import {
  TRACE_PROJECT_VERSION,
  createTraceProject,
  ledgerSteps,
  markPitch,
  markPoint,
  moveRow,
  normalizeTraceProject,
  pickRowAtPoint,
  resizeRowWithHandle,
  rowContainsPoint,
  rowFromDrag,
  rowLineY,
  rowMarksToMeasures,
  snapPointToRow,
  sortedTraceRows,
  traceProjectToStaffUpdates,
  addRowBend,
  removeRowBend,
  rowTopAt,
  type TraceMark,
  type TraceRow,
} from './trace-project';

// Staff: top line at y=0.2, bottom line at y=0.28 (line spacing 0.02, half step 0.01).
const row: TraceRow = {
  id: 'row-1',
  pageId: 'page-1',
  x: 0.1,
  y: 0.2,
  width: 0.8,
  height: 0.08,
  tilt: 0,
  choirVoice: 'soprano',
  clef: 'treble',
  targetStaffId: 'staff-1',
};

let markCounter = 0;
function mark(overrides: Partial<TraceMark> = {}): TraceMark {
  return {
    id: `mark-${++markCounter}`,
    rowId: row.id,
    x: 0.2,
    y: 0.28,
    staffStep: 0,
    duration: '4',
    dotted: false,
    isRest: false,
    accidental: '',
    chord: false,
    ...overrides,
  };
}

describe('row geometry', () => {
  test('the row edges are the outer staff lines', () => {
    expect(rowLineY(row, 0.5, 0)).toBeCloseTo(0.2);
    expect(rowLineY(row, 0.5, 2)).toBeCloseTo(0.24);
    expect(rowLineY(row, 0.5, 4)).toBeCloseTo(0.28);
  });

  test('snaps the bottom line to E4 in treble clef', () => {
    const bottom = snapPointToRow(row, 0.4, 0.28);
    expect(bottom.staffStep).toBe(0);
    expect(bottom).toMatchObject({ noteName: 'E', octave: 4 });
  });

  test('treble middle line is B4, bass middle line is D3', () => {
    expect(snapPointToRow(row, 0.4, 0.24)).toMatchObject({ staffStep: 4, noteName: 'B', octave: 4 });
    expect(snapPointToRow({ ...row, clef: 'bass' }, 0.4, 0.24)).toMatchObject({ staffStep: 4, noteName: 'D', octave: 3 });
  });

  test('snaps half steps to the nearest line or space', () => {
    expect(snapPointToRow(row, 0.4, 0.2 + 0.004).staffStep).toBe(8); // near top line
    expect(snapPointToRow(row, 0.4, 0.2 + 0.0065).staffStep).toBe(7); // closer to the top space
  });

  test('a point on the tilted bottom line at the right edge snaps to step 0', () => {
    const tilted = { ...row, tilt: 0.03 };
    const right = tilted.x + tilted.width;
    const snapped = snapPointToRow(tilted, right, tilted.y + tilted.tilt + tilted.height);
    expect(snapped.staffStep).toBe(0);
    expect(snapped.y).toBeCloseTo(0.31);
    // The same y at the left edge is three spaces below the bottom line.
    expect(snapPointToRow(tilted, tilted.x, 0.31).staffStep).toBe(-3);
    // Halfway along, the middle line has moved down by half the tilt.
    expect(snapPointToRow(tilted, 0.5, 0.24 + 0.015).staffStep).toBe(4);
  });

  test('clamps to ledger-line range and the row span', () => {
    const high = snapPointToRow(row, 0.95, 0.0);
    expect(high.staffStep).toBe(16);
    expect(high.x).toBeCloseTo(0.9);
    expect(snapPointToRow(row, 0.4, 0.9).staffStep).toBe(-8);
  });

  test('hit region extends one staff height above and below', () => {
    expect(rowContainsPoint(row, 0.5, 0.2 - 0.07)).toBe(true);
    expect(rowContainsPoint(row, 0.5, 0.28 + 0.07)).toBe(true);
    expect(rowContainsPoint(row, 0.5, 0.2 - 0.1)).toBe(false);
    expect(rowContainsPoint(row, 0.95, 0.24)).toBe(false);
  });

  test('picks the row with the nearest middle line', () => {
    const lower = { ...row, id: 'lower', y: 0.33 };
    expect(pickRowAtPoint([row, lower], 0.5, 0.3)?.id).toBe('row-1');
    expect(pickRowAtPoint([row, lower], 0.5, 0.32)?.id).toBe('lower');
    expect(pickRowAtPoint([row, lower], 0.5, 0.9)).toBeNull();
  });

  test('ledger lines', () => {
    expect(ledgerSteps(4)).toEqual([]);
    expect(ledgerSteps(-2)).toEqual([-2]);
    expect(ledgerSteps(-5)).toEqual([-2, -4]);
    expect(ledgerSteps(12)).toEqual([10, 12]);
  });

  test('draw gesture builds a level row in either direction', () => {
    const base = { id: 'r', pageId: 'p', choirVoice: 'alto' as const, clef: 'treble' as const, targetStaffId: 's' };
    const forward = rowFromDrag({ x: 0.1, y: 0.4 }, { x: 0.8, y: 0.46 }, base);
    const backward = rowFromDrag({ x: 0.8, y: 0.46 }, { x: 0.1, y: 0.4 }, base);
    for (const drawn of [forward, backward]) {
      expect(drawn.x).toBeCloseTo(0.1);
      expect(drawn.y).toBeCloseTo(0.4);
      expect(drawn.width).toBeCloseTo(0.7);
      expect(drawn.height).toBeCloseTo(0.06);
      expect(drawn.tilt).toBe(0);
    }
  });

  test('top-right handle sets tilt and width, top-left keeps the right end fixed', () => {
    const tr = resizeRowWithHandle(row, 'tr', { x: 0.85, y: 0.22 });
    expect(tr.width).toBeCloseTo(0.75);
    expect(tr.tilt).toBeCloseTo(0.02);
    expect(tr.height).toBeCloseTo(0.08);

    const tl = resizeRowWithHandle(row, 'tl', { x: 0.15, y: 0.19 });
    expect(tl.x).toBeCloseTo(0.15);
    expect(tl.width).toBeCloseTo(0.75);
    expect(tl.y).toBeCloseTo(0.19);
    expect(tl.y + tl.tilt).toBeCloseTo(0.2);
  });

  test('bottom handles change the staff height', () => {
    const tilted = { ...row, tilt: 0.02 };
    const br = resizeRowWithHandle(tilted, 'br', { x: 0.9, y: 0.32 });
    expect(br.height).toBeCloseTo(0.1);
    expect(br.tilt).toBeCloseTo(0.02);
    const bl = resizeRowWithHandle(tilted, 'bl', { x: 0.12, y: 0.26 });
    expect(bl.height).toBeCloseTo(0.06);
    expect(bl.x).toBeCloseTo(0.12);
    expect(bl.width).toBeCloseTo(0.78);
  });

  test('moving keeps the row on the page', () => {
    const moved = moveRow(row, 0.5, -0.5);
    expect(moved.x + moved.width).toBeLessThanOrEqual(1);
    expect(moved.y).toBeGreaterThanOrEqual(0);
  });

  test('marks are drawn at their staff step and rests on the middle line', () => {
    const tilted = { ...row, tilt: 0.04 };
    expect(markPoint(tilted, { x: 0.9, staffStep: 0, isRest: false }).y).toBeCloseTo(0.32);
    expect(markPoint(tilted, { x: 0.1, staffStep: 0, isRest: true }).y).toBeCloseTo(0.24);
  });
});

describe('v1 migration', () => {
  test('converts legacy rectangles to staff-line geometry', () => {
    const legacyRowY = 0.1;
    const legacyHeight = 0.1;
    // In v1 the bottom line was at y + 0.8h and a half step was 0.075h.
    const legacyMarkY = legacyRowY + legacyHeight * 0.8 - 4 * legacyHeight * 0.075;
    const project = normalizeTraceProject({
      version: 1,
      sheetId: 'sheet',
      sourceName: 'scan.png',
      sourceType: 'image',
      pages: [{ id: 'p1', assetId: 'a1', width: 1000, height: 1400, pageNumber: 1 }],
      rows: [{
        id: 'r1', pageId: 'p1', x: 0.1, y: legacyRowY, width: 0.8, height: legacyHeight,
        choirVoice: 'bass', clef: 'bass', targetStaffId: 's4',
      }],
      marks: [{
        id: 'm1', rowId: 'r1', x: 0.3, y: legacyMarkY, staffStep: 4,
        duration: '2', dotted: true, isRest: false, accidental: '#', chord: false,
      }],
      updatedAt: 1,
    });

    expect(project.version).toBe(TRACE_PROJECT_VERSION);
    expect(TRACE_PROJECT_VERSION).toBe(2);
    const migrated = project.rows[0];
    expect(migrated.y).toBeCloseTo(0.12);
    expect(migrated.height).toBeCloseTo(0.06);
    expect(migrated.tilt).toBe(0);
    expect(migrated.choirVoice).toBe('bass');

    const migratedMark = project.marks[0];
    expect(migratedMark.staffStep).toBe(4);
    expect(migratedMark.y).toBeCloseTo(legacyMarkY);
    expect(markPitch(migrated, migratedMark)).toEqual({ noteName: 'D', octave: 3 });
    // The legacy mark position still snaps to the same step.
    expect(snapPointToRow(migrated, migratedMark.x, legacyMarkY).staffStep).toBe(4);
  });

  test('keeps v2 projects and drops orphaned rows and marks', () => {
    const project = normalizeTraceProject({
      version: 2,
      sheetId: 'sheet',
      sourceName: 'scan.pdf',
      sourceType: 'pdf',
      pages: [{ id: 'p1', assetId: 'a1', width: 10, height: 10, pageNumber: 1 }],
      rows: [
        { ...row, pageId: 'p1', tilt: 0.01 },
        { ...row, id: 'orphan', pageId: 'missing' },
      ],
      marks: [mark(), mark({ rowId: 'orphan' })],
      updatedAt: 1,
    });
    expect(project.rows).toHaveLength(1);
    expect(project.rows[0].y).toBeCloseTo(0.2);
    expect(project.rows[0].tilt).toBeCloseTo(0.01);
    expect(project.marks).toHaveLength(1);
  });

  test('tolerates garbage', () => {
    const project = normalizeTraceProject(null);
    expect(project.pages).toEqual([]);
    expect(project.rows).toEqual([]);
    expect(project.version).toBe(2);
  });
});

describe('converting marks to measures', () => {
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

  test('previews can keep mark ids so sounding notes point back at the picture', () => {
    const marks = [mark({ x: 0.2 }), mark({ x: 0.4 })];
    const fresh = rowMarksToMeasures(row, marks, [4, 4]).flatMap(measure => measure.notes.map(note => note.id));
    const kept = rowMarksToMeasures(row, marks, [4, 4], { keepMarkIds: true }).flatMap(measure => measure.notes.map(note => note.id));
    expect(kept).toEqual(marks.map(m => m.id));
    expect(fresh.some(id => marks.some(m => m.id === id))).toBe(false);
  });

  test('a chord tapped slightly left of its root still stacks on it', () => {
    const measures = rowMarksToMeasures(row, [
      mark({ x: 0.3, duration: '4' }),
      mark({ x: 0.295, staffStep: 4, duration: '8', chord: true }),
      mark({ x: 0.5, duration: '4' }),
    ], [4, 4]);
    const notes = measures[0].notes;
    expect(notes.map(note => !!note.chord)).toEqual([false, true, false]);
    // Stacked notes share the root's rhythm.
    expect(notes[1].duration).toBe('4');
  });

  test('a chord with nothing to stack on becomes its own onset', () => {
    const measures = rowMarksToMeasures(row, [mark({ x: 0.3, chord: true })], [4, 4]);
    expect(measures[0].notes[0].chord).toBeUndefined();
  });

  test('rests take time, carry no accidental and never form chords', () => {
    const measures = rowMarksToMeasures(row, [
      mark({ x: 0.2, duration: '2', isRest: true, accidental: '#' }),
      mark({ x: 0.3, duration: '2' }),
      mark({ x: 0.4, duration: '4' }),
    ], [3, 4]);
    expect(measures).toHaveLength(2);
    expect(measures[0].notes[0]).toMatchObject({ isRest: true, accidental: '' });
    expect(measures[1].notes).toHaveLength(2);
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

  test('dotted half in 3/4 fills a measure', () => {
    const measures = rowMarksToMeasures(row, [
      mark({ x: 0.2, duration: '2', dotted: true }),
      mark({ x: 0.4, duration: '8' }),
      mark({ x: 0.5, duration: '8' }),
    ], [3, 4]);
    expect(measures.map(measure => measure.notes.length)).toEqual([1, 2]);
  });

  test('orders marks by x along a tilted row', () => {
    const tilted = { ...row, tilt: 0.05 };
    const measures = rowMarksToMeasures(tilted, [
      mark({ rowId: tilted.id, x: 0.8, y: 0.1, staffStep: 4 }),
      mark({ rowId: tilted.id, x: 0.2, y: 0.5, staffStep: 0 }),
    ], [4, 4]);
    expect(measures[0].notes.map(note => note.noteName)).toEqual(['E', 'B']);
  });
});

describe('project ordering', () => {
  test('orders rows by page then vertical position', () => {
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

  test('keeps rows for the two voices of a merged staff apart', () => {
    const project = createTraceProject('sheet', 'choir.png', 'image', [
      { id: 'page-1', assetId: 'asset', width: 100, height: 100, pageNumber: 1 },
    ]);
    const alto = { ...row, id: 'alto-row', y: 0.5, choirVoice: 'alto' as const, targetStaffId: row.targetStaffId };
    project.rows = [row, alto];
    project.marks = [mark(), mark({ id: 'two', rowId: alto.id, staffStep: 1 })];
    const updates = traceProjectToStaffUpdates(project, [4, 4], candidate => candidate.choirVoice === 'alto' ? 2 : 1);
    expect(updates.map(update => [update.staffId, update.voice])).toEqual([[row.targetStaffId, 1], [row.targetStaffId, 2]]);
  });

  test('concatenates rows across pages per voice in reading order', () => {
    const project = createTraceProject('sheet', 'choir.pdf', 'pdf', [
      { id: 'p1', assetId: 'a1', width: 100, height: 200, pageNumber: 1 },
      { id: 'p2', assetId: 'a2', width: 100, height: 200, pageNumber: 2 },
    ]);
    const sopranoP2 = { ...row, id: 's-p2', pageId: 'p2', y: 0.1, targetStaffId: 'soprano' };
    const altoP1 = { ...row, id: 'a-p1', pageId: 'p1', y: 0.3, choirVoice: 'alto' as const, targetStaffId: 'alto' };
    const sopranoP1 = { ...row, id: 's-p1', pageId: 'p1', y: 0.2, targetStaffId: 'soprano' };
    project.rows = [sopranoP2, altoP1, sopranoP1];
    project.marks = [
      mark({ rowId: 's-p2', staffStep: 2, duration: '1' }),
      mark({ rowId: 's-p1', staffStep: 0, duration: '1' }),
      mark({ rowId: 'a-p1', staffStep: 1, duration: '1' }),
    ];
    const updates = traceProjectToStaffUpdates(project, [4, 4]);
    const soprano = updates.find(update => update.staffId === 'soprano')!;
    const alto = updates.find(update => update.staffId === 'alto')!;
    expect(soprano.measures.map(measure => measure.notes[0].noteName)).toEqual(['E', 'G']);
    expect(alto.measures.map(measure => measure.notes[0].noteName)).toEqual(['F']);
  });
});

describe('bend points', () => {
  test('adding a bend keeps the line where it is', () => {
    const tilted = { ...row, tilt: 0.04 };
    const added = addRowBend(tilted, 0.5)!;
    expect(added.row.bends).toHaveLength(1);
    for (const x of [0.1, 0.3, 0.5, 0.7, 0.9]) expect(rowTopAt(added.row, x)).toBeCloseTo(rowTopAt(tilted, x));
  });

  test('dragging a bend gives each section its own direction', () => {
    const { row: bent } = addRowBend(row, 0.5)!;
    const lifted = resizeRowWithHandle(bent, 'b0', { x: 0.5, y: 0.15 });
    expect(rowTopAt(lifted, 0.1)).toBeCloseTo(0.2);
    expect(rowTopAt(lifted, 0.3)).toBeCloseTo(0.175);
    expect(rowTopAt(lifted, 0.5)).toBeCloseTo(0.15);
    expect(rowTopAt(lifted, 0.9)).toBeCloseTo(0.2);
    // Moving the right end only turns the last section.
    const turned = resizeRowWithHandle(lifted, 'tr', { x: 0.9, y: 0.25 });
    expect(rowTopAt(turned, 0.3)).toBeCloseTo(0.175);
    expect(rowTopAt(turned, 0.7)).toBeCloseTo(0.2);
  });

  test('a bend cannot pass its neighbours, and bends outside a shortened row go', () => {
    const { row: bent } = addRowBend(row, 0.5)!;
    expect(resizeRowWithHandle(bent, 'b0', { x: 2, y: 0.2 }).bends![0].x).toBeLessThan(0.9);
    expect(resizeRowWithHandle(bent, 'tr', { x: 0.4, y: 0.2 }).bends).toBeUndefined();
    expect(removeRowBend(bent, 0).bends).toBeUndefined();
  });

  test('moving a row carries its bends; notes follow the bent line', () => {
    const bent = resizeRowWithHandle(addRowBend(row, 0.5)!.row, 'b0', { x: 0.5, y: 0.15 });
    const moved = moveRow(bent, 0.05, 0.1);
    expect(moved.bends![0].x).toBeCloseTo(0.55);
    expect(moved.bends![0].y).toBeCloseTo(0.25);
    expect(markPoint(bent, mark({ x: 0.5, staffStep: 8 })).y).toBeCloseTo(0.15);
    expect(snapPointToRow(bent, 0.5, 0.15).staffStep).toBe(8);
  });

  test('bends survive saving and loading', () => {
    const bent = resizeRowWithHandle(addRowBend(row, 0.5)!.row, 'b0', { x: 0.5, y: 0.15 });
    const project = { ...createTraceProject('s', 'p', 'image', [{ id: 'page-1', assetId: 'a', width: 10, height: 10, pageNumber: 1 }]), rows: [bent] };
    expect(normalizeTraceProject(JSON.parse(JSON.stringify(project))).rows[0].bends).toEqual(bent.bends);
  });
});

describe('barlines', () => {
  test('barlines on the picture decide the measures, so a pickup stays short', () => {
    const measures = rowMarksToMeasures(row, [
      mark({ x: 0.15 }),
      mark({ x: 0.2, barline: true }),
      mark({ x: 0.25 }), mark({ x: 0.3 }), mark({ x: 0.35 }), mark({ x: 0.4 }),
      mark({ x: 0.45, barline: true }),
      mark({ x: 0.5, duration: '2' }), mark({ x: 0.55, duration: '2' }),
      mark({ x: 0.85, barline: true }),
    ], [4, 4]);
    expect(measures.map(measure => measure.notes.length)).toEqual([1, 4, 2]);
  });

  test('a bar holding too much is still split by counting beats', () => {
    const measures = rowMarksToMeasures(row, [
      mark({ x: 0.15, duration: '2' }), mark({ x: 0.2, duration: '2' }), mark({ x: 0.25, duration: '2' }),
      mark({ x: 0.3, barline: true }),
      mark({ x: 0.35, duration: '1' }),
    ], [4, 4]);
    expect(measures.map(measure => measure.notes.length)).toEqual([2, 1, 1]);
  });

  test('barlines are kept when loading', () => {
    const project = {
      ...createTraceProject('s', 'p', 'image', [{ id: 'page-1', assetId: 'a', width: 10, height: 10, pageNumber: 1 }]),
      rows: [row],
      marks: [mark({ x: 0.3, barline: true, staffStep: 2 })],
    };
    const loaded = normalizeTraceProject(JSON.parse(JSON.stringify(project))).marks[0];
    expect(loaded).toMatchObject({ barline: true, staffStep: 4, isRest: false });
  });
});
