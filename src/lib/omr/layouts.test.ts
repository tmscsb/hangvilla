/**
 * How the staffs of a page are put together: made-up music, and the choir's hymns set in
 * every layout and read back, as if the note reader had seen each staff without a mistake.
 */
import { describe, expect, test } from 'bun:test';
import { voicesOnSharedStaves } from '../editor';
import { SONGS } from '../fixtures/songs';
import { noteDurationBeats, type ChoirVoice, type Clef, type Note, type Sheet } from '../music';
import { DETECT_LAYOUTS, layoutVoices, type DetectLayout } from '../page-detect';
import { pageTextToSheet } from '../score-text';
import { decodeSheet } from '../sheet-url';
import { buildPageReading, type PageSymbols } from './reader';
import { buildScoreReading } from './score-from-pages';
import type { StaffSymbol } from './tromr';

const symbol = (rhythm: string, extra: Partial<StaffSymbol> = {}): StaffSymbol => ({ rhythm, pitch: '.', lift: '_', slur: '_', position: 'upper', x: 0, y: 0, ...extra });
const CLEF: Record<Clef, string> = { treble: 'clef_G2', treble8: 'clef_G2_8vb', bass: 'clef_F4' };

type Bars = Note[][];
interface StaffSpec { clef: Clef; voices: Bars[] }

/** What the note reader writes for a staff. Pitches are as they look: a tenor under a small 8 an octave above how it sounds. */
function staffSymbols({ clef, voices }: StaffSpec, key: number): StaffSymbol[] {
  const out = [symbol(CLEF[clef]), symbol(`keySignature_${key}`), symbol('timeSignature/4')];
  voices[0].forEach((_, bar) => {
    const starts: Array<{ at: number; voice: number; note: Note }> = [];
    voices.forEach((bars, voice) => {
      let at = 0;
      for (const note of bars[bar]) {
        starts.push({ at, voice, note });
        at += noteDurationBeats(note);
      }
    });
    starts.sort((a, b) => a.at - b.at || a.voice - b.voice);
    starts.forEach(({ at, voice, note }, index) => {
      if (index && starts[index - 1].at === at) out.push(symbol('chord', { position: '.' }));
      out.push(symbol(`${note.isRest ? 'rest' : 'note'}_${note.duration}${note.dotted ? '.' : ''}`, {
        position: voice ? 'upper2' : 'upper',
        ...(note.isRest ? {} : {
          pitch: `${note.noteName}${note.octave + (clef === 'treble8' ? 1 : 0)}`,
          lift: note.accidental === 'n' ? 'N' : note.accidental || '_',
          slur: note.tie ? 'slurStart' : '_',
        }),
      }));
    });
    out.push(symbol('barline'));
  });
  return out;
}

/** A page whose systems hold these staffs; `joined`: the line at the left was seen between the staffs of a system. */
function pageOf(systems: StaffSpec[][], key = 0, joined = true): PageSymbols {
  const specs = systems.flat();
  const starts = new Set(systems.map((_, index) => systems.slice(0, index).flat().length));
  return {
    width: 1000, height: 200 * specs.length,
    detection: {
      width: 1000, height: 200 * specs.length, heads: [], barlines: [],
      staffs: specs.map((_, index) => ({ left: 50, right: 950, spacing: 10, tops: [{ x: 50, y: 100 + 200 * index }, { x: 950, y: 100 + 200 * index }] })),
      joined: specs.slice(1).map((_, index) => joined && !starts.has(index + 1)),
    },
    staffs: specs.map(spec => staffSymbols(spec, key)),
  };
}

/** Bars of note text (as it sounds) as notes. */
function bars(text: string): Bars {
  const sheet = pageTextToSheet({ title: '', keySignature: 0, timeSignature: [4, 4], clefs: {}, lyrics: {}, systems: [[{ voice: 'soprano', bars: text.split('|').map(bar => bar.trim()) }]] });
  return sheet.staves[0].measures.map(measure => measure.notes);
}
const staff = (clef: Clef, ...voices: string[]): StaffSpec => ({ clef, voices: voices.map(bars) });
const linesOf = (page: PageSymbols) => Object.fromEntries(buildPageReading(page).page.systems[0].map(line => [line.voice, line.bars.join(' | ')]));

const S = 'C5:q D5:q E5:h | D5:w';
const A = 'E4:q G4:q G4:h | G4:w';
const T = 'G3:q B3:q C4:h | B3:w';
const B = 'C3:q G2:q C3:h | G2:w';

describe('which staffs sound together', () => {
  const layoutOf = (system: StaffSpec[], joined = true) => buildPageReading(pageOf([system, system, system], 0, joined)).found.layout;

  test('three staffs: soprano and alto on one, tenor, bass', () => {
    const system = [staff('treble', S, A), staff('treble8', T), staff('bass', B)];
    expect(layoutOf(system)).toBe('sa-t-b');
    expect(linesOf(pageOf([system, system]))).toEqual({ soprano: S, alto: A, tenor: T, bass: B });
    expect(buildPageReading(pageOf([system])).page.clefs).toEqual({ soprano: 'treble', alto: 'treble', tenor: 'treble8', bass: 'bass' });
  });

  test('the tenor may stand in the bass clef', () => {
    const system = [staff('treble', S, A), staff('bass', T), staff('bass', B)];
    expect(layoutOf(system)).toBe('sa-t-b');
    expect(linesOf(pageOf([system])).tenor).toBe(T);
  });

  test('three staffs: soprano, alto, tenor and bass on one', () => {
    const system = [staff('treble', S), staff('treble', A), staff('bass', T, B)];
    expect(layoutOf(system)).toBe('s-a-tb');
    expect(linesOf(pageOf([system]))).toEqual({ soprano: S, alto: A, tenor: T, bass: B });
  });

  test('three staffs of one voice each: soprano, alto, bass', () => {
    const system = [staff('treble', S), staff('treble', A), staff('bass', B)];
    expect(layoutOf(system)).toBe('s-a-b');
    expect(linesOf(pageOf([system]))).toEqual({ soprano: S, alto: A, bass: B });
  });

  test('two and four staffs are read as before', () => {
    expect(layoutOf([staff('treble', S, A), staff('bass', T, B)])).toBe('satb-2');
    expect(layoutOf([staff('treble', S), staff('treble', A), staff('treble8', T), staff('bass', B)])).toBe('one-per-staff');
  });

  test('a stray line at the left does not make three staffs of a hymn page', () => {
    const hymn = [staff('treble', S, A), staff('bass', T, B)];
    const page = pageOf([hymn, hymn, hymn]);
    page.detection.joined = [true, true, false, true, true];
    expect(buildPageReading(page).found.layout).toBe('satb-2');
  });

  test('when the line at the left was only seen in one place, the clefs tell', () => {
    const system = [staff('treble', S, A), staff('treble8', T), staff('bass', B)];
    const page = pageOf([system, system], 0, false);
    page.detection.joined = [false, true, false, false, false];
    expect(buildPageReading(page).found.layout).toBe('sa-t-b');
  });
});

describe('the tenor\'s treble clef', () => {
  test('sounds an octave lower than it looks', () => {
    const page = pageOf([[staff('treble', S), staff('treble', A), staff('treble8', T), staff('bass', B)]]);
    expect(page.staffs[2].find(entry => entry.rhythm === 'note_4')?.pitch).toBe('G4');
    expect(linesOf(page).tenor).toBe(T);
  });

  test('also where the small 8 was not seen, on one line or on all', () => {
    const system = [staff('treble', S, A), staff('treble8', T), staff('bass', B)];
    for (const missed of [[1], [4], [1, 4]]) {
      const page = pageOf([system, system]);
      for (const index of missed) page.staffs[index][0].rhythm = 'clef_G2';
      const { page: read } = buildPageReading(page);
      expect(read.clefs.tenor).toBe('treble8');
      expect(read.systems.map(lines => lines.find(line => line.voice === 'tenor')!.bars.join(' | '))).toEqual([T, T]);
    }
  });
});

describe('ties that run on', () => {
  const held = (bass: string) => [staff('treble', S, A), staff('treble8', T), staff('bass', bass)];
  const bassOf = (pages: PageSymbols[]) => buildScoreReading(pages, { title: 't' }).page.systems.map(lines => lines.find(line => line.voice === 'bass')!.bars.join(' | '));
  /** The last note of a page's staff with the start of a tie or slur on it. */
  function runOn(page: PageSymbols, index: number): PageSymbols {
    page.staffs[index].filter(entry => entry.rhythm.startsWith('note')).at(-1)!.slur = 'slurStart';
    return page;
  }

  test('into the next line', () => {
    expect(bassOf([runOn(pageOf([held('C3:w | D3:w'), held('D3:w | C3:w')]), 2)])).toEqual(['C3:w | D3:w~', 'D3:w | C3:w']);
  });

  test('onto the next page, with the accidental', () => {
    const [first, second] = [pageOf([held('C3:w | F#3:w')]), pageOf([held('F3:w | G3:w')])];
    expect(bassOf([runOn(first, 2), second])).toEqual(['C3:w | F#3:w~', 'F#3:w | G3:w']);
  });

  test('a slur to another note is not a tie', () => {
    expect(bassOf([runOn(pageOf([held('C3:w | D3:w')]), 2), pageOf([held('E3:w | C3:w')])])).toEqual(['C3:w | D3:w', 'E3:w | C3:w']);
  });
});

describe('the real songs, set in every layout and read back', () => {
  const songs = Object.entries(SONGS).map(([name, code]) => [name, decodeSheet(code)!] as [string, Sheet]);
  const sung = (sheet: Sheet, voice: ChoirVoice) => sheet.staves.find(entry => entry.choirVoice === voice)!.measures
    .map(measure => measure.notes.map(note => (note.isRest ? 'r' : `${note.noteName}${note.accidental}${note.octave}`) + `:${note.duration}${note.dotted ? '.' : ''}${note.tie ? '~' : ''}`).join(' '));

  for (const [name, song] of songs) {
    for (const layout of DETECT_LAYOUTS.filter(choice => choice !== 'melody') as DetectLayout[]) {
      test(`${name}, ${layout}`, () => {
        const staffs = layoutVoices(layout);
        const count = song.staves[0].measures.length;
        const systems: StaffSpec[][] = [];
        for (let from = 0; from < count; from += 4) {
          systems.push(staffs.map(voices => ({
            clef: voices.includes('bass') ? 'bass' : voices[0] === 'tenor' ? 'treble8' : 'treble',
            voices: voices.map(voice => song.staves.find(entry => entry.choirVoice === voice)!.measures.slice(from, from + 4).map(measure => measure.notes)),
          })));
        }
        const reading = buildScoreReading([pageOf(systems, song.keySignature)], { title: name });
        expect(reading.layout).toBe(layout);
        expect(reading.bars).toBe(count);
        const sheet = pageTextToSheet(reading.page);
        for (const voice of staffs.flat()) expect(sung(sheet, voice)).toEqual(sung(song, voice));
        // On the staffs of the page again, nothing lost.
        const shared = voicesOnSharedStaves(sheet, staffs);
        expect(shared.staves.map(entry => [entry.choirVoice, entry.voice2ChoirVoice].filter(Boolean))).toEqual(staffs.map(voices => [...voices]));
      });
    }
  }
});
