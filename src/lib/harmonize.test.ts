import { describe, expect, test } from 'bun:test';
import { SONGS } from './fixtures/songs';
import { choirOnTwoStaves, chordGroups, voiceNotes } from './editor';
import { harmonize, guessMode } from './harmonize';
import { keyAt, noteDurationBeats, noteToMidiInKey, type Measure, type Note, type Sheet } from './music';
import { partForRole } from './parts';
import { decodeSheet } from './sheet-url';
import { pageTextToSheet, parsePageText } from './score-text';

const songs = Object.entries(SONGS).map(([name, code]) => [name, decodeSheet(code)!] as [string, Sheet]);

function fromText(text: string): Sheet {
  const read = parsePageText(text);
  if (!read.ok) throw new Error(read.error);
  return pageTextToSheet(read.page);
}

/** The soprano part of a score, alone, as a one-staff score. */
function sopranoOnly(sheet: Sheet): Sheet {
  const part = partForRole(sheet, 'soprano')!;
  const staff = sheet.staves[part.staffIndex];
  return {
    ...sheet,
    staves: [{ id: staff.id, clef: 'treble', choirVoice: 'soprano', measures: staff.measures.map(measure => ({ ...measure, notes: voiceNotes(measure, part.voice).map(note => ({ ...note, voice: undefined })) })) }],
  };
}

const lengthOf = (note: Note) => `${note.duration}${note.dotted ? '.' : ''}`;
const beats = (measure: Measure) => chordGroups(measure.notes).reduce((sum, group) => sum + noteDurationBeats(group[0]), 0);
const pitches = (sheet: Sheet, bars: Measure[]) => bars.flatMap((measure, index) => measure.notes.map(note => (note.isRest ? null : noteToMidiInKey(note.noteName, note.accidental, note.octave, keyAt(sheet, index)))));

/** Sounding pitches of S, A, T, B at every moment a voice starts a note. */
function verticals(sheet: Sheet, voices: Measure[][]): number[][] {
  const out: number[][] = [];
  voices[0].forEach((_, bar) => {
    const starts = new Set<number>();
    const timelines = voices.map(measures => {
      let at = 0;
      return chordGroups(measures[bar].notes).map(group => {
        const note: Note = group[0];
        const start = at;
        at += noteDurationBeats(note);
        starts.add(start);
        return { start, end: at, midi: note.isRest ? null : Math.max(...group.map(member => noteToMidiInKey(member.noteName, member.accidental, member.octave, keyAt(sheet, bar)))) };
      });
    });
    for (const start of [...starts].sort((a, b) => a - b)) {
      const chord = timelines.map(line => line.find(entry => entry.start <= start + 1e-6 && entry.end > start + 1e-6)?.midi ?? null);
      if (chord.every(midi => midi !== null)) out.push(chord as number[]);
    }
  });
  return out;
}

describe('harmonise', () => {
  test('a simple tune in C ends on a C major chord, tonic in the bass, and every bar adds up', () => {
    const sheet = fromText('key: 0\ntime: 4/4\nS: E4:q D4:q C4:q D4:q | E4:q E4:q E4:h | D4:q D4:q E4:q D4:q | C4:w\n');
    const result = harmonize(sheet);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { alto, tenor, bass, chords, mode } = result.harmony;
    expect(mode).toBe('major');
    expect(chords[0]).toBe('I');
    expect(chords.at(-1)).toBe('I');
    expect(['V', 'V7', 'vii°6', 'V65']).toContain(chords.at(-2)!);
    for (const voice of [alto, tenor, bass]) expect(voice.map(beats)).toEqual(sheet.staves[0].measures.map(beats));
    const last = pitches(sheet, bass).at(-1)!;
    expect(last % 12).toBe(0);
  });

  test('voices stay in range and in order, with no parallel fifths or octaves', () => {
    const sheet = fromText('key: 1\ntime: 3/4\nS: G4:q A4:q B4:q | C5:h B4:q | A4:q G4:q F#4:q | G4:h.\n');
    const result = harmonize(sheet);
    if (!result.ok) throw new Error(result.error);
    const chords = verticals(sheet, [sheet.staves[0].measures, result.harmony.alto, result.harmony.tenor, result.harmony.bass]);
    for (const [s, a, t, b] of chords) {
      expect(s > a && a >= t && t > b).toBe(true);
      expect(a >= 55 && a <= 74 && t >= 48 && t <= 67 && b >= 40 && b <= 62).toBe(true);
    }
    for (let index = 1; index < chords.length; index++) {
      for (let upper = 0; upper < 4; upper++) {
        for (let lower = upper + 1; lower < 4; lower++) {
          const before = (chords[index - 1][upper] - chords[index - 1][lower]) % 12;
          const after = (chords[index][upper] - chords[index][lower]) % 12;
          const moved = chords[index][upper] !== chords[index - 1][upper] && chords[index][lower] !== chords[index - 1][lower];
          if (moved && (before === 0 || before === 7)) expect(after === before && Math.sign(chords[index][upper] - chords[index - 1][upper]) === Math.sign(chords[index][lower] - chords[index - 1][lower])).toBe(false);
        }
      }
    }
  });

  test('without words, every voice sings every note of the melody, in its rhythm', () => {
    const sheet = fromText('key: 0\ntime: 4/4\nS: C5:q B4:e A4:e G4:h | C5:w\n');
    const result = harmonize(sheet);
    if (!result.ok) throw new Error(result.error);
    for (const voice of [result.harmony.alto, result.harmony.tenor, result.harmony.bass]) {
      expect(voice[0].notes.map(lengthOf)).toEqual(['4', '8', '8', '2']);
    }
  });

  test('Csendes éj: all four voices sing every syllable; under the "Csen" melisma the tenor and bass hold', () => {
    const melody = sopranoOnly(songs.find(([name]) => name === 'csendes')![1]);
    const result = harmonize(melody);
    if (!result.ok) throw new Error(result.error);
    const { alto, tenor, bass } = result.harmony;
    // Soprano: "Csen-" F.(8.) G(16), "des" F(8), "éj" D(4.). The bass sings three syllables: 4 8 4.
    expect(bass[0].notes.map(lengthOf)).toEqual(['4', '8', '4.']);
    expect(tenor[0].notes.map(lengthOf)).toEqual(['4', '8', '4.']);
    // "szent-sé-ges éj": four syllables, four notes in every voice.
    for (const voice of [alto, tenor, bass]) expect(voice[1].notes.map(lengthOf)).toEqual(['8.', '16', '8', '4.']);
    // The alto goes along with the soprano's neighbour note, a third under it (as the hymn book has it).
    expect(alto[1].notes.map(note => `${note.noteName}${note.octave}`)).toEqual(['D4', 'E4', 'D4', 'B3']);
  });

  test('the real songs harmonised from the soprano have no parallel fifths or octaves and no crossed voices', () => {
    for (const [name, sheet] of songs) {
      const melody = sopranoOnly(sheet);
      const result = harmonize(melody);
      if (!result.ok) throw new Error(result.error);
      const chords = verticals(melody, [melody.staves[0].measures, result.harmony.alto, result.harmony.tenor, result.harmony.bass]);
      for (const [s, a, t, b] of chords) expect({ name, ordered: s >= a && a >= t && t > b }).toEqual({ name, ordered: true });
      for (let index = 1; index < chords.length; index++) {
        for (let upper = 0; upper < 4; upper++) {
          for (let lower = upper + 1; lower < 4; lower++) {
            const before = (chords[index - 1][upper] - chords[index - 1][lower]) % 12;
            const after = (chords[index][upper] - chords[index][lower]) % 12;
            const upperMove = chords[index][upper] - chords[index - 1][upper];
            const lowerMove = chords[index][lower] - chords[index - 1][lower];
            const parallel = upperMove !== 0 && lowerMove !== 0 && (before === 0 || before === 7) && after === before;
            expect({ name, index, upper, lower, parallel }).toEqual({ name, index, upper, lower, parallel: false });
          }
        }
      }
    }
  });

  test('a cadential six-four only comes just before a phrase ends', () => {
    const sheet = fromText('key: 1\ntime: 4/4\nS: G4:h G4:q F#4:q | E4:q D4:q G4:q A4:q | B4:h B4:q B4:q | B4:q A4:q G4:q C5:q | B4:h A4:h | G4:w\n');
    const result = harmonize(sheet);
    if (!result.ok) throw new Error(result.error);
    const chords = result.harmony.chords;
    chords.forEach((chord, index) => {
      if (chord === 'I64') expect(chords[index + 1]).toMatch(/^V/);
    });
    expect(chords.slice(0, -3)).not.toContain('I64');
  });

  test('rests in the melody are rests in every voice', () => {
    const sheet = fromText('key: 0\ntime: 4/4\nS: E4:h r:h | G4:h C5:h\n');
    const result = harmonize(sheet);
    if (!result.ok) throw new Error(result.error);
    for (const voice of [result.harmony.alto, result.harmony.tenor, result.harmony.bass]) expect(voice[0].notes[1].isRest).toBe(true);
  });

  test('a tune ending on the tonic of the relative minor is harmonised in minor, with a raised leading tone', () => {
    const sheet = fromText('key: 0\ntime: 4/4\nS: A4:q C5:q B4:q A4:q | E5:h D5:q C5:q | B4:h. B4:q | A4:w\n');
    expect(guessMode(sheet)).toBe('minor');
    const result = harmonize(sheet);
    if (!result.ok) throw new Error(result.error);
    expect(result.harmony.chords.at(-1)).toBe('i');
    const sung = [result.harmony.alto, result.harmony.tenor, result.harmony.bass].flatMap(voice => voice.flatMap(measure => measure.notes));
    expect(sung.some(note => note.noteName === 'G' && note.accidental === '#')).toBe(true);
  });

  test('another variation gives another harmony, the same one each time', () => {
    const sheet = fromText('key: 0\ntime: 4/4\nS: E4:q D4:q C4:q D4:q | E4:q E4:q E4:h | D4:q D4:q E4:q D4:q | C4:w\n');
    const chords = (variation: number) => {
      const result = harmonize(sheet, { variation });
      return result.ok ? result.harmony.chords.join(' ') : '';
    };
    expect(chords(3)).toBe(chords(3));
    expect(new Set([chords(0), chords(1), chords(2), chords(3), chords(4)]).size).toBeGreaterThan(1);
  });

  test('a score with nothing to harmonise says so', () => {
    const sheet = fromText('key: 0\ntime: 4/4\nS: r:w\n');
    expect(harmonize(sheet).ok).toBe(false);
  });

  for (const [name, sheet] of songs) {
    test(`${name}: from the soprano alone, every new part fills the bars the soprano fills`, () => {
      const melody = sopranoOnly(sheet);
      const result = harmonize(melody);
      if (!result.ok) throw new Error(result.error);
      for (const voice of [result.harmony.alto, result.harmony.tenor, result.harmony.bass]) {
        expect(voice.map(beats)).toEqual(melody.staves[0].measures.map(beats));
      }
    });
  }
});

describe('richer harmony', () => {
  const old100 = 'key: 1\ntime: 4/4\nS: G4:h G4:q F#4:q | E4:q D4:q G4:q A4:q | B4:h B4:q B4:q | B4:q A4:q G4:q C5:q | B4:h A4:h | G4:w\n';

  test('a sharpened fifth in the melody is harmonised by the dominant of vi, its G# written out', () => {
    const sheet = fromText('key: 0\ntime: 4/4\nS: C5:q B4:q A4:q G#4:q | A4:h E4:h | F4:q D4:q B3:q D4:q | C4:w\n');
    const result = harmonize(sheet);
    if (!result.ok) throw new Error(result.error);
    // Either borrowed (V/vi) or a short move to A minor ("a: …").
    expect(result.harmony.chords.some(chord => /^V.*\/vi$/.test(chord) || chord.startsWith('a: '))).toBe(true);
    expect(result.harmony.chords[0]).toBe('I');
    expect(result.harmony.chords.at(-1)).toBe('I');
  });

  test('a minor tune may end on the major tonic (a Tierce de Picardy), its third raised', () => {
    const sheet = fromText('key: -1\ntime: 3/4\nS: D4:q F4:q A4:q | G4:q F4:e E4:e D4:q | C#4:q E4:q A4:q | A4:h. | Bb4:q A4:q G4:q | F4:q E4:q D4:q | E4:q C#4:q E4:q | D4:h.\n');
    const result = harmonize(sheet, { mode: 'minor' });
    if (!result.ok) throw new Error(result.error);
    const finals = [result.harmony.alto, result.harmony.tenor, result.harmony.bass].map(voice => voice.at(-1)!.notes.at(-1)!);
    if (result.harmony.chords.at(-1) === 'I') expect(finals.some(note => note.noteName === 'F' && note.accidental === '#')).toBe(true);
    else expect(result.harmony.chords.at(-1)).toBe('i');
  });

  test('ornamented: passing notes and a 4–3 suspension at the cadence, slurred, every bar adding up', () => {
    const sheet = fromText(old100);
    const result = harmonize(sheet, { ornamented: true });
    if (!result.ok) throw new Error(result.error);
    const { alto, tenor, bass } = result.harmony;
    for (const voice of [alto, tenor, bass]) {
      expect(voice.map(beats)).toEqual(sheet.staves[0].measures.map(beats));
      const sung = voice.flatMap(measure => measure.notes);
      expect(sung.filter(note => note.slurStart).length).toBe(sung.filter(note => note.slurStop).length);
    }
    const all = [alto, tenor, bass].flatMap(voice => voice.flatMap(measure => measure.notes));
    expect(all.filter(note => note.slurStop).length).toBeGreaterThanOrEqual(3);
    // The cadence (bar 5, B4 then A4 over the dominant): an inner voice holds G over the bar's middle and falls to F#.
    const cadence = [alto, tenor].map(voice => voice[4].notes.map(note => `${note.noteName}${note.accidental}:${lengthOf(note)}`).join(' '));
    expect(cadence).toContain('G:2. F:4');
  });

  test('ornamented, the real songs still have no parallel fifths or octaves and no crossed voices', () => {
    for (const [name, sheet] of songs) {
      const melody = sopranoOnly(sheet);
      const result = harmonize(melody, { ornamented: true });
      if (!result.ok) throw new Error(result.error);
      const parts = [melody.staves[0].measures, result.harmony.alto, result.harmony.tenor, result.harmony.bass];
      for (const voice of parts.slice(1)) expect(voice.map(beats)).toEqual(melody.staves[0].measures.map(beats));
      const chords = verticals(melody, parts);
      for (const [s, a, t, b] of chords) expect({ name, ordered: s >= a && a >= t && t > b }).toEqual({ name, ordered: true });
      for (let index = 1; index < chords.length; index++) {
        for (let upper = 0; upper < 4; upper++) {
          for (let lower = upper + 1; lower < 4; lower++) {
            const before = (chords[index - 1][upper] - chords[index - 1][lower]) % 12;
            const after = (chords[index][upper] - chords[index][lower]) % 12;
            const moved = chords[index][upper] !== chords[index - 1][upper] && chords[index][lower] !== chords[index - 1][lower];
            expect({ name, index, parallel: moved && (before === 0 || before === 7) && after === before }).toEqual({ name, index, parallel: false });
          }
        }
      }
    }
  });
});

describe('phrases from the words', () => {
  test('without fermatas or rests, a comma on a long note asks for a half close, a full stop for a full close', () => {
    const sheet = fromText([
      'key: 1',
      'time: 4/4',
      'S: B4:q B4:q C5:q D5:q | D5:q C5:q B4:q A4:q | G4:q G4:q A4:q B4:q | B4:q. A4:e A4:h | B4:q B4:q C5:q D5:q | D5:q C5:q B4:q A4:q | G4:q G4:q A4:q B4:q | A4:q. G4:e G4:h',
      'lyrics S: Freu- de, schö- ner Göt- ter- fun- ken, Toch- ter aus E- ly- si- um, wir be- tre- ten feu- er- trun- ken, Himm- li- sche, dein Hei- lig- tum!',
      '',
    ].join('\n'));
    const result = harmonize(sheet);
    if (!result.ok) throw new Error(result.error);
    const lastBass = (bar: number) => result.harmony.bass[bar].notes.at(-1)!.noteName;
    // Bar 4 ("Elysium,") on the dominant, D; bar 8 ("Heiligtum!") on the tonic, G.
    expect(lastBass(3)).toBe('D');
    expect(lastBass(7)).toBe('G');
  });
});

// God rest you merry, gentlemen, without words: lines end before an upbeat, some in the middle of a bar.
const CAROL = 'S: E4:q | E4:q B4:q B4:q A4:q | G4:q F#4:q E4:q D4:q | E4:q F#4:q G4:q A4:q | B4:h. E4:q | E4:q B4:q B4:q A4:q | G4:q F#4:q E4:q D4:q | E4:q F#4:q G4:q A4:q | B4:h r:q B4:q | C5:q A4:q B4:q C5:q | D5:q E5:q B4:q A4:q | G4:q E4:q F#4:q G4:q | A4:h G4:q A4:q | B4:h C5:q B4:q | B4:q A4:q G4:q F#4:q | E4:h G4:e F#4:e E4:q | A4:h G4:q A4:q | B4:q C5:q D5:q E5:q | B4:q A4:q G4:q F#4:q | E4:h.';

describe('a minor tune visits its relative major', () => {
  const sheet = fromText(['key: 1', 'time: 4/4', 'pickup: 1', CAROL, ''].join('\n'));
  const result = harmonize(sheet);
  if (!result.ok) throw new Error(result.error);
  const { alto, tenor, bass, chords } = result.harmony;
  const under = (bar: number, at: number) => [alto, tenor, bass].map(part => part[bar].notes[at]).map(note => `${note.noteName}${note.accidental}`);

  test('though its line sings no note strange to the home key', () => {
    expect(chords.some(chord => chord.startsWith('G:'))).toBe(true);
    expect(chords.at(-1)).toBe('i');
  });

  test('a line ending before the next upbeat rests on a plain chord, without a seventh', () => {
    expect(new Set(under(4, 0))).toEqual(new Set(['B', 'D#', 'F']));
  });

  test('rising to the cadence, the dominant is major', () => {
    expect(under(3, 1)).toContain('D#');
  });
});

describe('a modal tune', () => {
  test('where the tune comes down through the plain seventh, the lower voices sing no raised one near it', () => {
    // God rest you merry, gentlemen: E minor, the tune singing D natural.
    const sheet = fromText([
      'key: 1',
      'time: 4/4',
      'pickup: 1',
      CAROL,
      '',
    ].join('\n'));
    const result = harmonize(sheet);
    if (!result.ok) throw new Error(result.error);
    const { alto, tenor, bass } = result.harmony;
    // Bar 2, "G F# E D": no D sharp under it (B minor, not B major, under the F sharp).
    const sharps = [alto, tenor, bass].flatMap(part => part[2].notes).filter(note => note.noteName === 'D' && note.accidental === '#');
    expect(sharps).toEqual([]);
    // The half close at bar 4 is still on B major, with its D sharp.
    expect([alto, tenor, bass].flatMap(part => part[4].notes).some(note => note.noteName === 'D' && note.accidental === '#')).toBe(true);
  });
});

describe('into the score', () => {
  test('a soprano alone gets alto, tenor and bass staves under it, in order', async () => {
    const { withLowerParts } = await import('./harmonize');
    const sheet = fromText('key: 0\ntime: 4/4\nS: E4:q D4:q C4:h\n');
    const result = harmonize(sheet);
    if (!result.ok) throw new Error(result.error);
    const next = withLowerParts(sheet, result.harmony);
    expect(next.staves.map(staff => staff.choirVoice)).toEqual(['soprano', 'alto', 'tenor', 'bass']);
    expect(next.staves.map(staff => staff.clef)).toEqual(['treble', 'treble', 'bass', 'bass']);
    expect(next.staves[0]).toBe(sheet.staves[0]);
  });

  test('on a hymn-book score (S+A, T+B) the second voices are replaced and the soprano stays', async () => {
    const { withLowerParts } = await import('./harmonize');
    const sheet = choirOnTwoStaves(fromText('key: 0\ntime: 4/4\nS: E4:q D4:q C4:h\nA: C4:w\nT: G3:w\nB: C3:w\n'))!;
    const result = harmonize(sheet);
    if (!result.ok) throw new Error(result.error);
    const next = withLowerParts(sheet, result.harmony);
    expect(next.staves).toHaveLength(2);
    expect(voiceNotes(next.staves[0].measures[0], 1).map(note => note.noteName)).toEqual(['E', 'D', 'C']);
    expect(voiceNotes(next.staves[0].measures[0], 2)).toHaveLength(result.harmony.alto[0].notes.length);
  });
});

describe('with an assistant', () => {
  test('the request carries the soprano as page text, and the answer reads back', async () => {
    const { harmonyRequest, readHarmonyAnswer } = await import('./harmonize-ai');
    const sheet = fromText('key: -1\ntime: 3/4\nS: F4:q G4:q A4:q | B4:h.\n');
    const request = harmonyRequest(sheet)!;
    expect(request).toContain('S: F4:q G4:q A4:q | B4:h.');
    const answer = 'Here you go:\n```\nkey: -1\ntime: 3/4\nsystem 1\nS: F4:q G4:q A4:q | B4:h.\nA: C4:q E4:q F4:q | F4:h.\nT: A3:q C4:q C4:q | D4:h.\nB: F3:q C3:q F3:q | B2:h.\n```\nEnjoy!';
    const read = readHarmonyAnswer(sheet, answer);
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.parts.bass[1].notes[0].noteName).toBe('B');
  });

  test('an answer whose bars do not add up is refused, and says where', async () => {
    const { readHarmonyAnswer } = await import('./harmonize-ai');
    const sheet = fromText('key: 0\ntime: 4/4\nS: C5:w | C5:w\n');
    const read = readHarmonyAnswer(sheet, 'S: C5:w | C5:w\nA: E4:w | E4:h\nT: G3:w | G3:w\nB: C3:w | C3:w');
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.error).toContain('A in bar 2');
  });
});
