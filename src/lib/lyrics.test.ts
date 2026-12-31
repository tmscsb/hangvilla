import { describe, expect, test } from 'bun:test';
import { everyPartSingsTheSameWords, layWords, lyricContinues, lyricText, melismas, nextSyllableNote, partNotes, partWords, setPartVerse, syllableNotes, verseSyllables, verseText, verseTokens } from './lyrics';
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

  test('notes without words that strike a pitch again are not a held syllable', () => {
    const slurred = (bars: string, words: string) => {
      const notes = partNotes(sheetOf([`S: ${bars}`]).staves[0], 1);
      layWords(notes, words, 1);
      return melismas(notes).length;
    };
    expect(slurred('C5:q D5:q D5:q D5:q | E5:w', 'bam, _ _ _ bam')).toBe(0);
    expect(slurred('C5:q D5:q E5:q D5:q | E5:w', 'A- _ _ _ men')).toBe(1);
  });

  test('the same words in every part', () => {
    const same = sheetOf(['S: C5:h D5:h', 'A: A4:h B4:h', 'lyrics S: A- men', 'lyrics A: A- men']);
    expect(everyPartSingsTheSameWords(same.staves)).toBe(true);
    const different = sheetOf(['S: C5:h D5:h', 'A: A4:h B4:h', 'lyrics S: A- men', 'lyrics A: Glo- ria']);
    expect(everyPartSingsTheSameWords(different.staves)).toBe(false);
  });
});

describe('a verse as plain text', () => {
  test('hyphens split words into syllables, "_" holds, "‿" or "+" joins', () => {
    expect(verseSyllables('Csen-des éj, szent-sé-ges éj!')).toEqual(['Csen-', 'des', 'éj,', 'szent-', 'sé-', 'ges', 'éj!']);
    expect(verseSyllables('Csen - des  éj_ _')).toEqual(['Csen-', 'des', 'éj', '_', '_']);
    expect(verseSyllables('Csen_-des éj,__')).toEqual(['Csen-', '_', 'des', 'éj,', '_', '_']);
    expect(verseSyllables('Csen- _ des')).toEqual(['Csen-', '_', 'des']); // the older way still reads
    expect(verseSyllables('Glo-_ ri-a Úr+s')).toEqual(['Glo-', '_', 'ri-', 'a', 'Úr‿s']);
  });

  test('each syllable knows where it is written', () => {
    const text = 'Csen_-des éj,';
    expect(verseTokens(text).map(token => [token.syllable, text.slice(token.start, token.end)]))
      .toEqual([['Csen-', 'Csen'], ['_', '_'], ['des', 'des'], ['éj,', 'éj,']]);
  });

  test('a verse written in, read back the same, and short text clears the rest', () => {
    const sheet = sheetOf(['S: C5:q D5:q E5:q F5:q | G5:q A5:q B5:q C6:q']);
    const staff = sheet.staves[0];
    const first = setPartVerse(sheet, staff.id, 1, 1, 'Csen-des _ éj, szent-sé-ges éj! extra');
    expect(first.extra).toBe(1);
    expect(verseText(first.sheet.staves[0], 1, 1)).toBe('Csen-des_ éj, szent-sé-ges éj!');
    const second = setPartVerse(first.sheet, staff.id, 1, 1, 'Ho-san');
    expect(verseText(second.sheet.staves[0], 1, 1)).toBe('Ho-san');
    expect(partNotes(second.sheet.staves[0], 1).filter(note => note.lyric).length).toBe(2);
    // Verse 2 leaves verse 1 alone.
    const third = setPartVerse(second.sheet, staff.id, 1, 2, 'A-men');
    expect(verseText(third.sheet.staves[0], 1, 1)).toBe('Ho-san');
    expect(verseText(third.sheet.staves[0], 1, 2)).toBe('A-men');
  });

  test('a held syllable inside a word is glued to it', () => {
    const sheet = sheetOf(['S: C5:q D5:q E5:h']);
    const { sheet: next } = setPartVerse(sheet, sheet.staves[0].id, 1, 1, 'Glo-_ ri');
    expect(verseText(next.staves[0], 1, 1)).toBe('Glo_-ri');
    expect(verseSyllables('Glo_-ri')).toEqual(['Glo-', '_', 'ri']);
  });
});
