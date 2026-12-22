import { describe, expect, test } from 'bun:test';
import { choirOnTwoStaves, locateNote, midiOf, respellPitch, semitonesBetweenKeys, keyAfterTransposing, toggleEnding, transposeSheetToKey, voiceNotes, type Pitch } from './editor';
import { applyEntry, DEFAULT_PALETTE, initialCursor, type EntryCommand, type EntryState } from './entry';
import { spansOf, tidyNotes } from './expression';
import { SONGS } from './fixtures/songs';
import { partNotes } from './lyrics';
import { expressionOf, type Sheet } from './music';
import { buildScoreMusicXml } from './musicxml';
import { buildPlaybackTimeline, measurePlayOrder, timelineSounds } from './playback-timeline';
import { normalizeSheet } from './score';
import { pageTextToSheet, parsePageText } from './score-text';
import { selectedBars, selectedParts, selectedRun } from './selection';
import { decodeSheet, encodeSheet } from './sheet-url';

const songs = Object.entries(SONGS).map(([name, code]) => [name, decodeSheet(code)!] as [string, Sheet]);

function sheetOf(lines: string[], key = 0): Sheet {
  const parsed = parsePageText(['title: T', 'time: 4/4', `key: ${key}`, '', 'system 1', ...lines].join('\n'));
  if (!parsed.ok) throw new Error(parsed.error);
  return pageTextToSheet(parsed.page);
}

function open(sheet: Sheet): EntryState {
  return { sheet, cursor: initialCursor(sheet), palette: { ...DEFAULT_PALETTE } };
}

function apply(state: EntryState, ...commands: EntryCommand[]): EntryState {
  return commands.reduce((current, command) => applyEntry(current, command).state, state);
}

const roots = (sheet: Sheet, staff = 0) => partNotes(sheet.staves[staff], 1);
const names = (sheet: Sheet, staff = 0) => sheet.staves[staff].measures.map(bar => bar.notes.map(note => note.isRest ? 'r' : `${note.noteName}${note.accidental}${note.octave}`).join(' ')).join(' | ');

const TWO_PARTS = ['S: C5:q D5:q E5:q F5:q | G5:h E5:h', 'A: E4:q F4:q G4:q A4:q | B4:h G4:h'];

describe('selecting several', () => {
  test('a run of notes in one part, in either direction, over a bar line', () => {
    const start = open(sheetOf(TWO_PARTS));
    const notes = roots(start.sheet);
    const run = (from: number, to: number) => selectedRun(apply(start, { kind: 'select', noteId: notes[from].id }, { kind: 'extendTo', noteId: notes[to].id }))?.groups.map(group => group[0].noteName).join('');
    expect(run(2, 4)).toBe('EFG');
    expect(run(4, 2)).toBe('EFG');
    expect(run(2, 2)).toBeUndefined();
  });

  test('a note of another part makes it a block of bars', () => {
    const start = open(sheetOf(TWO_PARTS));
    const state = apply(start, { kind: 'select', noteId: roots(start.sheet)[5].id }, { kind: 'extendTo', noteId: roots(start.sheet, 1)[0].id });
    expect(selectedBars(state)).toEqual({ from: 0, to: 1, topStaff: 0, bottomStaff: 1 });
    expect(selectedParts(state).map(part => part.groups.length)).toEqual([6, 6]);
  });

  test('keys stretch and shrink it; a plain step leaves it', () => {
    let state = open(sheetOf(TWO_PARTS));
    state = apply(state, { kind: 'select', noteId: roots(state.sheet)[0].id }, { kind: 'extend', direction: 1 }, { kind: 'extend', direction: 1 }, { kind: 'extend', direction: -1 });
    expect(selectedRun(state)?.groups.length).toBe(2);
    state = apply(state, { kind: 'move', direction: 1 });
    expect(selectedRun(state)).toBeNull();
    expect(locateNote(state.sheet, state.cursor.selectedNoteId)?.note.noteName).toBe('D');
  });

  test('transposing, deleting and rests act on all of it and nothing else', () => {
    const start = open(sheetOf(TWO_PARTS));
    const notes = roots(start.sheet);
    const run = apply(start, { kind: 'select', noteId: notes[1].id }, { kind: 'extendTo', noteId: notes[2].id });
    expect(names(apply(run, { kind: 'transpose', semitones: 12 }).sheet)).toBe('C5 D6 E6 F5 | G5 E5');
    expect(names(apply(run, { kind: 'delete' }).sheet)).toBe('C5 F5 | G5 E5');
    expect(names(apply(run, { kind: 'rest' }).sheet)).toBe('C5 r r F5 | G5 E5');
    // Typing goes on where the deleted notes were.
    expect(names(apply(run, { kind: 'delete' }, { kind: 'letter', name: 'B' }).sheet)).toBe('C5 B4 F5 | G5 E5');
    const bars = apply(start, { kind: 'placeCursor', staffId: start.sheet.staves[0].id, measureIndex: 1, selectMeasure: true }, { kind: 'extendStaff', direction: 1 });
    const cleared = apply(bars, { kind: 'delete' });
    expect([names(cleared.sheet), names(cleared.sheet, 1)]).toEqual(['C5 D5 E5 F5 | ', 'E4 F4 G4 A4 | ']);
  });

  test('a new length for a run is given to every note, or to none', () => {
    const start = open(sheetOf(TWO_PARTS));
    const notes = roots(start.sheet);
    const run = apply(start, { kind: 'select', noteId: notes[0].id }, { kind: 'extendTo', noteId: notes[3].id }, { kind: 'duration', duration: '8' });
    expect(roots(run.sheet).map(note => note.duration)).toEqual(['8', '8', '8', '8', '2', '2']);
  });

  test('pasted notes go after the selection, with their words, and move on what follows', () => {
    const sheet = sheetOf([...TWO_PARTS, 'lyrics S: a b c d e f']);
    const notes = roots(sheet);
    const pasted = apply(open(sheet), { kind: 'select', noteId: notes[3].id }, { kind: 'pasteNotes', notes: notes.slice(0, 2) });
    expect(names(pasted.sheet)).toBe('C5 D5 E5 F5 | C5 D5 G5 | E5');
    expect(roots(pasted.sheet).map(note => note.lyric).join('')).toBe('abcdabef');
    expect(new Set(roots(pasted.sheet).map(note => note.id)).size).toBe(8);
  });
});

describe('signs on the selection', () => {
  const whole = (sheet: Sheet) => apply(open(sheet), { kind: 'selectAll' });

  test('a fermata goes on the last note of each part, an accent on every note; twice takes it off', () => {
    const state = whole(sheetOf(TWO_PARTS));
    const held = apply(state, { kind: 'mark', mark: 'fermata' });
    for (const staff of [0, 1]) expect(roots(held.sheet, staff).map(note => !!note.marks)).toEqual([false, false, false, false, false, true]);
    expect(roots(apply(held, { kind: 'mark', mark: 'accent' }).sheet).every(note => note.marks?.includes('accent'))).toBe(true);
    expect(roots(apply(held, { kind: 'mark', mark: 'fermata' }).sheet).some(note => note.marks)).toBe(false);
  });

  test('a slur from one note goes to the next; over a run from end to end; again takes it away', () => {
    const start = open(sheetOf(TWO_PARTS));
    const notes = roots(start.sheet);
    const ends = (state: EntryState) => spansOf(roots(state.sheet), 'slur').map(span => span.start.noteName + span.stop.noteName);
    const one = apply(start, { kind: 'select', noteId: notes[0].id }, { kind: 'slur' });
    expect(ends(one)).toEqual(['CD']);
    const chained = apply(one, { kind: 'select', noteId: notes[1].id }, { kind: 'extendTo', noteId: notes[3].id }, { kind: 'slur' });
    expect(ends(chained)).toEqual(['CD', 'DF']);
    expect(ends(apply(chained, { kind: 'slur' }))).toEqual(['CD']);
    // Deleting an end takes the slur with it instead of joining it to a later one.
    expect(ends(apply(chained, { kind: 'select', noteId: notes[0].id }, { kind: 'delete' }))).toEqual(['DF']);
    const last = applyEntry(apply(start, { kind: 'select', noteId: notes[5].id }), { kind: 'slur' });
    expect(last.notice?.tone).toBe('warn');
  });

  test('a copy keeps only slurs that are wholly in it', () => {
    let state = open(sheetOf(TWO_PARTS));
    state = apply(state, { kind: 'select', noteId: roots(state.sheet)[0].id }, { kind: 'extend', direction: 1 }, { kind: 'extend', direction: 1 }, { kind: 'slur' });
    expect(tidyNotes(roots(state.sheet).slice(0, 2)).some(note => note.slurStart)).toBe(false);
    expect(tidyNotes(roots(state.sheet).slice(0, 3)).filter(note => note.slurStart || note.slurStop).length).toBe(2);
  });

  test('they are written as MusicXML, once where both parts of a staff have the same', () => {
    let sheet = sheetOf(['S: C5:q D5:q E5:q F5:q', 'A: E4:q F4:q G4:q A4:q', 'T: C4:w', 'B: C3:w']);
    sheet = apply(whole(sheet), { kind: 'dynamic', dynamic: 'p' }, { kind: 'hairpin', hairpin: 'cresc' }, { kind: 'mark', mark: 'fermata' }, { kind: 'text', text: 'Solo & tutti' }).sheet;
    const { xml } = buildScoreMusicXml(sheet);
    const count = (of: string, part: string) => of.split(part).length - 1;
    expect([count(xml, '<p/>'), count(xml, 'type="crescendo"'), count(xml, '<wedge type="stop"'), count(xml, '<fermata'), count(xml, 'Solo &amp; tutti')]).toEqual([4, 2, 2, 4, 1]);
    expect(count(buildScoreMusicXml(choirOnTwoStaves(sheet)!).xml, '<p/>')).toBe(2);
  });

  test('dynamics are heard: soft is softer, a hairpin grows, staccato is short', () => {
    const state = whole(sheetOf(['S: C5:q D5:q E5:q F5:q | G5:q G5:q G5:q G5:q']));
    const notes = roots(state.sheet);
    const played = apply(state, { kind: 'dynamic', dynamic: 'p' }, { kind: 'select', noteId: notes[4].id }, { kind: 'dynamic', dynamic: 'f' }, { kind: 'mark', mark: 'staccato' },
      { kind: 'select', noteId: notes[1].id }, { kind: 'extendTo', noteId: notes[3].id }, { kind: 'hairpin', hairpin: 'cresc' });
    const timeline = buildPlaybackTimeline(played.sheet);
    const loud = timeline.notes.map(note => note.loudness!);
    expect(loud[0]).toBe(loud[1]);
    expect(loud[1]).toBeLessThan(loud[2]);
    expect(loud[2]).toBeLessThan(loud[3]);
    expect(loud.slice(3)).toEqual([1.1, 1.1, 1.1, 1.1, 1.1]);
    const sounds = timelineSounds(timeline, [4, 4], 0.5);
    expect(sounds[4].duration).toBeCloseTo(sounds[5].duration / 2);
    expect(Math.max(...sounds.map(sound => sound.velocity))).toBeLessThanOrEqual(1);
  });
});

describe('repeats with endings', () => {
  test('the first ending is played once, then the second', () => {
    expect(measurePlayOrder([{}, { ending: 1, repeatEnd: true }, { ending: 2 }, {}])).toEqual([0, 1, 0, 2, 3]);
    expect(measurePlayOrder([{}, { repeatStart: true }, { ending: 1 }, { ending: 1, repeatEnd: true }, { ending: 2, repeatEnd: true }, { ending: 3 }])).toEqual([0, 1, 2, 3, 1, 4, 1, 5]);
  });

  test('a second pair of endings starts its own repeat; nothing is lost without a repeat sign', () => {
    expect(measurePlayOrder([{}, { ending: 1, repeatEnd: true }, { ending: 2 }, { repeatStart: true }, { ending: 1, repeatEnd: true }, { ending: 2 }])).toEqual([0, 1, 0, 2, 3, 4, 3, 5]);
    expect(measurePlayOrder([{}, { ending: 1 }, { ending: 2 }])).toEqual([0, 1, 2]);
  });

  test('a repeat after a finished one goes back to where the finished one ended', () => {
    expect(measurePlayOrder([{ repeatEnd: true }, {}, { repeatEnd: true }])).toEqual([0, 0, 1, 2, 1, 2]);
    expect(measurePlayOrder([{ repeatEnd: true }, {}, { ending: 1, repeatEnd: true }, { ending: 2 }])).toEqual([0, 0, 1, 2, 1, 3]);
  });

  test('two parts of a staff that breathe together have one comma on paper, two in the file', () => {
    const sheet = choirOnTwoStaves(songs[0][1])!;
    const breathing = { ...sheet, staves: sheet.staves.map((staff, staffIndex) => staffIndex ? staff : { ...staff, measures: staff.measures.map((bar, index) => index ? bar : { ...bar, notes: bar.notes.map(note => note.isRest || note.id !== voiceNotes(bar, note.voice ?? 1).at(-1)!.id ? note : { ...note, marks: ['breath' as const] }) }) }) };
    const commas = (forDrawing: boolean) => buildScoreMusicXml(breathing, { forDrawing }).xml.match(/<breath-mark/g)?.length;
    expect([commas(false), commas(true)]).toEqual([2, 1]);
  });

  test('words OSMD would take for instructions are broken up for drawing only', () => {
    const sheet = sheetOf(['S: C5:w | D5:w']);
    const noted = { ...sheet, staves: sheet.staves.map(staff => ({ ...staff, measures: staff.measures.map((bar, index) => index ? bar : { ...bar, notes: bar.notes.map(note => ({ ...note, text: 'D.C. al Fine' })) }) })) };
    expect(buildScoreMusicXml(noted).xml).toContain('>D.C. al Fine</words>');
    const drawn = buildScoreMusicXml(noted, { forDrawing: true }).xml.match(/<words[^>]*>([^<]*)<\/words>/)![1];
    expect(drawn).not.toMatch(/fine|d\.\s?c\./i);
    expect(drawn.replaceAll('\u200c', '')).toBe('D.C. al Fine');
  });

  test('the bracket is written over its bars, and the first ending brings its repeat sign', () => {
    let sheet = sheetOf(['S: C5:w | D5:w | E5:w | F5:w', 'A: C4:w | D4:w | E4:w | F4:w']);
    sheet = toggleEnding(toggleEnding(sheet, 1, 2, 1), 3, 3, 2);
    expect(sheet.staves.map(staff => staff.measures.map(bar => [bar.ending, bar.repeatEnd]))[1]).toEqual([[undefined, undefined], [1, undefined], [1, true], [2, undefined]]);
    const endings = buildScoreMusicXml(sheet).xml.match(/<ending [^>]*>/g)!;
    expect(endings.slice(0, 4)).toEqual(['<ending number="1" type="start">', '<ending number="1" type="stop"/>', '<ending number="2" type="start">', '<ending number="2" type="discontinue"/>']);
    expect(toggleEnding(sheet, 1, 2, 1).staves[0].measures[1].ending).toBeUndefined();
  });
});

describe('transposing with the key', () => {
  test('the new key has the fewest signs', () => {
    expect([1, -1, 2, 7, 12].map(step => keyAfterTransposing(0, step))).toEqual([-5, 5, 2, 1, 0]);
    expect(semitonesBetweenKeys(0, -5)).toBe(1);
    expect(semitonesBetweenKeys(-5, 2)).toBe(1);
    expect(semitonesBetweenKeys(1, 1)).toBe(0);
  });

  test('a raised note stays a raised note', () => {
    const sheet = transposeSheetToKey(sheetOf(['S: G4:q F#4:q Bb4:q C5:q']), 2);
    expect([sheet.keySignature, names(sheet)]).toEqual([2, 'A4 G#4 Cn5 D5']);
  });

  test('another spelling of the same sound', () => {
    const p = (name: Pitch['name'], accidental: Pitch['accidental'], octave: number): Pitch => ({ name, accidental, octave });
    expect(respellPitch(p('F', '#', 4), 0)).toEqual(p('G', 'b', 4));
    expect(respellPitch(p('G', 'b', 4), 0)).toEqual(p('F', '#', 4));
    expect(respellPitch(p('B', '', 4), 0)).toEqual(p('C', 'b', 5));
    expect(respellPitch(p('D', '', 4), 0)).toEqual(p('D', '', 4));
    expect(respellPitch(p('F', '', 4), 1)).toEqual(p('G', 'b', 4)); // F♯ from the key
  });
});

describe('the real songs with everything on them', () => {
  const midis = (sheet: Sheet) => sheet.staves.map(staff => staff.measures.flatMap(bar => bar.notes.filter(note => !note.isRest).map(note => midiOf(note, sheet.keySignature))));

  for (const [name, sheet] of songs) {
    test(`${name}: transposed into every key every note moves alike, and comes back as it was written`, () => {
      for (let key = -7; key <= 7; key++) {
        const step = semitonesBetweenKeys(sheet.keySignature, key);
        const moved = transposeSheetToKey(sheet, step, key);
        expect(midis(moved)).toEqual(midis(sheet).map(staff => staff.map(midi => midi + step)));
        const back = transposeSheetToKey(moved, -step, sheet.keySignature);
        expect(midis(back)).toEqual(midis(sheet));
        // (Beyond four signs a raised note can need a double sharp, which is written another way.)
        if (Math.abs(key) <= 4) expect(back.staves.map((_, index) => names(back, index))).toEqual(sheet.staves.map((_, index) => names(sheet, index)));
      }
    });

    test(`${name}: marks change no note or word, and a share link and a saved file keep them`, () => {
      let state = apply(open(sheet), { kind: 'selectAll' }, { kind: 'dynamic', dynamic: 'mf' }, { kind: 'mark', mark: 'fermata' }, { kind: 'mark', mark: 'tenuto' }, { kind: 'text', text: 'Áhítattal' });
      const notes = roots(state.sheet).filter(note => !note.isRest);
      state = apply(state, { kind: 'select', noteId: notes[2].id }, { kind: 'extendTo', noteId: notes[5].id }, { kind: 'slur' }, { kind: 'hairpin', hairpin: 'dim' });
      const marked: Sheet = { ...toggleEnding(state.sheet, 1, 1, 1), composer: 'Franz Gruber', lyricist: 'Joseph Mohr' };
      expect(midis(marked)).toEqual(midis(sheet));
      const signs = (of: Sheet) => of.staves.map(staff => staff.measures.map(bar => [bar.ending, bar.repeatEnd, bar.notes.map(note => [note.lyric, note.verses, expressionOf(note)])]));
      const linked = decodeSheet(encodeSheet(marked))!;
      expect(signs(linked)).toEqual(signs(marked));
      expect([linked.composer, linked.lyricist, linked.page]).toEqual(['Franz Gruber', 'Joseph Mohr', sheet.page]);
      expect(signs(normalizeSheet(JSON.parse(JSON.stringify(marked))))).toEqual(signs(marked));
    });

    test(`${name}: without marks nothing of them is in its link or its engraving`, () => {
      expect(atob(encodeSheet(sheet).replace(/-/g, '+').replace(/_/g, '/'))).not.toContain('{');
      expect(buildScoreMusicXml(sheet).xml).not.toMatch(/<direction placement="above"><direction-type><(words|dynamics|wedge)|<ending|<articulations|<fermata/);
      expect(voiceNotes(sheet.staves[0].measures[0], 1).length).toBeGreaterThan(0);
    });
  }
});
