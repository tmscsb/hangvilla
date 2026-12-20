import { describe, expect, test } from 'bun:test';
import { createNewSheet } from './music';
import { decodeSheet, encodeSheet } from './sheet-url';

describe('share links', () => {
  test('round-trip keeps voices, ties, triplets, lyrics and staff roles', () => {
    const sheet = createNewSheet('Ave');
    sheet.staves[0].name = 'Sop 1';
    sheet.staves[0].voice2ChoirVoice = 'alto';
    sheet.staves[0].voice2Clef = 'treble';
    sheet.staves[0].measures[0].notes = [
      { id: 'a', noteName: 'C', accidental: '', octave: 5, duration: '8', dotted: false, isRest: false, triplet: true, lyric: 'A-' },
      { id: 'b', noteName: 'E', accidental: '', octave: 5, duration: '8', dotted: false, isRest: false, triplet: true, chord: true },
      { id: 'c', noteName: 'D', accidental: '#', octave: 5, duration: '8', dotted: false, isRest: false, triplet: true, tie: true, lyric: 've' },
      { id: 'd', noteName: 'F', accidental: 'n', octave: 4, duration: '2', dotted: true, isRest: false, voice: 2 },
    ];
    sheet.staves[0].measures[0].repeatEnd = true;
    const decoded = decodeSheet(encodeSheet(sheet))!;
    expect(decoded.title).toBe('Ave');
    expect(decoded.staves.map(staff => staff.clef)).toEqual(['treble', 'treble', 'treble8', 'bass']);
    expect(decoded.staves[0]).toMatchObject({ name: 'Sop 1', choirVoice: 'soprano', voice2ChoirVoice: 'alto', voice2Clef: 'treble' });
    const notes = decoded.staves[0].measures[0].notes;
    expect(notes.map(note => [note.noteName, note.accidental, note.octave])).toEqual([['C', '', 5], ['E', '', 5], ['D', '#', 5], ['F', 'n', 4]]);
    expect(notes[0]).toMatchObject({ triplet: true, lyric: 'A-' });
    expect(notes[1].chord).toBe(true);
    expect(notes[2]).toMatchObject({ tie: true, lyric: 've' });
    expect(notes[3]).toMatchObject({ voice: 2, dotted: true });
    expect(decoded.staves[0].measures[0].repeatEnd).toBe(true);
  });

  test('rejects garbage', () => {
    expect(decodeSheet('!!!')).toBeNull();
  });
});
