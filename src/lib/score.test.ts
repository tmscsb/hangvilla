import { describe, expect, test } from 'bun:test';
import { choirOnTwoStaves } from './editor';
import { importScore } from './interchange';
import type { Sheet } from './music';
import { clampKey, clampTempo, cleanName, normalizeSheet, TEMPO_MAX } from './score';
import { pageTextToSheet, parsePageText } from './score-text';
import { decodeSheet, encodeSheet } from './sheet-url';
import { loadWorkspace, saveWorkspace, type WorkspaceStorage } from './workspace-storage';

/** A score that uses every field: pickup, shared lyrics, verses, ties, accidentals, two voices, a staff name. */
function fullScore(): Sheet {
  const parsed = parsePageText([
    'title: Every field', 'key: -1', 'time: 3/4', 'pickup: 1',
    '',
    'system 1',
    'S: C5:q | D5:q~ D5:e E5:e F#5:q | G5:e A5:e Bb5:e C6:h.',
    'A: A4:q | Bn4:h A4:q | G4:h F4:q',
    'T: F4:q | F4:h F4:q | E4:h C4:q',
    'B: F3:q | Bb2:h D3:q | C3:h F3:q',
    'lyrics S: Glo- ri- _ a in ex- cel- sis De-',
    'lyrics S 2: Ho- san- _ na in the high- est, A-',
    'lyrics A: Glo- ri- a in ex- cel-',
    'lyrics T: Glo- ri- a in ex- cel-',
    'lyrics B: Glo- ri- a in ex- cel-',
  ].join('\n'));
  if (!parsed.ok) throw new Error(parsed.error);
  const sheet = choirOnTwoStaves(pageTextToSheet(parsed.page))!;
  return { ...sheet, tempo: 84, sharedLyrics: 'between-and-below', staves: [{ ...sheet.staves[0], name: 'Women' }, sheet.staves[1]] };
}

/** What a score says, without the ids every copy gets anew. */
function content(sheet: Sheet): unknown {
  return JSON.parse(JSON.stringify({ ...sheet, id: undefined }, (key, value) => (key === 'id' ? undefined : value)));
}

function memoryStorage(): WorkspaceStorage {
  const values = new Map<string, string>();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); } };
}

describe('the Score module', () => {
  const codecs: Array<[string, (sheet: Sheet) => Sheet]> = [
    ['saved JSON', sheet => normalizeSheet(JSON.parse(JSON.stringify(sheet)))],
    ['workspace (autosave)', sheet => {
      const storage = memoryStorage();
      saveWorkspace([sheet], sheet.id, storage);
      return loadWorkspace(storage).sheets[0];
    }],
    ['share link', sheet => decodeSheet(encodeSheet(sheet))!],
    ['file import (JSON)', sheet => {
      const result = importScore(JSON.stringify(sheet));
      if (!result.ok) throw new Error(result.error);
      return result.sheet;
    }],
  ];

  test('the fixture really has every field', () => {
    const sheet = fullScore();
    expect(sheet.pickup).toBe(1);
    expect(sheet.sharedLyrics).toBe('between-and-below');
    const notes = sheet.staves.flatMap(staff => staff.measures.flatMap(measure => measure.notes));
    expect(notes.some(note => note.tie)).toBe(true);
    expect(notes.some(note => note.verses?.length)).toBe(true);
    expect(notes.some(note => note.voice === 2)).toBe(true);
    expect(notes.some(note => note.accidental)).toBe(true);
  });

  for (const [name, roundTrip] of codecs) {
    test(`${name} keeps every field`, () => {
      const sheet = fullScore();
      expect(content(roundTrip(sheet))).toEqual(content(sheet));
    });
  }

  test('limits', () => {
    expect(clampTempo(1000)).toBe(TEMPO_MAX);
    expect(clampTempo(84.9)).toBe(84);
    expect(clampKey(-9)).toBe(-7);
    expect(cleanName('  Soprano 1  ')).toBe('Soprano 1');
    expect(normalizeSheet({ tempo: 5, keySignature: 12 }).tempo).toBe(20);
  });
});
