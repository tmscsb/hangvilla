import { describe, expect, test } from 'bun:test';
import { keyHint } from './key-hint';

describe('key hints', () => {
  test('middle C sits on one ledger below treble and above bass', () => {
    expect(keyHint(60, 'treble', 0)).toEqual({ step: -2, accidental: '', ledgers: [-2] });
    expect(keyHint(60, 'bass', 0)).toEqual({ step: 10, accidental: '', ledgers: [10] });
    // Treble 8vb: middle C is written an octave up, in the third space.
    expect(keyHint(60, 'treble8', 0)?.step).toBe(5);
  });

  test('black keys are spelled for the key signature', () => {
    expect(keyHint(70, 'treble', -1)).toMatchObject({ step: 4, accidental: '♭' }); // B♭4 in F major
    expect(keyHint(66, 'treble', 1)).toMatchObject({ step: 1, accidental: '♯' }); // F♯4 in G major
  });

  test('pitches far off the staff get no hint', () => {
    expect(keyHint(36, 'treble', 0)).toBeNull(); // C2
    expect(keyHint(96, 'bass', 0)).toBeNull(); // C7
    expect(keyHint(84, 'treble', 0)?.ledgers).toEqual([10, 12]); // C6: two ledgers above
  });
});
