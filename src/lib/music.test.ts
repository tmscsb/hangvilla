import { describe, expect, test } from 'bun:test';
import type { Measure, Note } from './music';
import { measureUsedBeatsForVoice, reflowMeasuresForTimeSignature } from './music';

function note(id: string, duration: Note['duration'], voice?: 1 | 2, chord?: boolean): Note {
  return {
    id,
    noteName: 'C',
    accidental: '',
    octave: 4,
    duration,
    dotted: false,
    isRest: false,
    voice,
    chord,
  };
}

function measure(id: string, notes: Note[]): Measure {
  return { id, notes };
}

describe('time signature reflow', () => {
  test('repacks sequential notes when the measure capacity shrinks', () => {
    const result = reflowMeasuresForTimeSignature([
      measure('m1', [note('a', '4'), note('b', '4'), note('c', '4'), note('d', '4')]),
    ], [2, 4]);

    expect(result.map(item => item.notes.map(item => item.id))).toEqual([['a', 'b'], ['c', 'd']]);
  });

  test('combines notes into fewer measures when the measure capacity grows', () => {
    const result = reflowMeasuresForTimeSignature([
      measure('m1', [note('a', '4'), note('b', '4')]),
      measure('m2', [note('c', '4'), note('d', '4')]),
    ], [4, 4]);

    expect(result).toHaveLength(1);
    expect(result[0].notes.map(item => item.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  test('reflows voices independently and preserves chords', () => {
    const result = reflowMeasuresForTimeSignature([
      measure('m1', [
        note('v1a', '4'),
        note('v2a', '2', 2),
        note('v1chord', '4', undefined, true),
        note('v1b', '4'),
        note('v1c', '4'),
        note('v2b', '2', 2),
      ]),
    ], [2, 4]);

    expect(result).toHaveLength(2);
    expect(result[0].notes.map(item => item.id)).toEqual(['v1a', 'v1chord', 'v2a', 'v1b']);
    expect(result[0].notes.find(item => item.id === 'v1chord')?.chord).toBe(true);
    expect(result[1].notes.map(item => item.id)).toEqual(['v1c', 'v2b']);
    expect(result.every(item => measureUsedBeatsForVoice(item.notes, 1) <= 2)).toBe(true);
    expect(result.every(item => measureUsedBeatsForVoice(item.notes, 2) <= 2)).toBe(true);
  });
});
