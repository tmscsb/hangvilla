import { describe, expect, test } from 'bun:test';
import type { OmrEvent, PartMeasure } from '../omr-musicxml';
import type { DetectedHead, DetectedStaff } from '../page-detect';
import type { TextChar, TextLine } from './text';
import { lineSyllables, lyricsLine, placeSyllables, readWords, splitWord, type WordsInput } from './words';

const SPACING = 10;
const SIZE = 24;

/** A line of print: words at places, "-" and "_" as strokes. "Ma@100 -@120 ma@140". */
function print(text: string, y: number, more: Partial<TextLine> & { sure?: number } = {}): TextLine {
  const { sure = 0.99, ...rest } = more;
  const chars: TextChar[] = [];
  for (const item of text.split(' ')) {
    const [word, at] = item.split('@');
    const letters = [...word];
    if (chars.length) chars.push({ text: ' ', x: Number(at) - 20, sure: 1 });
    letters.forEach((letter, index) => chars.push({ text: letter, x: Number(at) + (index - (letters.length - 1) / 2) * 10, sure }));
  }
  return { chars, left: chars[0].x - 5, right: chars[chars.length - 1].x + 5, yLeft: y, yRight: y, size: SIZE, ...rest };
}

const staffAt = (y: number): DetectedStaff => ({ left: 50, right: 900, tops: [{ x: 50, y }, { x: 900, y }], spacing: SPACING });

/** A bar of quarters at these places; "r100" a rest, "~" ties on, "2:" the lower voice. */
function bar(text: string): PartMeasure {
  const at: Record<number, number> = {};
  const events = text.split(' ').map((item): OmrEvent => {
    const [, second, rest, x, tie] = /^(2:)?(r)?(\d+)(~)?$/.exec(item)!;
    const voice = second ? 2 : 1;
    const start = at[voice] ?? 0;
    at[voice] = start + 24;
    return { voice, at: start, length: 24, type: 'quarter', dotted: false, rest: !!rest, x: Number(x), pitches: rest ? [] : [{ step: 'C', alter: 0, octave: 4, ...(tie ? { tie: true } : {}) }] };
  });
  return { events, newSystem: false, divisions: 24 };
}

const headsOf = (staff: number, bars: PartMeasure[]): DetectedHead[] => bars.flatMap(measure => measure.events)
  .filter(event => !event.rest)
  .map(event => ({ staff, x: event.x!, y: 0, step: 4, hollow: false, duration: '4', dotted: false, stem: 'up', group: 0 }));

/** One system: soprano and alto on the upper staff, tenor and bass on the lower one. */
function page(lines: TextLine[], upper: PartMeasure[], lower: PartMeasure[]): WordsInput {
  return {
    lines,
    staffs: [staffAt(200), staffAt(400)],
    heads: [...headsOf(0, upper), ...headsOf(1, lower)],
    voices: [['soprano', 'alto'], ['tenor', 'bass']],
    parts: [upper, lower],
    systems: [{ staff: 0, from: 0, to: upper.length }],
  };
}

const FOUR = '100 200 300 400';

describe('lineSyllables', () => {
  const texts = (line: TextLine, over = false) => lineSyllables(line, over).map(({ text, continues }) => `${text}${continues ? '-' : ''}`);

  test('hyphens join syllables, a line holds one', () => {
    expect(texts(print('Hó@100 -@130 pe@160 hely@230', 0))).toEqual(['Hó-', 'pe', 'hely']);
    expect(lineSyllables(print('száll_@100 a@200', 0)).map(({ held }) => held)).toEqual([true, false]);
  });

  test('numbers, dynamics and remarks in brackets are not sung', () => {
    expect(texts(print('1.@60 Hull@100 a@200 pp@240 hó,@300 (dúdolva)@400 nagy@500 12@600', 0))).toEqual(['Hull', 'a', 'hó,', 'nagy']);
  });

  test('directions over a staff are not words', () => {
    expect(texts(print('Tranquillo@100', 0), true)).toEqual([]);
    expect(texts(print('poco@100 rit.@200', 0), true)).toEqual([]);
  });

  test('two words printed too close are two words', () => {
    expect(texts(print('hó,száll@100', 0))).toEqual(['hó,', 'száll']);
  });
});

describe('splitWord', () => {
  test('by Hungarian syllables', () => {
    expect(splitWord('csillag', 2)).toEqual(['csil-', 'lag']);
    expect(splitWord('mennyei', 3)).toEqual(['men-', 'nye-', 'i']);
    expect(splitWord('hosszú', 2)).toEqual(['hos-', 'szú']);
    expect(splitWord('hó', 2)).toEqual(['hó']);
  });
});

describe('placeSyllables', () => {
  const syllables = (text: string) => lineSyllables(print(text, 0));

  test('each goes to the note it stands under, others stay empty', () => {
    const placed = placeSyllables(syllables('Hó@102 száll@305'), [100, 200, 300, 400], SPACING);
    expect(placed.notes.map(place => place?.syllable)).toEqual([0, undefined, 1, undefined]);
  });

  test('a syllable without a note is left over, not pushed on', () => {
    const placed = placeSyllables(syllables('Hó@100 száll@200 le@300'), [100, 300], SPACING);
    expect(placed.left).toEqual([1]);
    expect(placed.notes.map(place => place?.syllable)).toEqual([0, 2]);
  });
});

describe('readWords', () => {
  test('a line between the staffs belongs to every voice that has no line of its own', () => {
    const { verses, doubts } = readWords(page([print('Hull@100 a@200 fe@300 -@350 hér@400 hó@600', 300)], [bar(FOUR), bar('600')], [bar(FOUR), bar('600')]));
    for (const voice of ['soprano', 'alto', 'tenor', 'bass'] as const) expect(verses[voice]).toEqual([['Hull', 'a', 'fe-', 'hér', 'hó']]);
    expect(doubts).toEqual([]);
  });

  test('stacked lines are verses, without their numbers', () => {
    const { verses } = readWords(page([
      print('1.@60 Hull@100 a@200 lágy@300 hó@400', 290),
      print('2.@60 Zúg@100 a@200 szél@300 már@400', 316),
    ], [bar(FOUR)], [bar(FOUR)]));
    expect(verses.soprano).toEqual([['Hull', 'a', 'lágy', 'hó'], ['Zúg', 'a', 'szél', 'már']]);
  });

  test('a line found in two pieces that overlap keeps all its words', () => {
    const { verses } = readWords(page([print('Hull@100 a@200 lágy@300', 300), print('lágy@300 hó@400', 302)], [bar(FOUR)], [bar(FOUR)]));
    expect(verses.soprano).toEqual([['Hull', 'a', 'lágy', 'hó']]);
  });

  test('a tied note takes no syllable, a rest none either', () => {
    const { verses } = readWords(page([print('Hó@100 száll@400', 300)], [bar('100~ 200 r300 400')], [bar('100~ 200 r300 400')]));
    expect(verses.soprano).toEqual([['Hó', '', 'száll']]);
    expect(lyricsLine(verses.soprano![0], ['C4:q~ C4:q r:q C4:q'])).toBe('Hó száll');
  });

  test('a second line above the staff is the soprano’s, where it fits its notes', () => {
    const upper = [bar(FOUR), bar('r500 600 700 800 2:500 2:600 2:700 2:800')];
    const { verses } = readWords(page([
      print('szép@600 fe@700 -@750 hér@800', 150),
      print('Hull@100 a@200 lágy@300 hó,@400 száll@500 a@600 nagy@700 hó@800', 300),
    ], upper, [bar(FOUR), bar('500 600 700 800')]));
    expect(verses.soprano![0].slice(4)).toEqual(['szép', 'fe-', 'hér']);
    expect(verses.alto![0].slice(4)).toEqual(['száll', 'a', 'nagy', 'hó']);
  });

  test('a line under the lower staff is the bass’s', () => {
    const { verses } = readWords(page([
      print('Hull@100 a@200 lágy@300 hó@400', 300),
      print('Bim@100 bam@300', 480),
    ], [bar(FOUR)], [bar('100 200 300 400 2:100 2:300')].map(measure => {
      for (const event of measure.events) if (event.voice === 2) { event.length = 48; event.at *= 2; }
      return measure;
    })));
    expect(verses.tenor).toEqual([['Hull', 'a', 'lágy', 'hó']]);
    expect(verses.bass).toEqual([['Bim', 'bam']]);
  });

  test('a word that is hard to read, or that has no note, is said to be so', () => {
    const { doubts } = readWords(page([print('Hull@100 tüz@200', 300, { sure: 0.99 }), print('hó@300', 300, { sure: 0.75 })], [bar('100 200 300')], [bar('100 200 300')]));
    expect(doubts).toEqual([]);
    const line = print('Hull@100 a@200 hó@300', 300);
    line.chars[line.chars.length - 1].sure = 0.4;
    expect(readWords(page([line], [bar('100 200 300')], [bar('100 200 300')])).doubts.map(({ measure, message }) => [measure, message]))
      .toEqual([[0, 'the word “hó” is hard to read here']]);
    expect(readWords(page([print('Hull@100 a@200 nagy@250 hó@300', 300)], [bar('100 200 300')], [bar('100 200 300')])).doubts.length).toBeGreaterThan(0);
  });

  test('ő and ö: written one way all through, long at the end of a word', () => {
    const line = print('ső@100 Eső@200 öreg@300 idö@400', 300);
    const { verses } = readWords(page([line], [bar(FOUR)], [bar(FOUR)]));
    expect(verses.soprano![0][3]).toBe('idő');
  });

  test('title, composer and tempo come from the lines above', () => {
    const result = readWords(page([
      print('Téli@430 dal@520', 40, { size: 44 }),
      print('Kiss@780 Anna@850 (1901-1980)@900', 60),
      print('Tranquillo@120', 130, { metronome: { beat: 1.5, count: 60 } }),
      print('Hull@100 a@200 fe@300 -@350 hér@400', 300),
    ], [bar(FOUR)], [bar(FOUR)]));
    expect(result.title).toBe('Téli dal');
    expect(result.tempos).toEqual([{ measure: 0, tempo: 90 }]);
    expect(result.verses.soprano).toEqual([['Hull', 'a', 'fe-', 'hér']]);
  });

  test('no print, no words', () => {
    expect(readWords(page([], [bar(FOUR)], [bar(FOUR)]))).toEqual({ verses: {}, doubts: [], tempos: [] });
  });
});
