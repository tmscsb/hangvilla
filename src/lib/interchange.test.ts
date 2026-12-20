import { describe, expect, test } from 'bun:test';
import { createNewSheet, type Sheet } from './music';
import { encodeSheet } from './sheet-url';
import { findLinkedSheet, importScore, sheetFromLink } from './interchange';

function withNotes(): Sheet {
  const sheet = createNewSheet('Hymn');
  sheet.keySignature = -3; // E♭ major
  sheet.staves[0].measures = [
    { id: 'm1', notes: [
      { id: 'a', noteName: 'E', accidental: '', octave: 4, duration: '4', dotted: false, isRest: false },
      { id: 'b', noteName: 'D', accidental: '#', octave: 4, duration: '4', dotted: false, isRest: false },
      { id: 'c', noteName: 'A', accidental: 'n', octave: 4, duration: '2', dotted: false, isRest: false },
    ] },
    { id: 'm2', notes: [] },
  ];
  return sheet;
}

describe('score interchange', () => {
  test('share links keep the written spelling (E♭ stays E♭, D♯ stays D♯)', () => {
    const sheet = withNotes();
    const decoded = sheetFromLink(`https://choir.example/?s=${encodeSheet(sheet)}`)!;
    expect(decoded.staves[0].measures[0].notes.map(n => `${n.noteName}${n.accidental}${n.octave}`)).toEqual(['E4', 'D#4', 'An4']);
  });

  test('imports come out with equal measure counts', () => {
    const result = importScore(JSON.stringify(withNotes()));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(new Set(result.sheet.staves.map(staff => staff.measures.length))).toEqual(new Set([2]));
  });

  test('a bare link code imports too', () => {
    const result = importScore(encodeSheet(withNotes()));
    expect(result.ok && result.sheet.title).toBe('Hymn');
  });

  test('unrecognised text is a readable error', () => {
    expect(importScore('hello there')).toEqual({ ok: false, error: 'Paste a share link, a saved score, MusicXML or page text' });
    expect(importScore('{"title":1}')).toEqual({ ok: false, error: 'That file is not a saved score' });
    expect(importScore('')).toMatchObject({ ok: false });
  });

  test('page text imports as a score', () => {
    const result = importScore('title: Test\ntime: 2/4\n\nsystem 1\nS: C5:q D5:q | E5:h\n\nlyrics S: La la lu');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.sheet.title).toBe('Test');
      expect(result.sheet.staves[0].measures[1].notes[0].lyric).toBe('lu');
    }
  });

  test('a link to a score already saved finds it, whatever the ids', () => {
    const saved = importScore(JSON.stringify(withNotes()));
    if (!saved.ok) throw new Error('import failed');
    const linked = sheetFromLink(encodeSheet(withNotes()))!;
    expect(findLinkedSheet([createNewSheet('Other'), saved.sheet], linked)).toBe(saved.sheet);
    expect(findLinkedSheet([createNewSheet('Other')], linked)).toBeUndefined();
  });
});
