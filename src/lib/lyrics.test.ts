import { describe, expect, test } from 'bun:test';
import { everyPartSingsTheSameWords, layWords, lyricContinues, lyricText, melismas, nextSyllableNote, partNotes, partWords, syllableNotes } from './lyrics';
import { pageTextToSheet, parsePageText } from './score-text';

function sheetOf(lines: string[]) {
  const parsed = parsePageText(['title: Lyrics', 'time: 4/4', '', 'system 1', ...lines].join('\n'));
  if (!parsed.ok) throw new Error(parsed.error);
  return pageTextToSheet(parsed.page);
}

describe('lyrics', () => {
  test('a syllable is text plus an optional hyphen', () => {
    expect(lyricText('Csen-')).toBe('Csen');
    expect(lyricContinues('Csen-')).toBe(true);
    expect(lyricContinues('éj')).toBe(false);
  });

  test('rests, chord members and tied-over notes take no syllable', () => {
    const sheet = sheetOf(['S: C5:q r:q D5:q~ D5:q | E5+G5:q F5:h.']);
    const notes = partNotes(sheet.staves[0], 1);
    expect(syllableNotes(notes).map(note => note.noteName)).toEqual(['C', 'D', 'E', 'F']);
  });

  test('stepping through the words skips rests and tied-over notes', () => {
    const sheet = sheetOf(['S: C5:q r:q D5:q~ D5:q | E5:h F5:h']);
    const ids = partNotes(sheet.staves[0], 1).map(note => note.id);
    expect(nextSyllableNote(sheet, ids[0])).toBe(ids[2]); // over the rest
    expect(nextSyllableNote(sheet, ids[2])).toBe(ids[4]); // over the tied-over D
    expect(nextSyllableNote(sheet, ids[4], -1)).toBe(ids[2]);
    expect(nextSyllableNote(sheet, ids[5])).toBeNull();
  });

  test('words are laid on the syllable notes; "_" holds, "‿" joins', () => {
    const sheet = sheetOf(['S: C5:q D5:q E5:q F5:q | G5:w']);
    const notes = partNotes(sheet.staves[0], 1);
    expect(layWords(notes, 'Csen- _ des Úr‿s éj too many', 1)).toBe(2);
    expect(notes.map(note => note.lyric)).toEqual(['Csen-', undefined, 'des', 'Úr s', 'éj']);
    expect(melismas(notes).map(run => [run.start.noteName, run.held.map(note => note.noteName)])).toEqual([['C', ['D']]]);
    expect(partWords(sheet.staves[0])).toEqual(['Csen- des Úr s éj']);
  });

  test('the same words in every part', () => {
    const same = sheetOf(['S: C5:h D5:h', 'A: A4:h B4:h', 'lyrics S: A- men', 'lyrics A: A- men']);
    expect(everyPartSingsTheSameWords(same.staves)).toBe(true);
    const different = sheetOf(['S: C5:h D5:h', 'A: A4:h B4:h', 'lyrics S: A- men', 'lyrics A: Glo- ria']);
    expect(everyPartSingsTheSameWords(different.staves)).toBe(false);
  });
});
