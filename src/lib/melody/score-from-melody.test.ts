import { describe, expect, test } from 'bun:test';
import type { Heard } from 'melody-from-audio';
import { SONGS } from '../fixtures/songs';
import { measureCapacity, noteDurationBeats, notePitchLabel, noteToMidiInKey, type Sheet } from '../music';
import { normalizeSheet } from '../score';
import { decodeSheet } from '../sheet-url';
import { findKey, scoreFromMelody, upbeatAt } from './score-from-melody';

/** Notes as [pitch, start, length] in beats, sung at 120 a minute over beats that were heard. */
function heard(notes: Array<[pitch: number, at: number, beats: number]>, extra: Partial<Heard> = {}): Heard {
  const count = 40;
  return {
    notes: notes.map(([pitch, at, beats]) => ({ pitch, start: at / 2, end: (at + beats) / 2 })),
    tempo: 120,
    meter: '4/4',
    beats: { beats: Array.from({ length: count }, (_, i) => i / 2), downbeats: Array.from({ length: count / 4 }, (_, i) => i * 2) },
    ...extra,
  };
}

const LETTERS: Record<string, string> = { '1': 'w', '2': 'h', '4': 'q', '8': 'e', '16': 's' };
const written = (sheet: Sheet) => sheet.staves[0].measures.map(measure => measure.notes.map(note =>
  `${note.isRest ? 'r' : notePitchLabel(note)}:${LETTERS[note.duration]}${note.dotted ? '.' : ''}${note.tie ? '~' : ''}`).join(' '));

/** Every bar as long as the bar holds, or empty. */
function barsAreFull(sheet: Sheet): boolean {
  return sheet.staves[0].measures.every((measure, index) => !measure.notes.length
    || Math.abs(measure.notes.reduce((sum, note) => sum + noteDurationBeats(note), 0) - measureCapacity(sheet, index)) < 1e-6);
}

describe('scoreFromMelody', () => {
  test('one soprano staff with the heard tempo and time, the last bar filled up', () => {
    const { sheet, bars } = scoreFromMelody(heard([[72, 0, 1], [74, 1, 1], [76, 2, 2], [72, 4, 2]]), { title: 'Tune' });
    expect(sheet).toMatchObject({ title: 'Tune', tempo: 120, timeSignature: [4, 4], keySignature: 0 });
    expect(sheet.staves).toHaveLength(1);
    expect(sheet.staves[0]).toMatchObject({ clef: 'treble', choirVoice: 'soprano' });
    expect(written(sheet)).toEqual(['C5:q D5:q E5:h', 'C5:h r:h']);
    expect(bars).toBe(2);
  });

  test('uneven singing lands on the eighths; a breath is no rest, a silence is one', () => {
    const { sheet } = scoreFromMelody(heard([[72, 0.06, 0.8], [74, 0.95, 0.3], [76, 1.55, 0.35], [77, 2.04, 0.9], [79, 4, 4]]), { title: '' });
    expect(written(sheet)).toEqual(['C5:q D5:e E5:e F5:q r:q', 'G5:w']);
  });

  test('a note over the bar line becomes two tied ones', () => {
    const { sheet } = scoreFromMelody(heard([[72, 0, 3], [74, 3, 3], [72, 6, 2]]), { title: '' });
    expect(written(sheet)).toEqual(['C5:h. D5:q~', 'D5:h C5:h']);
    // … but not the last one, held a little too long.
    expect(written(scoreFromMelody(heard([[72, 0, 2], [74, 2, 2.5]]), { title: '' }).sheet)).toEqual(['C5:h D5:h']);
  });

  test('a tune that begins before the bar line gets a pickup bar, one that begins just after it a rest', () => {
    const upbeat = scoreFromMelody(heard([[67, 3, 1], [72, 4, 4]]), { title: '' }).sheet;
    expect(upbeat.pickup).toBe(1);
    expect(written(upbeat)).toEqual(['G4:q', 'C5:w']);
    const late = scoreFromMelody(heard([[67, 1, 3], [72, 4, 4]]), { title: '' }).sheet;
    expect(late.pickup).toBeUndefined();
    expect(written(late)).toEqual(['r:q G4:h.', 'C5:w']);
  });

  test('the user says how many beats come before the first bar line', () => {
    const tune = heard([[67, 0, 1], [72, 1, 4]], { beats: null, meter: null });
    expect(written(scoreFromMelody(tune, { title: '' }).sheet)).toEqual(['G4:q C5:h.~', 'C5:q r:h.']);
    const upbeat = scoreFromMelody(tune, { title: '', pickup: 1 }).sheet;
    expect(upbeat.pickup).toBe(1);
    expect(written(upbeat)).toEqual(['G4:q', 'C5:w']);
    const none = scoreFromMelody(heard([[67, 3, 1], [72, 4, 4]]), { title: '', pickup: 0 }).sheet;
    expect(none.pickup).toBeUndefined();
    expect(written(none)).toEqual(['G4:q C5:h.~', 'C5:q r:h.']);
  });

  test('an upbeat can be an eighth', () => {
    const tune = heard([[67, 0, 0.5], [72, 0.5, 1], [74, 1.5, 1], [76, 2.5, 2], [72, 4.5, 4]], { beats: null, meter: null });
    const { sheet } = scoreFromMelody(tune, { title: '', pickup: 0.5 });
    expect(written(sheet)).toEqual(['G4:e', 'C5:q D5:q E5:h', 'C5:w']);
  });

  test('a single sixteenth is written too: no note that was sung is lost', () => {
    const one = heard([[72, 0, 0.75], [74, 0.75, 0.25], [76, 1, 1], [77, 2, 2]]);
    expect(written(scoreFromMelody(one, { title: '' }).sheet)).toEqual(['C5:e. D5:s E5:q F5:h']);
    const first = heard([[72, 0, 0.24], [74, 0.24, 0.76], [76, 1, 1], [77, 2, 2]]);
    expect(written(scoreFromMelody(first, { title: '' }).sheet)).toEqual(['C5:s D5:e. E5:q F5:h']);
  });

  test('another count of the beats keeps the upbeat where it can', () => {
    expect(upbeatAt(1, 2, [4, 4])).toBe(2);
    expect(upbeatAt(1, 0.5, [4, 4])).toBe(0.5);
    expect(upbeatAt(0, 2, [4, 4])).toBe(0);
    expect(upbeatAt(3, 2, [4, 4])).toBeNull();
    expect(upbeatAt(0.5, 0.5, [4, 4])).toBeNull();
  });

  test('a bar of silence stays an empty bar', () => {
    expect(written(scoreFromMelody(heard([[72, 0, 4], [74, 8, 4]]), { title: '' }).sheet)).toEqual(['C5:w', '', 'D5:w']);
  });

  test('sixteenths are written when the tune has them, and a slide into a note is not one', () => {
    const quick = heard([[72, 0, 0.75], [74, 0.75, 0.25], [76, 1, 0.75], [77, 1.75, 0.25], [79, 2, 0.75], [77, 2.75, 0.25], [76, 3, 1]]);
    expect(written(scoreFromMelody(quick, { title: '' }).sheet)).toEqual(['C5:e. D5:s E5:e. F5:s G5:e. F5:s E5:q']);
    const slide = heard([[71, 0, 0.1], [72, 0.1, 1.9], [74, 2, 2]]);
    expect(written(scoreFromMelody(slide, { title: '' }).sheet)).toEqual(['C5:h D5:h']);
  });

  test('a low hum and a high whistle are written where a soprano sings', () => {
    const low = scoreFromMelody(heard([[48, 0, 2], [52, 2, 2]]), { title: '' });
    expect(written(low.sheet)).toEqual(['C5:h E5:h']);
    expect(low.octaves).toBe(2);
    const whistled = scoreFromMelody(heard([[96, 0, 2], [98, 2, 2]]), { title: '' });
    expect(written(whistled.sheet)).toEqual(['C5:h D5:h']);
    expect(whistled.octaves).toBe(-2);
  });

  test('the notes are spelled in the key, found or chosen', () => {
    const tune = heard([[74, 0, 1], [76, 1, 1], [78, 2, 1], [79, 3, 1], [81, 4, 1], [73, 5, 1], [74, 6, 2]]);
    expect(scoreFromMelody(tune, { title: '' }).sheet.keySignature).toBe(2);
    expect(scoreFromMelody(tune, { title: '' }).sheet.staves[0].measures[0].notes[2]).toMatchObject({ noteName: 'F', accidental: '' });
    const flat = scoreFromMelody(tune, { title: '', keySignature: 0 }).sheet;
    expect(flat.staves[0].measures[0].notes[2]).toMatchObject({ noteName: 'F', accidental: '#' });
  });

  test('another time, and twice or half as fast, count the same recording again', () => {
    const tune = heard([[72, 0, 1], [74, 1, 1], [76, 2, 1], [77, 3, 1], [79, 4, 2]]);
    const three = scoreFromMelody(tune, { title: '', timeSignature: [3, 4] });
    expect(three.sheet.timeSignature).toEqual([3, 4]);
    expect(barsAreFull(three.sheet)).toBe(true);
    const slow = scoreFromMelody(tune, { title: '', tempo: 60 });
    expect(slow.sheet.tempo).toBe(60);
    expect(written(slow.sheet)).toEqual(['C5:e D5:e E5:e F5:e G5:q r:q']);
  });

  test('a beat heard twice as fast as it was sung is counted once', () => {
    const quarters: Array<[number, number, number]> = [[72, 0, 2], [72, 2, 2], [74, 4, 2], [76, 6, 2], [76, 8, 3], [74, 11, 1], [72, 12, 4]];
    const fast = { tempo: 184, meter: null, beats: { beats: Array.from({ length: 40 }, (_, i) => (i * 60) / 184), downbeats: [0] } };
    const sung = (notes: typeof quarters) => heard([], { ...fast, notes: notes.map(([pitch, at, beats]) => ({ pitch, start: (at * 60) / 184, end: ((at + beats) * 60) / 184 })) });
    const { sheet } = scoreFromMelody(sung(quarters), { title: '' });
    expect(sheet.tempo).toBe(92);
    expect(written(sheet)).toEqual(['C5:q C5:q D5:q E5:q', 'E5:q. D5:e C5:h']);
    // A tune that is really that fast has notes shorter than its beat, or is a waltz.
    const quick = quarters.map(([pitch, at, beats]): [number, number, number] => [pitch, at / 4, beats / 4]);
    expect(scoreFromMelody(sung(quick), { title: '' }).sheet.tempo).toBe(184);
    expect(scoreFromMelody({ ...sung(quarters), meter: '3/4' }, { title: '' }).sheet.tempo).toBe(184);
  });

  test('without beats the tempo leads, from the first note on', () => {
    const { sheet } = scoreFromMelody(heard([[72, 3, 1], [74, 4, 1], [76, 5, 1], [77, 6, 1], [79, 7, 4]], { beats: null, meter: null }), { title: '' });
    expect(sheet.timeSignature).toEqual([4, 4]);
    expect(written(sheet)).toEqual(['C5:q D5:q E5:q F5:q', 'G5:w']);
  });

  test('whatever was sung, the score is a valid one with full bars and no note lost at the end', () => {
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let round = 0; round < 200; round++) {
      let at = random() * 5;
      const notes = Array.from({ length: 1 + Math.floor(random() * 30) }, (): [number, number, number] => {
        const beats = 0.1 + random() * 3;
        const note: [number, number, number] = [40 + Math.floor(random() * 60), at, beats];
        at += beats + (random() < 0.3 ? random() * 5 : 0);
        return note;
      });
      const bar = ([[4, 4], [3, 4], [2, 4]] as const)[round % 3];
      const { sheet } = scoreFromMelody(heard(notes, round % 2 ? { beats: null } : {}), { title: 'x', timeSignature: [...bar] });
      expect(barsAreFull(sheet)).toBe(true);
      expect(sheet.staves[0].measures.at(-1)!.notes.some(note => !note.isRest)).toBe(true);
      expect(normalizeSheet(sheet).staves[0].measures.map(measure => measure.notes.length)).toEqual(sheet.staves[0].measures.map(measure => measure.notes.length));
    }
  });
});

describe('findKey', () => {
  const key = (...pitches: number[]) => findKey(pitches.map(midi => ({ midi, beats: 1 })));
  test('a scale is its own key, major or minor', () => {
    expect(key(60, 62, 64, 65, 67, 69, 71, 72)).toBe(0);
    expect(key(65, 67, 69, 70, 72, 74, 76, 77)).toBe(-1);
    expect(key(69, 71, 72, 74, 76, 77, 80, 81)).toBe(0); // A minor with its raised seventh
    expect(key(64, 66, 67, 69, 71, 72, 74, 76)).toBe(1); // E minor
  });
  test('five notes fit several keys: the one the tune comes to rest in is taken', () => {
    expect(key(67, 69, 71, 74, 76, 74, 71, 67)).toBe(1); // G A B D E, ending on G
    expect(key(72, 69, 67, 64, 62, 60)).toBe(0);
    expect(key(74, 72, 69, 67, 65, 62)).toBe(-1); // D minor
  });

  for (const [name, code] of Object.entries(SONGS)) {
    test(`${name}: the soprano alone says the key the song is printed in, wherever it is sung`, () => {
      const sheet = decodeSheet(code)!;
      const tune = sheet.staves[0].measures.flatMap(measure => measure.notes)
        .filter(note => !note.isRest && !note.chord && note.voice !== 2)
        .map(note => ({ midi: noteToMidiInKey(note.noteName, note.accidental, note.octave, sheet.keySignature), beats: noteDurationBeats(note) }));
      for (let up = 0; up < 12; up++) {
        const found = findKey(tune.map(note => ({ ...note, midi: note.midi + up })));
        expect((((found - sheet.keySignature - up * 7) % 12) + 12) % 12).toBe(0);
      }
    });
  }
});
