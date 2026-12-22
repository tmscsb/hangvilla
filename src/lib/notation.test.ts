import { describe, expect, test } from 'bun:test';
import { choirOnTwoStaves } from './editor';
import { partNotes } from './lyrics';
import { beamUnit, planScore, staffStep } from './notation';
import { pageTextToSheet, parsePageText } from './score-text';

function sheetOf(lines: string[], time = '4/4') {
  const parsed = parsePageText(['title: Notation', `time: ${time}`, '', 'system 1', ...lines].join('\n'));
  if (!parsed.ok) throw new Error(parsed.error);
  return pageTextToSheet(parsed.page);
}

describe('notation decisions', () => {
  test('staff steps from the middle line', () => {
    expect(staffStep({ noteName: 'B', octave: 4 }, 'treble')).toBe(0);
    expect(staffStep({ noteName: 'D', octave: 3 }, 'bass')).toBe(0);
    expect(staffStep({ noteName: 'B', octave: 3 }, 'treble8')).toBe(0);
    expect(staffStep({ noteName: 'G', octave: 4 }, 'treble')).toBe(-2);
  });

  test('a beamed group shares one stem, set by its note farthest from the middle line', () => {
    const sheet = sheetOf(['S: A4:e C6:e G4:e F4:e r:h']);
    const { stems } = planScore(sheet);
    const ids = partNotes(sheet.staves[0], 1).map(note => note.id);
    // A4 C6 | G4 F4: C6 (+6) is farthest in the first beat, F4 (−3) in the second.
    expect(ids.slice(0, 4).map(id => stems.get(id))).toEqual(['down', 'down', 'up', 'up']);
  });

  test('one voice: a held-syllable slur goes on the notehead side, opposite the stems', () => {
    // Tenor in the bass clef, stems down: the slur goes above.
    const tenor = sheetOf(['T: C4:e B3:e A3:e G3:e C4:h', 'lyrics T: Ky- _ _ _ e']);
    const down = planScore(tenor);
    const [first] = partNotes(tenor.staves[0], 1);
    expect(down.stems.get(first.id)).toBe('down');
    expect(down.slurs.get(first.id)).toEqual([{ type: 'start', number: 1, placement: 'above' }]);
    // Low soprano notes, stems up: the slur goes below.
    const soprano = sheetOf(['S: C4:e D4:e E4:e F4:e G4:h', 'lyrics S: Ky- _ _ _ e']);
    const up = planScore(soprano);
    expect(up.slurs.get(partNotes(soprano.staves[0], 1)[0].id)?.[0].placement).toBe('below');
  });

  test('two voices on a staff: the upper voice slurs above, the lower below', () => {
    const sheet = choirOnTwoStaves(sheetOf([
      'S: C5:e D5:e E5:q F5:h', 'A: A4:e B4:e C5:q D5:h', 'T: E4:h F4:h', 'B: A2:h D3:h',
      'lyrics S: Ky- _ ri- e', 'lyrics A: Ky- _ ri- e', 'lyrics T: Ky- e', 'lyrics B: Ky- e',
    ]))!;
    const { slurs } = planScore(sheet);
    expect(slurs.get(partNotes(sheet.staves[0], 1)[0].id)?.[0].placement).toBe('above');
    expect(slurs.get(partNotes(sheet.staves[0], 2)[0].id)?.[0].placement).toBe('below');
  });

  test('beams group by the dotted quarter in compound time; 3/8 is one group a bar', () => {
    expect(beamUnit([6, 8])).toBe(1.5);
    expect(beamUnit([3, 8])).toBe(1.5);
    expect(beamUnit([4, 4])).toBe(1);
    expect(beamUnit([2, 2])).toBe(2);
  });
});
