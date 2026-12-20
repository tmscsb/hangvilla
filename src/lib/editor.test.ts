import { describe, expect, test } from 'bun:test';
import { createNewSheet, type Note, type Sheet } from './music';
import {
  addChordTone,
  deleteMeasure,
  equalizeMeasureCounts,
  insertGroup,
  insertMeasure,
  locateNote,
  mergeStavesAsVoices,
  neighborGroup,
  pasteMeasures,
  replaceStaffVoices,
  removeNote,
  setGroupRest,
  setGroupRhythm,
  setLyric,
  setTie,
  splitStaffVoices,
  tieTargets,
  transposeSheet,
  voiceBeats,
  voiceNotes,
  type GroupTemplate,
  type Pitch,
} from './editor';

const C4 = { name: 'C' as const, accidental: '' as const, octave: 4 };
const E4 = { name: 'E' as const, accidental: '' as const, octave: 4 };
const G4 = { name: 'G' as const, accidental: '' as const, octave: 4 };

function q(pitch: Pitch = C4, extra: Partial<GroupTemplate> = {}): GroupTemplate {
  return { duration: '4', dotted: false, isRest: false, pitches: [pitch], ...extra };
}

function sheet(): Sheet {
  return equalizeMeasureCounts(createNewSheet('Test'));
}

function append(s: Sheet, staffIndex: number, template: GroupTemplate, measureIndex = 0, voice: 1 | 2 = 1): Sheet {
  const result = insertGroup(s, { staffId: s.staves[staffIndex].id, voice, measureIndex, template });
  if (!result) throw new Error('insert failed');
  return result.sheet;
}

function ids(s: Sheet, staffIndex: number): string[][] {
  return s.staves[staffIndex].measures.map(measure => measure.notes.map(note => `${note.noteName}${note.duration}`));
}

describe('note entry', () => {
  test('appending fills a measure and continues in the next one', () => {
    let s = sheet();
    for (let i = 0; i < 5; i++) s = append(s, 0, q(), s.staves[0].measures.length - 1);
    expect(ids(s, 0)).toEqual([['C4', 'C4', 'C4', 'C4'], ['C4']]);
  });

  test('every staff keeps the same number of measures', () => {
    let s = sheet();
    for (let i = 0; i < 5; i++) s = append(s, 0, q(), s.staves[0].measures.length - 1);
    expect(new Set(s.staves.map(staff => staff.measures.length))).toEqual(new Set([2]));
  });

  test('inserting before a note pushes overflow forward only until absorbed', () => {
    let s = sheet();
    for (let i = 0; i < 4; i++) s = append(s, 0, q());
    s = append(s, 0, q(E4), 1);
    s = insertMeasure(s, 2);
    const third = append(s, 0, q(G4), 2);
    const first = third.staves[0].measures[0].notes[0];
    const result = insertGroup(third, { staffId: third.staves[0].id, voice: 1, measureIndex: 0, beforeNoteId: first.id, template: q(G4) })!;
    expect(ids(result.sheet, 0)).toEqual([['G4', 'C4', 'C4', 'C4'], ['C4', 'E4'], ['G4']]);
  });

  test('a group longer than a measure is rejected', () => {
    const s = { ...sheet(), timeSignature: [3, 4] as [number, number] };
    expect(insertGroup(s, { staffId: s.staves[0].id, voice: 1, measureIndex: 0, template: q(C4, { duration: '1' }) })).toBeNull();
  });

  test('voice 2 is independent from voice 1', () => {
    let s = sheet();
    s = append(s, 0, q(C4, { duration: '1' }));
    s = append(s, 0, q(G4), 0, 2);
    expect(voiceBeats(s.staves[0].measures[0], 1)).toBe(4);
    expect(voiceBeats(s.staves[0].measures[0], 2)).toBe(1);
    expect(s.staves[0].measures).toHaveLength(1);
  });

  test('triplets fill one beat with three eighths', () => {
    let s = sheet();
    for (let i = 0; i < 3; i++) s = append(s, 0, q(C4, { duration: '8', triplet: true }));
    expect(voiceBeats(s.staves[0].measures[0], 1)).toBeCloseTo(1, 6);
    for (let i = 0; i < 3; i++) s = append(s, 0, q(C4, { duration: '2' }), s.staves[0].measures.length - 1);
    expect(ids(s, 0)).toEqual([['C8', 'C8', 'C8', 'C2'], ['C2', 'C2']]);
  });
});

describe('editing keeps voices aligned', () => {
  test('deleting a note never pulls notes back from the next measure', () => {
    let s = sheet();
    for (let i = 0; i < 6; i++) s = append(s, 0, q(), s.staves[0].measures.length - 1);
    const victim = s.staves[0].measures[0].notes[1];
    s = removeNote(s, victim.id);
    expect(ids(s, 0)).toEqual([['C4', 'C4', 'C4'], ['C4', 'C4']]);
  });

  test('lengthening a note pushes later notes forward', () => {
    let s = sheet();
    for (let i = 0; i < 4; i++) s = append(s, 0, q());
    const first = s.staves[0].measures[0].notes[0];
    s = setGroupRhythm(s, first.id, { duration: '2' })!;
    expect(ids(s, 0)).toEqual([['C2', 'C4', 'C4'], ['C4']]);
    expect(s.staves.every(staff => staff.measures.length === 2)).toBe(true);
  });

  test('shortening a note leaves later measures alone', () => {
    let s = sheet();
    for (let i = 0; i < 5; i++) s = append(s, 0, q(), s.staves[0].measures.length - 1);
    const first = s.staves[0].measures[0].notes[0];
    s = setGroupRhythm(s, first.id, { duration: '8' })!;
    expect(ids(s, 0)).toEqual([['C8', 'C4', 'C4', 'C4'], ['C4']]);
  });

  test('turning a chord into a rest keeps one rest of the same length', () => {
    let s = sheet();
    s = append(s, 0, q());
    const root = s.staves[0].measures[0].notes[0];
    s = addChordTone(s, root.id, E4)!.sheet;
    const member = s.staves[0].measures[0].notes[1];
    s = setGroupRest(s, member.id, true);
    const notes = s.staves[0].measures[0].notes;
    expect(notes).toHaveLength(1);
    expect(notes[0].isRest).toBe(true);
    expect(notes[0].duration).toBe('4');
  });

  test('chord tones are not duplicated', () => {
    let s = sheet();
    s = append(s, 0, q());
    const root = s.staves[0].measures[0].notes[0];
    expect(addChordTone(s, root.id, C4)).toBeNull();
  });

  test('measure insert/delete applies to every staff', () => {
    let s = sheet();
    s = append(s, 0, q());
    s = append(s, 1, q(E4));
    s = insertMeasure(s, 0);
    expect(s.staves[0].measures[1].notes).toHaveLength(1);
    expect(s.staves[1].measures[1].notes).toHaveLength(1);
    s = deleteMeasure(s, 0);
    expect(s.staves.map(staff => staff.measures.length)).toEqual([1, 1, 1, 1]);
    expect(s.staves[1].measures[0].notes[0].noteName).toBe('E');
  });
});

describe('navigation, ties and lyrics', () => {
  test('neighbor navigation skips chord members and crosses barlines', () => {
    let s = sheet();
    for (let i = 0; i < 5; i++) s = append(s, 0, q(), s.staves[0].measures.length - 1);
    const fourth = s.staves[0].measures[0].notes[3];
    s = addChordTone(s, fourth.id, E4)!.sheet;
    const next = neighborGroup(s, fourth.id, 1)!;
    expect(next.measureIndex).toBe(1);
    expect(neighborGroup(s, next.noteId, -1)!.noteId).toBe(fourth.id);
  });

  test('a tie lands on the same pitch in the next group, even across a barline', () => {
    let s = sheet();
    s = append(s, 0, q(C4, { duration: '1' }));
    s = append(s, 0, q(C4, { duration: '2' }), 0);
    const whole = s.staves[0].measures[0].notes[0];
    s = setTie(s, whole.id, true);
    const targets = tieTargets(s, whole.id);
    expect(targets).toHaveLength(1);
    expect(locateNote(s, targets[0].id)!.measureIndex).toBe(1);
  });

  test('lyrics are stored on the chord root and cleared with an empty string', () => {
    let s = sheet();
    s = append(s, 0, q());
    const root = s.staves[0].measures[0].notes[0];
    s = addChordTone(s, root.id, G4)!.sheet;
    const member = s.staves[0].measures[0].notes[1];
    s = setLyric(s, member.id, 'Glo-');
    expect(s.staves[0].measures[0].notes[0].lyric).toBe('Glo-');
    s = setLyric(s, root.id, '');
    expect(s.staves[0].measures[0].notes[0].lyric).toBeUndefined();
  });

  test('removing a chord root hands its lyric to the next chord tone', () => {
    let s = sheet();
    s = append(s, 0, q());
    const root = s.staves[0].measures[0].notes[0];
    s = addChordTone(s, root.id, G4)!.sheet;
    s = setLyric(s, root.id, 'A');
    s = removeNote(s, root.id);
    const notes = s.staves[0].measures[0].notes;
    expect(notes).toHaveLength(1);
    expect(notes[0].lyric).toBe('A');
    expect(notes[0].chord).toBeUndefined();
  });
});

describe('staff operations', () => {
  test('merge as voices keeps bars aligned and split restores both staves', () => {
    let s = sheet();
    for (let i = 0; i < 5; i++) s = append(s, 0, q(), s.staves[0].measures.length - 1);
    s = append(s, 1, q(E4, { duration: '1' }));
    const [soprano, alto] = s.staves;
    const merged = mergeStavesAsVoices(s, soprano.id, alto.id);
    expect(merged.staves).toHaveLength(3);
    expect(voiceNotes(merged.staves[0].measures[0], 2).map((n: Note) => n.noteName)).toEqual(['E']);
    expect(merged.staves[0].voice2ChoirVoice).toBe('alto');
    const split = splitStaffVoices(merged, soprano.id)!;
    expect(split.sheet.staves).toHaveLength(4);
    expect(split.sheet.staves[1].choirVoice).toBe('alto');
    expect(split.sheet.staves[1].measures[0].notes[0].voice).toBeUndefined();
  });

  test('transpose moves every pitched note', () => {
    let s = sheet();
    s = append(s, 0, q());
    s = append(s, 0, { duration: '4', dotted: false, isRest: true, pitches: [] });
    s = transposeSheet(s, 2);
    expect(s.staves[0].measures[0].notes[0].noteName).toBe('D');
    expect(s.staves[0].measures[0].notes[1].isRest).toBe(true);
  });

  test('paste overwrites measures with fresh ids and pads the score', () => {
    let s = sheet();
    s = append(s, 0, q());
    const content = [s.staves[0].measures[0]];
    const pasted = pasteMeasures(s, s.staves[1].id, 2, content);
    expect(pasted.staves.every(staff => staff.measures.length === 3)).toBe(true);
    expect(pasted.staves[1].measures[2].notes[0].noteName).toBe('C');
    expect(pasted.staves[1].measures[2].notes[0].id).not.toBe(content[0].notes[0].id);
  });
});

describe('replaceStaffVoices', () => {
  test('replaces only the traced voice of a merged staff', () => {
    let s = sheet();
    s = append(s, 0, q(G4));
    s = append(s, 1, q(C4));
    s = mergeStavesAsVoices(s, s.staves[0].id, s.staves[1].id);
    const staffId = s.staves[0].id;
    const incoming = [{ id: '', notes: [{ id: 'n', noteName: 'E' as const, accidental: '' as const, octave: 4, duration: '2' as const, dotted: false, isRest: false }] }];
    const { sheet: next, staves } = replaceStaffVoices(s, [{ staffId, voice: 2, measures: incoming }]);
    expect(staves).toBe(1);
    const notes = next.staves[0].measures[0].notes;
    expect(voiceNotes(next.staves[0].measures[0], 1).map(n => n.noteName)).toEqual(['G']);
    expect(voiceNotes(next.staves[0].measures[0], 2).map(n => [n.noteName, n.duration])).toEqual([['E', '2']]);
    expect(notes.every(n => !!n.id)).toBe(true);
    expect(next.staves[0].measures[0].id).toBe(s.staves[0].measures[0].id);
  });

  test('replacing voice 1 of a plain staff clears it and keeps measure counts equal', () => {
    let s = sheet();
    s = append(s, 0, q(G4));
    const long = Array.from({ length: 3 }, (_, i) => ({ id: `m${i}`, notes: [{ id: '', noteName: 'C' as const, accidental: '' as const, octave: 5, duration: '1' as const, dotted: false, isRest: false }] }));
    const { sheet: next } = replaceStaffVoices(s, [{ staffId: s.staves[0].id, measures: long }]);
    expect(next.staves.every(staff => staff.measures.length === 3)).toBe(true);
    expect(next.staves[0].measures[0].notes.map(n => n.octave)).toEqual([5]);
  });

  test('unknown staff changes nothing', () => {
    const s = sheet();
    const result = replaceStaffVoices(s, [{ staffId: 'nope', measures: [] }]);
    expect(result.staves).toBe(0);
    expect(result.sheet).toBe(s);
  });
});
