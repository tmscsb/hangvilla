import { describe, expect, test } from 'bun:test';
import { createNewSheet, type Note, type Sheet } from './music';
import { equalizeMeasureCounts, locateNote, voiceNotes } from './editor';
import {
  DEFAULT_PALETTE,
  applyEntry,
  initialCursor,
  insertionPoint,
  normalizeCursor,
  type EntryCommand,
  type EntryState,
} from './entry';

function start(): EntryState {
  const sheet = equalizeMeasureCounts(createNewSheet('Test')); // SATB, 4/4
  return { sheet, cursor: initialCursor(sheet), palette: { ...DEFAULT_PALETTE } };
}

function apply(state: EntryState, ...commands: EntryCommand[]): EntryState {
  return commands.reduce((current, command) => applyEntry(current, command).state, state);
}

function type(state: EntryState, letters: string): EntryState {
  return apply(state, ...[...letters].map(name => ({ kind: 'letter', name }) as EntryCommand));
}

/** "C5 D5 | E5" style dump of a staff voice. */
function dump(sheet: Sheet, staffIndex = 0, voice: 1 | 2 = 1): string {
  return sheet.staves[staffIndex].measures
    .map(measure => voiceNotes(measure, voice).map(label).join(' '))
    .filter(Boolean)
    .join(' | ');
}

function label(note: Note): string {
  if (note.isRest) return `r${note.duration}`;
  return `${note.chord ? '+' : ''}${note.noteName}${note.accidental}${note.octave}${note.tie ? '~' : ''}`;
}

describe('letter entry', () => {
  test('starts near the middle of the part and follows the previous note', () => {
    const s = type(start(), 'CDEFGAB');
    // Soprano starts around B4, so C is C5; then each letter goes to the nearest octave.
    expect(dump(s.sheet)).toBe('C5 D5 E5 F5 | G5 A5 B5');
  });

  test('bass part starts in the bass range', () => {
    let s = start();
    s = apply(s, { kind: 'placeCursor', staffId: s.sheet.staves[3].id, measureIndex: 0 });
    s = type(s, 'C');
    expect(dump(s.sheet, 3)).toBe('C3');
  });

  test('typing after stepping back inserts in front of the following note', () => {
    let s = type(start(), 'CEG');
    const e = s.sheet.staves[0].measures[0].notes[1].id;
    s = apply(s, { kind: 'select', noteId: e }, { kind: 'clearSelection' });
    s = type(s, 'F');
    expect(dump(s.sheet)).toBe('C5 E5 F5 G5');
  });

  test('a selected note is overwritten and the selection moves on', () => {
    let s = type(start(), 'CCC');
    const first = s.sheet.staves[0].measures[0].notes[0].id;
    s = apply(s, { kind: 'select', noteId: first });
    s = type(s, 'DE');
    expect(dump(s.sheet)).toBe('D5 E5 C5');
    expect(locateNote(s.sheet, s.cursor.selectedNoteId)?.note.noteName).toBe('C');
  });

  test('shift (chord) stacks on the note just entered', () => {
    let s = type(start(), 'C');
    s = apply(s, { kind: 'letter', name: 'E', chord: true }, { kind: 'letter', name: 'G', chord: true });
    expect(dump(s.sheet)).toBe('C5 +E5 +G5');
    s = type(s, 'D');
    expect(dump(s.sheet)).toBe('C5 +E5 +G5 D5');
  });

  test('audition sounds what was entered; rests are silent', () => {
    const s = start();
    expect(applyEntry(s, { kind: 'letter', name: 'C' }).audition).toEqual([72]);
    expect(applyEntry(s, { kind: 'midi', midi: 61 }).audition).toEqual([61]);
    expect(applyEntry(s, { kind: 'rest' }).audition).toEqual([]);
  });
});

describe('palette', () => {
  test('a note longer than a measure is refused with a notice', () => {
    let s = start();
    s = apply(s, { kind: 'duration', duration: '1' }, { kind: 'dot' });
    const result = applyEntry(s, { kind: 'letter', name: 'C' });
    expect(result.notice?.tone).toBe('warn');
    expect(dump(result.state.sheet)).toBe('');
  });

  test('changing the duration of a selected note pushes later notes forward', () => {
    let s = type(start(), 'CDEF');
    s = apply(s, { kind: 'select', noteId: s.sheet.staves[0].measures[0].notes[0].id }, { kind: 'duration', duration: '2' });
    expect(dump(s.sheet)).toBe('C5 D5 E5 | F5');
    expect(s.palette.duration).toBe('2');
  });

  test('selecting a note copies its rhythm into the palette', () => {
    let s = apply(start(), { kind: 'duration', duration: '8' }, { kind: 'letter', name: 'C' }, { kind: 'duration', duration: '4' });
    s = apply(s, { kind: 'select', noteId: s.sheet.staves[0].measures[0].notes[0].id });
    expect(s.palette.duration).toBe('8');
  });
});

describe('ties', () => {
  test('a tie on the last entered note adds a tied copy', () => {
    const s = apply(type(start(), 'G'), { kind: 'tie' });
    expect(dump(s.sheet)).toBe('G4~ G4');
  });

  test('a tie between existing notes just toggles', () => {
    let s = type(start(), 'GG');
    s = apply(s, { kind: 'select', noteId: s.sheet.staves[0].measures[0].notes[0].id }, { kind: 'tie' });
    expect(dump(s.sheet)).toBe('G4~ G4');
    s = apply(s, { kind: 'tie' });
    expect(dump(s.sheet)).toBe('G4 G4');
  });
});

describe('deleting', () => {
  test('backspace removes the note before the caret, across barlines', () => {
    let s = type(start(), 'CDEFG');
    s = apply(s, { kind: 'backspace' });
    expect(dump(s.sheet)).toBe('C5 D5 E5 F5');
    s = apply(s, { kind: 'backspace' });
    expect(dump(s.sheet)).toBe('C5 D5 E5');
    s = type(s, 'A');
    expect(dump(s.sheet)).toBe('C5 D5 E5 A5');
  });

  test('delete removes the selection and leaves the caret after the previous note', () => {
    let s = type(start(), 'CDE');
    s = apply(s, { kind: 'select', noteId: s.sheet.staves[0].measures[0].notes[1].id }, { kind: 'delete' });
    expect(dump(s.sheet)).toBe('C5 E5');
    expect(insertionPoint(s)?.afterNoteIds).toEqual([s.sheet.staves[0].measures[0].notes[0].id]);
  });

  test('delete on a selected measure clears it', () => {
    let s = type(start(), 'CDEF');
    s = apply(s, { kind: 'placeCursor', staffId: s.sheet.staves[0].id, measureIndex: 0, selectMeasure: true }, { kind: 'delete' });
    expect(dump(s.sheet)).toBe('');
  });
});

describe('cursor', () => {
  test('the caret follows the last entered note', () => {
    const s = type(start(), 'CD');
    const point = insertionPoint(s)!;
    expect(point.measureIndex).toBe(0);
    expect(point.beforeNoteId).toBeNull();
    expect(point.afterNoteIds).toEqual([s.sheet.staves[0].measures[0].notes[1].id]);
  });

  test('tapping another measure starts a new run there', () => {
    let s = type(start(), 'CD');
    const soprano = s.sheet.staves[0].id;
    s = apply(s, { kind: 'placeCursor', staffId: soprano, measureIndex: 1 });
    s = apply(s, { kind: 'placeCursor', staffId: soprano, measureIndex: 0 });
    // Bar 2 exists once the score has two bars.
    s = { ...s, sheet: { ...s.sheet, staves: s.sheet.staves.map(staff => ({ ...staff, measures: [...staff.measures, { id: `x${staff.id}`, notes: [] }] })) } };
    s = apply(s, { kind: 'letter', name: 'E' });
    s = apply(s, { kind: 'place', staffId: soprano, measureIndex: 1, midi: 60, voice: 1 });
    expect(dump(s.sheet)).toBe('C5 D5 E5 | C4');
    s = apply(s, { kind: 'place', staffId: soprano, measureIndex: 1, midi: 62, voice: 1 });
    expect(dump(s.sheet)).toBe('C5 D5 E5 | C4 D4');
  });

  test('arrows: left selects the last entered note, right past the end parks the caret', () => {
    let s = type(start(), 'CD');
    s = apply(s, { kind: 'move', direction: -1 });
    expect(locateNote(s.sheet, s.cursor.selectedNoteId)?.note.noteName).toBe('D');
    s = apply(s, { kind: 'move', direction: 1 });
    expect(s.cursor.selectedNoteId).toBeNull();
    expect(insertionPoint(s)?.afterNoteIds[0]).toBe(s.sheet.staves[0].measures[0].notes[1].id);
  });

  test('alt+arrow moves to the staff below at the same measure', () => {
    let s = type(start(), 'CDEFG');
    s = apply(s, { kind: 'staffFocus', direction: 1 });
    expect(s.cursor.staffId).toBe(s.sheet.staves[1].id);
    expect(s.cursor.measureIndex).toBe(1);
  });

  test('voice 2 entry on the same staff', () => {
    let s = type(start(), 'CD');
    s = apply(s, { kind: 'voice', voice: 2 }, { kind: 'placeCursor', staffId: s.sheet.staves[0].id, measureIndex: 0 });
    s = type(s, 'A');
    expect(dump(s.sheet, 0, 2)).toMatch(/^A\d$/);
    expect(dump(s.sheet, 0, 1)).toBe('C5 D5');
  });

  test('normalizeCursor repairs a cursor on a removed staff', () => {
    const s = start();
    const cursor = normalizeCursor({ ...s.sheet, staves: s.sheet.staves.slice(1) }, s.cursor);
    expect(cursor.staffId).toBe(s.sheet.staves[1].id);
  });
});
