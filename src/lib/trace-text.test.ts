import { describe, expect, test } from 'bun:test';
import { rowMarksToMeasures, type TraceMark, type TraceRow } from './trace-project';
import { formatRowText, rowMarksFromText } from './trace-text';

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

let counter = 0;
const ids = () => `m${++counter}`;

function marksOf(text: string, target: TraceRow = row, existing: TraceMark[] = []): TraceMark[] {
  const result = rowMarksFromText(target, text, existing, ids);
  if (!result.ok) throw new Error(result.error);
  return result.marks;
}

describe('typing a row as text', () => {
  test('notes, lengths, dots, rests and barlines', () => {
    const marks = marksOf('G4:q A4:e B4 | C5:h. r:q');
    const measures = rowMarksToMeasures(row, marks, [4, 4]);
    expect(measures.map(m => m.notes.map(n => `${n.isRest ? 'r' : n.noteName + n.octave}:${n.duration}${n.dotted ? '.' : ''}`)))
      .toEqual([['G4:4', 'A4:8', 'B4:8'], ['C5:2.', 'r:4']]);
  });

  test('a note without a length repeats the previous length', () => {
    const marks = marksOf('C4:e D4 E4 F4:h G4');
    expect(marks.map(mark => mark.duration)).toEqual(['8', '8', '8', '2', '2']);
  });

  test('accidentals are kept as printed; the key signature is applied later', () => {
    const marks = marksOf('F#4 Bb4 En5 C5');
    expect(marks.map(mark => mark.accidental)).toEqual(['#', 'b', 'n', '']);
  });

  test('chords become stacked marks on one x', () => {
    const marks = marksOf('E4+C4+G4:h D4:h');
    expect(marks.slice(0, 3).map(mark => mark.chord)).toEqual([false, true, true]);
    expect(new Set(marks.slice(0, 3).map(mark => mark.x)).size).toBe(1);
    const [measure] = rowMarksToMeasures(row, marks, [4, 4]);
    expect(measure.notes.map(note => `${note.noteName}${note.octave}${note.chord ? '+' : ''}`).sort()).toEqual(['C4', 'D4', 'E4+', 'G4+']);
  });

  test('bass clef rows read bass-clef pitches; the tenor 8-clef reads as printed', () => {
    const bass = { ...row, clef: 'bass' as const };
    const [mark] = marksOf('G2', bass);
    expect(mark.staffStep).toBe(0);
    const tenor = { ...row, clef: 'treble8' as const };
    const [written] = marksOf('E4', tenor);
    expect(written.staffStep).toBe(0);
    expect(rowMarksToMeasures(tenor, [written], [4, 4])[0].notes[0].octave).toBe(3);
  });

  test('notes are spread along the row, after the clef', () => {
    const marks = marksOf('C5 C5 C5 C5');
    const xs = marks.map(mark => mark.x);
    expect(xs[0]).toBeGreaterThan(row.x + row.width * 0.1);
    expect(xs[3]).toBeLessThan(row.x + row.width);
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
  });

  test('when the note count matches, the notes keep their places on the picture', () => {
    const placed = marksOf('C5 C5 C5').map((mark, index) => ({ ...mark, x: 0.2 + index * 0.1 }));
    const retyped = marksOf('D5:h | E5:q F5:q', row, placed);
    const notes = retyped.filter(mark => !mark.barline);
    notes.forEach((mark, index) => expect(mark.x).toBeCloseTo(0.2 + index * 0.1, 6));
    expect(retyped.find(mark => mark.barline)?.x).toBeCloseTo(0.25, 6);
  });

  test('mistakes name the token at fault', () => {
    expect(rowMarksFromText(row, 'C4 H4', [])).toEqual({ ok: false, error: expect.stringContaining('"H4"') });
    expect(rowMarksFromText(row, 'C4:x', [])).toEqual({ ok: false, error: expect.stringContaining('unknown length') });
    expect(rowMarksFromText(row, 'C1', [])).toEqual({ ok: false, error: expect.stringContaining('clef') });
  });

  test('empty text clears the row', () => {
    expect(rowMarksFromText(row, '  ', [])).toEqual({ ok: true, marks: [], notes: 0 });
  });
});

describe('showing a row as text', () => {
  test('round-trips through the text form', () => {
    const text = 'G4:q A4:e Bb4:e | C4+E4+G4:h. r:q | F#5:s';
    expect(formatRowText(row, marksOf(text))).toBe(text);
  });

  test('only the row asked for', () => {
    const other = marksOf('C5:w').map(mark => ({ ...mark, rowId: 'row-2' }));
    expect(formatRowText(row, [...marksOf('D5:h'), ...other])).toBe('D5:h');
  });
});
