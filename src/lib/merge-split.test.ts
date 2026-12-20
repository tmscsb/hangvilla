import { describe, expect, test } from 'bun:test';
import { choirOnTwoStaves, mergeStavesAsVoices, splitStaffVoices } from './editor';
import { SONGS } from './fixtures/songs';
import type { Sheet } from './music';
import { homeClef, scoreParts } from './parts';
import { normalizeSheet } from './score';
import { decodeSheet, encodeSheet } from './sheet-url';

/** What a score says, without the ids each copy gets anew. */
function content(sheet: Sheet): unknown {
  return JSON.parse(JSON.stringify(sheet, (key, value) => (key === 'id' ? undefined : value)));
}

function splitAll(sheet: Sheet): Sheet {
  let current = sheet;
  for (let index = current.staves.length - 1; index >= 0; index--) {
    current = splitStaffVoices(current, current.staves[index].id)?.sheet ?? current;
  }
  return current;
}

/** Through the share link and a saved file, as happens between visits. */
function reopen(sheet: Sheet): Sheet {
  return normalizeSheet(JSON.parse(JSON.stringify(decodeSheet(encodeSheet(sheet))!)));
}

const songs = Object.entries(SONGS).map(([name, code]) => [name, decodeSheet(code)!] as [string, Sheet]);

/** A choir with its own clefs and names, the case the two-staff layout must not lose. */
function namedChoir(sheet: Sheet): Sheet {
  const names = ['Sopranos', 'Altos', 'Tenors', 'Basses'];
  return { ...sheet, staves: sheet.staves.map((staff, index) => ({ ...staff, name: names[index], ...(index === 2 ? { clef: 'treble8' as const } : {}) })) };
}

describe('merging and splitting, again and again', () => {
  for (const [name, song] of songs) {
    for (const [label, start] of [['as written', song], ['named, tenor in treble 8vb', namedChoir(song)]] as const) {
      test(`${name} (${label}): choir on two staves and back, five times`, () => {
        expect(song.staves.map(staff => staff.choirVoice)).toEqual(['soprano', 'alto', 'tenor', 'bass']);
        let current = start;
        let firstMerge: unknown;
        for (let round = 0; round < 5; round++) {
          const merged = reopen(choirOnTwoStaves(current)!);
          expect(merged.staves).toHaveLength(2);
          firstMerge ??= content(merged);
          expect(content(merged)).toEqual(firstMerge);
          // Every part keeps its own clef and name while merged.
          expect(scoreParts(merged).map(part => [part.role, homeClef(merged.staves[part.staffIndex], part.voice), part.label]))
            .toEqual(scoreParts(start).map(part => [part.role, homeClef(start.staves[part.staffIndex], part.voice), part.label]));
          current = reopen(splitAll(merged));
          expect(content(current)).toEqual(content(start));
        }
      });
    }

    test(`${name}: each pair of neighbouring staves merged and split, five times`, () => {
      for (let index = 0; index + 1 < song.staves.length; index++) {
        let current = namedChoir(song);
        for (let round = 0; round < 5; round++) {
          const merged = reopen(mergeStavesAsVoices(current, current.staves[index].id, current.staves[index + 1].id));
          expect(merged.staves).toHaveLength(song.staves.length - 1);
          current = reopen(splitStaffVoices(merged, merged.staves[index].id)!.sheet);
          expect(content(current)).toEqual(content(namedChoir(song)));
        }
      }
    });
  }

  test('splitting prints the words under every staff again', () => {
    const merged = choirOnTwoStaves(songs[0][1])!;
    expect(merged.sharedLyrics).toBe('between');
    expect(splitStaffVoices(merged, merged.staves[1].id)!.sheet.sharedLyrics).toBeUndefined();
  });
});
