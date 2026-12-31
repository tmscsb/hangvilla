import { describe, expect, test } from 'bun:test';
import { formatPageText, pageTextToSheet, type PageText } from '../score-text';
import { choirOnTwoStaves } from '../editor';
import { buildPageReading, type PageSymbols } from './reader';
import { buildScoreReading, joinPages, type ReadPageResult } from './score-from-pages';
import symbols from '../fixtures/omr/magasztaljuk-page-2.symbols.json';
import melodySymbols from '../fixtures/omr/csendes-melody.symbols.json';

const found = { keySignature: 0, timeSignature: [4, 4] as [number, number], layout: 'satb-2' as const };

function page(systems: string[][][], extra: Partial<PageText> = {}): PageText {
  return {
    title: '', keySignature: 0, timeSignature: [4, 4], clefs: {}, lyrics: {}, ...extra,
    systems: systems.map(system => system.map((bars, index) => ({ voice: (['soprano', 'bass'] as const)[index], bars }))),
  };
}

const read = (text: PageText, extra: Partial<NonNullable<ReadPageResult['result']>> = {}): ReadPageResult => ({
  width: 1000, height: 2000, staffs: 4,
  result: { page: text, problems: [], boxes: [], found, layout: 'satb-2', ...extra },
});

describe('joinPages', () => {
  test('pages follow each other; bars keep their place on their own picture', () => {
    const one = read(page([[['C5:w', 'D5:w'], ['C3:w', 'D3:w']]]), {
      boxes: [{ bar: 2, system: 1, position: 2, left: 500, right: 900, top: 200, bottom: 600 }],
    });
    const two = read(page([[['E5:w'], ['E3:w']], [['F5:w', 'G5:w'], ['F3:w', 'G3:w']]]), {
      problems: [{ bar: 3, system: 2, position: 2, voice: 'bass', message: 'compare' }],
      boxes: [{ bar: 2, system: 2, position: 1, left: 100, right: 400, top: 1000, bottom: 1400 }],
    });
    const score = joinPages([one, two], 'Two pages');
    expect(score.bars).toBe(5);
    expect(score.page.title).toBe('Two pages');
    expect(score.page.systems).toHaveLength(3);
    expect(score.checks).toEqual([{ measure: 4, voice: 'bass', message: 'compare' }]);
    expect(score.places).toEqual([
      { measure: 1, page: 0, left: 0.5, right: 0.9, top: 0.1, bottom: 0.3 },
      { measure: 3, page: 1, left: 0.1, right: 0.4, top: 0.5, bottom: 0.7 },
    ]);
    expect(score.pages).toEqual([{ staffs: 4, bars: 2 }, { staffs: 4, bars: 3 }]);
  });

  test('words run on over the pages, a tie between them takes no syllable; a tempo mark further on is a change', () => {
    const one = read(page([[['C5:h', 'D5:h E5:h~'], ['C3:h', 'D3:w']]], { pickup: 2, tempo: 60 }), {
      runOn: ['soprano'],
      words: { verses: { soprano: [['Hull', 'a', 'hó']], bass: [['Hull', 'a'], ['Zúg', 'a']] }, doubts: [], tempos: [{ measure: 0, tempo: 60 }], title: 'Téli dal' },
    });
    const two = read(page([[['E5:h F5:h', 'G5:w'], ['E3:w', 'F3:w']]]), {
      words: { verses: { soprano: [['', 'nagy', 'hó']], bass: [['nagy', 'hó']] }, doubts: [], tempos: [{ measure: 1, tempo: 90 }], title: 'Not this' },
    });
    const score = joinPages([one, two], 'x');
    expect(score.title).toBe('Téli dal');
    expect(score.page.tempo).toBe(60);
    expect(score.page.changes).toEqual([{ measure: 3, tempoChange: 90 }]);
    expect(score.page.lyrics).toEqual({ soprano: 'Hull a hó nagy hó', bass: 'Hull a nagy hó' });
    expect(score.page.verses).toEqual({ bass: ['Zúg a'] });
  });

  test('a bar split over a line break becomes one bar again', () => {
    const text = page([
      [['C5:q', 'D5:w', 'E5:h.'], ['C3:q', 'D3:w', 'E3:h.']],
      [['F5:q', 'G5:w'], ['F3:q', 'G3:w']],
    ], { pickup: 1 });
    const score = joinPages([read(text, {
      problems: [
        { bar: 2, system: 1, position: 3, voice: 'soprano', message: '3 beats, the bar needs 4' },
        { bar: 3, system: 2, position: 1, voice: 'soprano', message: '1 beats, the bar needs 4' },
        { bar: 4, system: 2, position: 2, voice: 'bass', message: 'Auto-detect does not see G3 here' },
      ],
      boxes: [
        { bar: 2, system: 1, position: 3, left: 600, right: 900, top: 0, bottom: 400 },
        { bar: 3, system: 2, position: 1, left: 100, right: 200, top: 500, bottom: 900 },
        { bar: 4, system: 2, position: 2, left: 200, right: 900, top: 500, bottom: 900 },
      ],
    })], 'Split');
    expect(score.bars).toBe(4);
    expect(score.page.systems.map(system => system[0].bars)).toEqual([['C5:q', 'D5:w', 'E5:h. F5:q'], ['G5:w']]);
    expect(score.checks).toEqual([{ measure: 3, voice: 'bass', message: 'Auto-detect does not see G3 here' }]);
    expect(score.places.map(place => place.measure)).toEqual([2, 3]);
  });

  test('a page without staffs is reported and skipped', () => {
    const score = joinPages([{ width: 10, height: 10, staffs: 0 }, read(page([[['C5:w'], ['C3:w']]]))], 'x');
    expect(score.pages).toEqual([{ staffs: 0, bars: 0 }, { staffs: 4, bars: 1 }]);
    expect(score.bars).toBe(1);
  });
});

describe('a real page (Magasztaljuk Istenünket, page 2, as the note reader saw it)', () => {
  const read = symbols as unknown as PageSymbols;

  test('key, time and layout are found on the page', () => {
    expect(buildPageReading(read).found).toEqual({ keySignature: -5, timeSignature: [4, 4], layout: 'satb-2' });
  });

  test('the first line reads as printed', () => {
    const text = formatPageText(buildPageReading(read, { title: 't' }).page);
    expect(text).toContain('S: C5:q. C5:e D5:q D5:q | E5:h. A4:e. A4:s | A4:h. B4:q');
    expect(text).toContain('B: E3:q. E3:e E3:q E3:q | A3:h. r:q | D3:h. D3:q');
  });

  test('it becomes a score on two staves, every bar findable on the photo', () => {
    const score = buildScoreReading([read], { title: 'Magasztaljuk' });
    expect(score.bars).toBe(10);
    expect(score.places.map(place => place.measure)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    for (const place of score.places) {
      expect(place.right).toBeGreaterThan(place.left);
      expect(place.bottom).toBeLessThanOrEqual(1);
    }
    const sheet = choirOnTwoStaves(pageTextToSheet(score.page))!;
    expect(sheet.staves).toHaveLength(2);
    expect(sheet.staves[0].measures).toHaveLength(10);
    expect(sheet.keySignature).toBe(-5);
  });

  test('choosing another key or time re-reads the bars without the model', () => {
    const score = buildScoreReading([read], { title: 't', keySignature: 0, timeSignature: [3, 4] });
    expect(score.page.keySignature).toBe(0);
    expect(score.page.timeSignature).toEqual([3, 4]);
    expect(score.checks.some(check => /beats, the bar needs 3/.test(check.message))).toBe(true);
  });
});

describe('a page with one voice (the melody of Csendes éj, three staffs)', () => {
  const read = melodySymbols as unknown as PageSymbols;

  test('is one voice, every staff going on where the one above ended', () => {
    expect(buildPageReading(read).found).toEqual({ keySignature: -2, timeSignature: [6, 8], layout: 'melody' });
    const score = buildScoreReading([read], { title: 'Csendes éj' });
    expect(score.page.systems.map(system => system.map(line => line.voice))).toEqual([['soprano'], ['soprano'], ['soprano']]);
    expect(score.bars).toBe(12);
    expect(score.places).toHaveLength(12);
    const sheet = pageTextToSheet(score.page);
    expect(sheet.staves.map(staff => staff.choirVoice)).toEqual(['soprano']);
    expect(sheet.staves[0].measures).toHaveLength(12);
  });

  test('staffs joined by a line are never taken for one voice', () => {
    const joined = { ...read, detection: { ...read.detection, joined: [true, false] } };
    expect(buildPageReading(joined).found.layout).not.toBe('melody');
  });

  test('the layout can still be chosen by hand', () => {
    expect(buildScoreReading([read], { title: 't', layout: 'satb-2' }).page.systems[0].map(line => line.voice)).toEqual(['soprano', 'alto', 'tenor', 'bass']);
  });
});
