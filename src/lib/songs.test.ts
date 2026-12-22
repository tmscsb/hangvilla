import { describe, expect, test } from 'bun:test';
import { choirOnTwoStaves } from './editor';
import { SONGS } from './fixtures/songs';
import { lyricPlaces, lyricText, melismaSlurs, partNotes, setPartVerse, verseSyllables, verseText } from './lyrics';
import { sheetWithoutVerses, verseCount, type Sheet } from './music';
import { scoreParts } from './parts';
import { decodeSheet } from './sheet-url';

const songs = Object.entries(SONGS).map(([name, code]) => [name, decodeSheet(code)!] as [string, Sheet]);

describe('the real songs', () => {
  for (const [name, sheet] of songs) {
    test(`${name}: every part and verse comes back unchanged from the lyric editor`, () => {
      for (const part of scoreParts(sheet)) {
        const staff = sheet.staves.find(candidate => candidate.id === part.staffId)!;
        for (let verse = 1; verse <= verseCount(sheet); verse++) {
          const text = verseText(staff, part.voice, verse);
          const { sheet: next, extra } = setPartVerse(sheet, staff.id, part.voice, verse, text);
          expect({ part: part.label, verse, same: next === sheet, extra }).toEqual({ part: part.label, verse, same: true, extra: 0 });
        }
      }
    });
  }

  test('Csendes éj: "Csen" is held over the first two notes, under a slur', () => {
    const sheet = songs.find(([name]) => name === 'csendes')![1];
    for (const part of scoreParts(sheet)) {
      const staff = sheet.staves.find(candidate => candidate.id === part.staffId)!;
      const [first, second] = partNotes(staff, part.voice);
      if (first.lyric !== 'Csen-' || second.lyric) continue; // a part that sings it on one note
      expect(verseText(staff, part.voice, 1).startsWith('Csen_-des')).toBe(true);
      expect(melismaSlurs(sheet).get(first.id)).toBe('start');
      expect(melismaSlurs(sheet).get(second.id)).toBe('stop');
    }
    expect(verseSyllables(verseText(sheet.staves[0], 1, 1)).slice(0, 3)).toEqual(['Csen-', '_', 'des']);
  });

  test('Csendes éj: "Drá-ga kis-de-dük ál-ma-i-nál" as printed on the page', () => {
    const sheet = songs.find(([name]) => name === 'csendes')![1];
    const bars = (index: number) => sheet.staves.map(staff => staff.measures[index].notes.map(note => `${note.noteName}${note.octave}`).join(' '));
    expect(bars(6)).toEqual(['G4 G4 B4 A4 G4', 'B3 E4 G4 F4 E4', 'E3 B3 G3 A3 B3', 'E3 E3 E3 F3 G3']);
    expect(bars(7)).toEqual(['F4 G4 F4 D4', 'D4 E4 D4 B3', 'B3 B3 B3 F3', 'B3 B3 B3 B2']);
  });

  test('editing a word elsewhere keeps the held syllables', () => {
    const sheet = songs.find(([name]) => name === 'csendes')![1];
    const staff = sheet.staves[0];
    const text = verseText(staff, 1, 1).replace('szent-sé-ges', 'nagy-sá-ges');
    const { sheet: next } = setPartVerse(sheet, staff.id, 1, 1, text);
    const [first, second, third] = partNotes(next.staves[0], 1);
    expect([first.lyric, second.lyric, third.lyric]).toEqual(['Csen-', undefined, 'des']);
  });
});

describe('the real songs on two staves', () => {
  /** The first-verse syllables of one voice of a staff that are printed in a place. */
  function printed(sheet: Sheet, staffIndex: number, voice: 1 | 2, place: string): string {
    const places = lyricPlaces(sheet, sheet.staves[staffIndex]);
    return partNotes(sheet.staves[staffIndex], voice).filter(note => note.lyric && places.get(note.id) === place).map(note => note.lyric).join(' ').replace(/- /g, '-');
  }

  test('Magasztaljuk: where the voices part, the upper one goes above, by whole phrases', () => {
    const sheet = choirOnTwoStaves(songs.find(([name]) => name === 'magasz')![1])!;
    expect(sheet.sharedLyrics).toBeUndefined();
    expect(printed(sheet, 0, 1, 'above')).toBe('Di-cső-ség le-gyen Is-ten-nek ott fenn! Halld az é-jen át, an-gya-lok hang-ját:');
    expect(printed(sheet, 1, 1, 'above')).toBe('di-cső-ség le-gyen Is-te-nünk-nek o-da-fenn, zeng az é-jen át: Le-jött a Mes-si-ás, Halld, zeng az é-jen át: Le-jött a Mes-si-ás!');
  });

  for (const [name, sheet] of songs) {
    test(`${name}: every syllable is printed, and a repeated one is under the staff at the same moment`, () => {
      const merged = { ...choirOnTwoStaves(sheet)!, sharedLyrics: undefined };
      merged.staves.forEach((staff, index) => {
        const places = lyricPlaces(merged, staff);
        const words = (voice: 1 | 2, wanted: string) => partNotes(staff, voice).filter(note => note.lyric && places.get(note.id) === wanted);
        for (const voice of [1, 2] as const) for (const note of partNotes(staff, voice)) if (note.lyric) expect(places.has(note.id)).toBe(true);
        expect(words(2, 'above').length + words(2, 'repeated').length).toBe(0);
        const below = words(2, 'below').map(note => lyricText(note.lyric));
        for (const note of words(1, 'repeated')) expect(below).toContain(lyricText(note.lyric));
        expect(printed(merged, index, 2, 'below')).toBe(partNotes(staff, 2).map(note => note.lyric).filter(Boolean).join(' ').replace(/- /g, '-'));
      });
    });
  }
});

describe('hiding verses on the real songs', () => {
  for (const [name, sheet] of songs) {
    test(`${name}: the verses that stay keep their words and move up`, () => {
      const count = verseCount(sheet);
      const all = Array.from({ length: count }, (_, index) => index + 1);
      const text = (of: Sheet, verse: number) => scoreParts(of).map(part => verseText(of.staves.find(staff => staff.id === part.staffId)!, part.voice, verse));
      const first = sheetWithoutVerses(sheet, all.slice(1));
      expect(verseCount(first)).toBe(1);
      expect(text(first, 1)).toEqual(text(sheet, 1));
      const rest = sheetWithoutVerses(sheet, [1]);
      expect(verseCount(rest)).toBe(count - 1);
      expect(text(rest, 1)).toEqual(text(sheet, 2));
      expect(text(rest, count - 1)).toEqual(text(sheet, count));
      expect(sheetWithoutVerses(sheet, [])).toBe(sheet);
      expect(verseCount(sheetWithoutVerses(sheet, all))).toBe(1);
    });
  }
});
