/**
 * Harmonising habits, counted in 211 of J. S. Bach's four-part chorale settings (public domain;
 * files of the music21 corpus). Only counts are kept here, no music. Numbers are costs: 0 is
 * the most usual, and every unit about 2.7 times rarer (minus the natural logarithm of how often).
 */
import type { HarmonyMode } from './harmonize';

export interface Habits {
  /** Under a melody note (semitones above the tonic): the chords, each with its inversion (0 root position). */
  under: Record<number, Record<string, number>>;
  /** After a chord: the chords that follow it. */
  next: Record<string, Record<string, number>>;
  /** How rare each note (semitones above the tonic) is in lines in this mode, and as a line's last note. */
  note: number[];
  end: number[];
}

export const HABITS: Record<HarmonyMode, Habits> = {
  major: {
    under: {
      0: { I0: 0, vi0: 0.8, I1: 0.9, IV0: 2.1, IV1: 3, I642: 3.3, ii0: 3.5, vi1: 3.7, vi2: 3.9, ii1: 4, 'V7/IV0': 5, 'V7/IV3': 5 },
      1: { 'V/ii0': 0 },
      2: { V0: 0, ii1: 0.2, V1: 1.2, ii0: 1.5, V70: 2.4, 'V/V1': 2.5, V73: 2.5, 'V/V0': 2.6, vii1: 3.1, ii3: 3.1, ii2: 3.6, V71: 4.4, vii2: 4.4, V2: 5, vii0: 5 },
      4: { I0: 0, vi0: 1.4, I1: 1.7, I642: 2.6, 'V/vi1': 2.6, 'V/ii0': 2.6, iii1: 3.3, 'V/ii1': 3.5, 'V/vi0': 3.6, vi1: 3.7, iii0: 4.1, 'V7/IV3': 4.2, 'V7/IV0': 4.7, iii2: 5, vi2: 5 },
      5: { IV1: 0, ii0: 0, IV0: 0.9, V71: 1.1, V70: 1.6, ii1: 1.9, vii1: 2.3, ii3: 2.4, ii2: 2.7, vii0: 3, IV2: 3.9, V72: 4.2 },
      7: { I0: 0, V1: 0.2, I1: 0.2, V0: 0.7, iii0: 0.9, V71: 1.9, V73: 2.1, iii1: 2.6, 'V7/IV0': 3.7, 'V7/IV1': 3.7, V70: 4, I642: 4.2, 'V7/IV3': 4.2, V72: 4.6 },
      8: { 'V/vi0': 0 },
      9: { IV0: 0, ii0: 1, 'V/ii0': 1.7, vi0: 1.7, vi1: 2.2, 'V/V0': 2.3, 'V/ii1': 2.3, IV1: 2.4, ii1: 2.4, 'V/V1': 2.6, IV2: 3.6, vi2: 3.9, ii3: 4.4, ii2: 4.8 },
      11: { V0: 0, vii1: 0.8, 'V/vi0': 1.4, iii0: 1.5, V70: 2.1, iii1: 2.2, V73: 2.2, 'V/vi1': 3.1, V1: 3.3, vii2: 3.3, V72: 3.4, V2: 4 },
    },
    next: {
      vi: { ii: 0, V: 0.4, IV: 0.6, I: 1.3, iii: 1.6, 'V/vi': 1.7, vi: 1.7, V7: 1.7, vii: 2, 'V7/IV': 3.5, 'V/V': 3.9 },
      V: { I: 0, V7: 1.6, V: 2.1, vi: 2.3, iii: 2.4, IV: 2.7, ii: 2.9, 'V/V': 3.2, vii: 3.6, 'V/vi': 4.2, 'V7/IV': 4.4, 'V/ii': 4.4 },
      'V/vi': { vi: 0, 'V/ii': 0.9, IV: 1.3, 'V/vi': 3.1 },
      ii: { I: 0, V: 0.6, V7: 1.3, vi: 1.7, ii: 2, 'V/ii': 2.4, iii: 2.5, vii: 2.6, 'V/vi': 2.8, I64: 3, IV: 3.4, 'V7/IV': 3.7, 'V/V': 4 },
      I: { IV: 0, ii: 0.1, V: 0.3, I: 1, vi: 1.3, vii: 2.3, V7: 2.5, I64: 2.8, 'V/V': 3.3, iii: 3.4, 'V7/IV': 3.6, 'V/ii': 4, 'V/vi': 4.3 },
      'V/V': { V: 0, V7: 2.8, 'V/V': 3.2, iii: 3.2, vi: 3.2 },
      IV: { I: 0, V: 0.6, ii: 0.9, vii: 1.2, V7: 1.5, I64: 1.7, IV: 1.8, iii: 2.2, vi: 2.4, 'V7/IV': 3.3, 'V/V': 3.6, 'V/vi': 4.2, 'V/ii': 4.2 },
      I64: { V: 0, ii: 0.5, V7: 1.1, IV: 2.1 },
      iii: { IV: 0, I: 0.2, vi: 0.5, ii: 1.1, V7: 1.8, iii: 1.9, vii: 1.9, 'V/V': 1.9, V: 2.5, 'V/ii': 2.5 },
      V7: { I: 0, vi: 2.3, iii: 3.2, IV: 3.2, ii: 3.2, V: 3.4, 'V/ii': 3.6, vii: 4.3, V7: 4.3, I64: 4.3 },
      vii: { I: 0, ii: 2.5, vi: 2.8, 'V/ii': 2.8, iii: 3.1, IV: 3.1, 'V/vi': 3.7 },
      'V/ii': { ii: 0, 'V/V': 1.6, 'V/ii': 2.5, iii: 2.9, V: 2.9 },
      'V7/IV': { IV: 0, ii: 2 },
    },
    note: [1.72, 5.61, 1.74, 6.79, 1.71, 2.1, 5.47, 1.94, 5.65, 2.27, 4.94, 2.6],
    end: [0.77, 6.09, 2.1, 6.79, 1.58, 5.18, 6.79, 2.24, 5.69, 2.74, 6.79, 3.7],
  },
  minor: {
    under: {
      0: { I0: 0, I1: 0.9, vi0: 1.1, IV0: 2.3, IV1: 2.5, I642: 3.1, vi1: 3.2, 'V7/iv3': 3.9, 'V7/iv1': 3.9, IV2: 4.8 },
      2: { V0: 0, VII0: 1, ii1: 1.4, V1: 1.7, vii1: 1.7, v0: 1.9, 'V/V1': 2.1, v1: 2.2, V70: 2.8, V71: 3.3, vii0: 3.5, VII1: 3.5, V73: 3.5, vii2: 4, 'V/V0': 4, v2: 4.4, ii2: 4.4 },
      3: { I0: 0, I1: 2, iii1: 2.2, vi0: 2.3, I642: 2.9, iii0: 2.9, vi1: 4.2 },
      5: { VII0: 0, IV1: 0.1, IV0: 0.4, V71: 0.8, VII1: 0.8, vii1: 1.2, ii1: 1.3, V70: 1.9, vii0: 2.1, ii2: 2.6, V72: 3.1 },
      7: { iii0: 0, V0: 0.1, I0: 0.4, V1: 0.7, I1: 1.1, v1: 1.7, iii1: 2.2, v0: 2.4, V71: 2.9, V73: 3.2, v2: 3.4, V70: 3.4, 'V7/iv3': 3.7, I642: 3.7, 'V7/iv1': 4.1, iii2: 4.1 },
      8: { IV0: 0, vi1: 0.3, ii1: 2.1, IV2: 2.1, ii0: 2.1, IV1: 2.5 },
      9: { 'V/V0': 0, 'V/V1': 1.6 },
      10: { v0: 0, iii0: 0.5, VII1: 0.8, iii1: 1.6, VII0: 2.2, v1: 2.5, v2: 2.5, 'V7/iv1': 3.1, 'V7/iv0': 3.4 },
      11: { V0: 0, vii1: 2.1, V73: 2.3, V70: 2.3 },
    },
    next: {
      iii: { vi: 0, VII: 0.2, I: 0.5, iii: 0.8, vii: 1.4, IV: 1.7, v: 1.9, ii: 2.1, V7: 2.1, V: 2.6, 'V/V': 3 },
      VII: { iii: 0, VII: 1.1, I: 1.2, V: 1.3, IV: 1.4, v: 1.5, 'V7/iv': 2.5, V7: 2.5, vi: 2.5 },
      IV: { V: 0, I: 0.2, I64: 0.7, IV: 0.8, iii: 0.8, vi: 1.2, ii: 1.5, VII: 1.6, V7: 1.6, v: 1.6, 'V7/iv': 2.6 },
      I64: { V: 0, ii: 0.9, V7: 1.2, IV: 1.6 },
      V: { I: 0, V7: 2, vi: 2.3, vii: 3.5 },
      vii: { I: 0, V: 2.8, V7: 3.1 },
      I: { V: 0, I: 0.6, IV: 1.1, vii: 1.3, vi: 1.5, ii: 1.5, v: 1.5, VII: 1.8, iii: 3, I64: 3, V7: 3.2, 'V/V': 3.5 },
      v: { I: 0, 'V/V': 0.7, IV: 1, iii: 1.3, VII: 1.6, 'V7/iv': 1.7, v: 2.4, vi: 2.4, V: 2.8 },
      vi: { iii: 0, ii: 0, IV: 0.1, VII: 0.2, V: 0.6, vi: 1.2, v: 1.2, I: 1.2, V7: 2.1 },
      ii: { V: 0, iii: 0.1, V7: 1.5, vi: 1.8, I: 2.2 },
      V7: { I: 0, V: 2.7, vi: 2.7 },
      'V/V': { V: 0, v: 0.2 },
      'V7/iv': { IV: 0, 'V/V': 1.5 },
    },
    note: [1.69, 7.14, 1.71, 1.77, 6.04, 2.05, 5.34, 1.82, 3.58, 3.48, 2.57, 3.47],
    end: [0.97, 6.15, 1.71, 1.96, 5.46, 4.2, 6.15, 1.48, 6.15, 6.15, 5.46, 3.21],
  },
};
