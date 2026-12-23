import { describe, expect, test } from 'bun:test';
import { changesAt, fitBars, hasBarChanges, setBarChange } from './bar-changes';
import { deleteMeasure, insertMeasure, locateNote, midiOf, pasteMeasures, transposeSheetToKey, voiceBeats, type Voice } from './editor';
import { applyEntry, DEFAULT_PALETTE, initialCursor, type EntryCommand, type EntryState } from './entry';
import { buildMidiBytes } from './export';
import { SONGS } from './fixtures/songs';
import { barChanges, keyAt, measureCapacity, tempoAt, timeAt, type Sheet } from './music';
import { buildScoreMusicXml } from './musicxml';
import { buildPlaybackTimeline, createRoundScheduler, timelineSounds } from './playback-timeline';
import { normalizeSheet } from './score';
import { pageTextToSheet, parsePageText } from './score-text';
import { decodeSheet, encodeSheet } from './sheet-url';

const songs = Object.entries(SONGS).map(([name, code]) => [name, decodeSheet(code)!] as [string, Sheet]);

function sheetOf(lines: string[], key = 0, time = '4/4'): Sheet {
  const parsed = parsePageText(['title: T', `time: ${time}`, `key: ${key}`, '', 'system 1', ...lines].join('\n'));
  if (!parsed.ok) throw new Error(parsed.error);
  return pageTextToSheet(parsed.page);
}

const LINE = 'S: C5:q D5:q E5:q F5:q | G5:h E5:h | F5:q E5:q D5:q C5:q | C5:w';
const names = (sheet: Sheet, staff = 0) => sheet.staves[staff].measures.map(bar => bar.notes.map(note => `${note.isRest ? 'r' : `${note.noteName}${note.accidental}`}:${note.duration}${note.dotted ? '.' : ''}${note.tie ? '~' : ''}`).join(' ')).join(' | ');
/** What sounds: every pitch with its start and length. */
const music = (sheet: Sheet) => buildPlaybackTimeline(sheet).notes.map(note => `${note.midi}@${note.beat.toFixed(3)}+${note.beats.toFixed(3)}`).sort().join(' ');
const words = (sheet: Sheet) => sheet.staves.map(staff => staff.measures.flatMap(bar => bar.notes.map(note => note.lyric ?? '')).join(''));
const overfull = (sheet: Sheet) => sheet.staves.flatMap(staff => staff.measures.filter((bar, index) => ([1, 2] as Voice[]).some(voice => voiceBeats(bar, voice) > measureCapacity(sheet, index) + 1e-6)));
const xmlBars = (sheet: Sheet, part = 0) => buildScoreMusicXml(sheet).xml.split('<part id=')[part + 1].split('<measure ').slice(1);
const open = (sheet: Sheet): EntryState => ({ sheet, cursor: initialCursor(sheet), palette: { ...DEFAULT_PALETTE } });
const apply = (state: EntryState, ...commands: EntryCommand[]) => commands.reduce((current, command) => applyEntry(current, command).state, state);

describe('what holds in a bar', () => {
  test('from a change up to the next one, in every staff', () => {
    let sheet = sheetOf([LINE, LINE.replace('S:', 'A:')]);
    sheet = setBarChange(sheet, 'key', 1, 2)!;
    sheet = setBarChange(sheet, 'key', 3, -1)!;
    sheet = setBarChange(sheet, 'tempo', 2, 120)!;
    expect([0, 1, 2, 3, 9].map(bar => keyAt(sheet, bar))).toEqual([0, 2, 2, -1, -1]);
    expect([0, 1, 2, 3].map(bar => tempoAt(sheet, bar))).toEqual([90, 90, 120, 120]);
    expect(sheet.staves[1].measures.map(barChanges)).toEqual(sheet.staves[0].measures.map(barChanges));
    // The opening key reaches as far as the first change.
    sheet = setBarChange(sheet, 'key', 0, 3)!;
    expect([0, 1, 2, 3].map(bar => keyAt(sheet, bar))).toEqual([3, 2, 2, -1]);
  });

  test('taken away again, nothing is left', () => {
    const sheet = sheetOf([LINE]);
    for (const [kind, value] of [['key', 2], ['tempo', 60]] as const) {
      const changed = setBarChange(sheet, kind, 1, value)!;
      expect(changesAt(changed, kind, 1)).toBe(true);
      expect(setBarChange(changed, kind, 1, undefined)).toEqual(sheet);
      // Choosing what held before is the same as taking it away.
      expect(setBarChange(changed, kind, 1, kind === 'key' ? 0 : 90)).toEqual(sheet);
    }
  });

  test('only some bars: after them it is as it was', () => {
    let sheet = setBarChange(sheetOf([LINE]), 'key', 1, 2, 2)!;
    expect([0, 1, 2, 3].map(bar => keyAt(sheet, bar))).toEqual([0, 2, 2, 0]);
    sheet = setBarChange(sheet, 'key', 1, undefined, 2)!;
    expect(hasBarChanges(sheet)).toBe(false);
  });
});

describe('another time signature', () => {
  test('divides the bars again; a note over a bar line is tied', () => {
    const sheet = setBarChange(sheetOf([LINE]), 'time', 1, [3, 4])!;
    expect(names(sheet)).toBe('C:4 D:4 E:4 F:4 | G:2 E:4~ | E:4 F:4 E:4 | D:4 C:4 C:4~ | C:2.');
    expect(sheet.staves[0].measures.map((_, bar) => timeAt(sheet, bar)?.[0])).toEqual([4, 3, 3, 3, 3]);
  });

  test('one short bar in the middle', () => {
    const start = sheetOf(['S: C5:q D5:q E5:q F5:q | G5:h | F5:q E5:q D5:q C5:q']);
    const sheet = setBarChange(start, 'time', 1, [2, 4], 1)!;
    expect(names(sheet)).toBe('C:4 D:4 E:4 F:4 | G:2 | F:4 E:4 D:4 C:4');
    expect([0, 1, 2].map(bar => timeAt(sheet, bar)?.join('/'))).toEqual(['4/4', '2/4', '4/4']);
  });

  test('a bar line does not cut a triplet', () => {
    const plain = sheetOf(['S: C5:q D5:q E5:q F5:q | C5:q D5:q E5:q F5:q G5:q | C5:w']);
    const [first, ...notes] = plain.staves[0].measures[1].notes;
    const measures = plain.staves[0].measures.map((bar, index) => (index === 1 ? { ...bar, notes: [first, ...notes.slice(0, 3).map(note => ({ ...note, triplet: true })), notes[3]] } : bar));
    const sheet = { ...plain, staves: [{ ...plain.staves[0], measures }] };
    expect(setBarChange(sheet, 'time', 1, [2, 4])).toBeNull();
  });

  test('repeats, endings and later changes stay with their music', () => {
    let sheet = setBarChange(sheetOf([LINE]), 'key', 2, 1)!;
    sheet = { ...sheet, staves: sheet.staves.map(staff => ({ ...staff, measures: staff.measures.map((bar, index) => (index === 1 ? { ...bar, repeatEnd: true } : bar)) })) };
    const halves = setBarChange(sheet, 'time', 1, [2, 4])!;
    expect(names(halves)).toBe('C:4 D:4 E:4 F:4 | G:2 | E:2 | F:4 E:4 | D:4 C:4 | C:2~ | C:2');
    expect(halves.staves[0].measures.map(bar => !!bar.repeatEnd)).toEqual([false, false, true, false, false, false, false]);
    expect(halves.staves[0].measures.findIndex(bar => bar.keyChange === 1)).toBe(3);
  });

  for (const [name, sheet] of songs) {
    test(`${name}: every part sounds and sings the same in other bars, and comes back`, () => {
      for (const time of [[3, 4], [2, 4], [6, 8], [2, 2]] as Array<[number, number]>) {
        const changed = setBarChange(sheet, 'time', 4, time)!;
        expect(music(changed)).toBe(music(sheet));
        expect(words(changed)).toEqual(words(sheet));
        expect(overfull(changed)).toEqual([]);
        const back = setBarChange(changed, 'time', 4, undefined)!;
        expect(hasBarChanges(back)).toBe(false);
        expect(music(back)).toBe(music(sheet));
        expect(names(back, 0)).toBe(names(sheet, 0));
      }
    });
  }
});

describe('writing in another key', () => {
  test('letters, the piano and new accidentals follow the key of the bar', () => {
    const sheet = setBarChange(sheetOf(['S: C5:q D5:q E5:q F5:q | C5:q']), 'key', 1, 2)!;
    const staffId = sheet.staves[0].id;
    let state = apply(open(sheet), { kind: 'select', noteId: sheet.staves[0].measures[1].notes[0].id }, { kind: 'letter', name: 'F' });
    const heard = (current: EntryState) => current.sheet.staves[0].measures[1].notes.map(note => midiOf(note, 2));
    expect(applyEntry(open(sheet), { kind: 'select', noteId: sheet.staves[0].measures[1].notes[0].id }).audition).toEqual([73]);
    state = apply(open(sheet), { kind: 'placeCursor', staffId, measureIndex: 1 }, { kind: 'letter', name: 'F' }, { kind: 'midi', midi: 77 });
    expect(heard(state)).toEqual([73, 78, 77]);
    expect(state.sheet.staves[0].measures[1].notes.map(note => note.accidental)).toEqual(['', '', 'n']);
  });

  test('a note pushed over the change keeps its sound', () => {
    const sheet = setBarChange(sheetOf(['S: C5:q D5:q E5:q F5:q | G5:h']), 'key', 1, 2)!;
    const first = sheet.staves[0].measures[0].notes[0].id;
    const state = apply(open(sheet), { kind: 'select', noteId: first }, { kind: 'insertBefore', pitch: { name: 'C', accidental: '', octave: 5 } });
    const moved = locateNote(state.sheet, sheet.staves[0].measures[0].notes[3].id)!;
    expect(moved.measureIndex).toBe(1);
    expect(moved.note.accidental).toBe('n');
  });

  test('the change is printed once, with the signs its notes need', () => {
    const sheet = setBarChange(sheetOf(['S: F5:q F5:q G5:q G5:q | F5:q F5:q G5:q G5:q | F5:w']), 'key', 1, 1)!;
    const bars = xmlBars(sheet);
    expect(bars.map(bar => bar.match(/<fifths>(-?\d+)/)?.[1])).toEqual(['0', '1', undefined]);
    expect(bars[1]).toContain('<step>F</step>\n          <alter>1</alter>');
    expect(bars[1]).not.toContain('<accidental>');
  });
});

describe('bars put in, taken out and pasted', () => {
  const changed = () => setBarChange(setBarChange(sheetOf([LINE]), 'key', 1, 2)!, 'tempo', 1, 60)!;

  test('a new bar before a change does not have it; deleting its bar hands it on', () => {
    const inserted = insertMeasure(changed(), 1);
    expect([1, 2].map(bar => keyAt(inserted, bar))).toEqual([0, 2]);
    const shorter = deleteMeasure(changed(), 1);
    expect([0, 1, 2].map(bar => [keyAt(shorter, bar), tempoAt(shorter, bar)])).toEqual([[0, 90], [2, 60], [2, 60]]);
  });

  test('without its first bar the score opens with what the next one had', () => {
    const shorter = deleteMeasure(changed(), 0);
    expect([shorter.keySignature, shorter.tempo, hasBarChanges(shorter)]).toEqual([2, 60, false]);
  });

  test('the only bar of a key gone, no change is left', () => {
    const sheet = setBarChange(sheetOf([LINE]), 'key', 1, 2, 1)!;
    expect(hasBarChanges(deleteMeasure(sheet, 1))).toBe(false);
  });

  test('pasted into another key it sounds as copied, and the key stays', () => {
    const sheet = changed();
    const pasted = pasteMeasures(sheet, sheet.staves[0].id, 2, [sheet.staves[0].measures[0]], [0]);
    expect(pasted.staves[0].measures[2].notes.map(note => `${note.noteName}${note.accidental}`)).toEqual(['Cn', 'D', 'E', 'Fn']);
    expect(keyAt(pasted, 2)).toBe(2);
  });

  test('pasted into shorter bars it goes on in the next', () => {
    const sheet = setBarChange(sheetOf([LINE]), 'time', 1, [3, 4])!;
    const fitted = fitBars(sheet, 1, [[sheet.staves[0].measures[0]]], [0], bar => measureCapacity(sheet, bar))!;
    const pasted = pasteMeasures(sheet, sheet.staves[0].id, 1, fitted.rows[0], fitted.keys);
    expect(names(pasted).split(' | ').slice(1, 3)).toEqual(['C:4 D:4 E:4', 'F:4']);
    expect(overfull(pasted)).toEqual([]);
  });
});

describe('transposing', () => {
  test('moves every key by the same step', () => {
    const sheet = setBarChange(setBarChange(sheetOf([LINE]), 'key', 1, 1)!, 'key', 2, -3)!;
    const up = transposeSheetToKey(sheet, 2);
    expect([0, 1, 2].map(bar => keyAt(up, bar))).toEqual([2, 3, -1]);
    const midis = (current: Sheet) => buildPlaybackTimeline(current).notes.map(note => note.midi);
    expect(midis(up)).toEqual(midis(sheet).map(midi => midi + 2));
    expect(transposeSheetToKey(up, -2)).toEqual(sheet);
  });

  for (const [name, song] of songs) {
    test(`${name}: with a change of key, all twelve ways`, () => {
      const sheet = setBarChange(song, 'key', 6, song.keySignature + 1)!;
      for (let semitones = -6; semitones <= 6; semitones++) {
        const moved = transposeSheetToKey(sheet, semitones);
        const midis = (current: Sheet) => buildPlaybackTimeline(current).notes.map(note => note.midi);
        expect(midis(moved)).toEqual(midis(sheet).map(midi => midi + semitones));
        for (let bar = 0; bar < 8; bar++) expect(Math.abs(keyAt(moved, bar))).toBeLessThanOrEqual(7);
      }
    });
  }
});

describe('share links', () => {
  /** As they were before scores could change key, time or tempo. */
  const LINKS: Record<string, string> = { csendes: '2uqqrb7bf4m5c', messze: 'i8v8i5lsiujy', magasz: '2dhzgu53944fq' };

  for (const [name, sheet] of songs) {
    test(`${name}: the same link as ever without changes, and back again with them`, () => {
      expect(Bun.hash(encodeSheet(sheet)).toString(36)).toBe(LINKS[name]);
      let changed = setBarChange(sheet, 'key', 3, sheet.keySignature + 4)!;
      changed = setBarChange(changed, 'time', 5, [2, 4])!;
      changed = setBarChange(changed, 'time', 8, null)!;
      changed = setBarChange(changed, 'tempo', 6, 132)!;
      const read = decodeSheet(encodeSheet(changed))!;
      expect(read.staves[0].measures.map(barChanges)).toEqual(changed.staves[0].measures.map(barChanges));
      expect(buildScoreMusicXml(read).xml).toBe(buildScoreMusicXml(changed).xml);
      expect(music(read)).toBe(music(changed));
      expect(encodeSheet(read)).toBe(encodeSheet(changed));
    });
  }

  test('nonsense in a stored score is left out', () => {
    const sheet = sheetOf([LINE]);
    const broken = { ...sheet, staves: [{ ...sheet.staves[0], measures: sheet.staves[0].measures.map(bar => ({ ...bar, keyChange: 'x', tempoChange: NaN, timeChange: 'x' })) }] };
    expect(hasBarChanges(normalizeSheet(broken))).toBe(false);
  });
});

describe('MusicXML', () => {
  for (const [name, sheet] of songs) {
    test(`${name}: key, time and tempo once, at the start`, () => {
      const { xml } = buildScoreMusicXml(sheet);
      expect(xml.match(/<key>/g)?.length).toBe(sheet.staves.length);
      expect(xml.match(/<time[ >]/g)?.length).toBe(sheet.staves.length);
      expect(xml.match(/<metronome>/g)?.length).toBe(1);
    });
  }

  test('key and time in every part, the tempo above the first', () => {
    let sheet = sheetOf([LINE, LINE.replace('S:', 'A:')]);
    sheet = setBarChange(setBarChange(setBarChange(sheet, 'key', 1, 2)!, 'time', 1, [2, 4])!, 'tempo', 1, 60)!;
    for (const part of [0, 1]) expect(xmlBars(sheet, part)[1]).toContain('<attributes><key><fifths>2</fifths></key><time><beats>2</beats><beat-type>4</beat-type></time></attributes>');
    expect([0, 1].map(part => xmlBars(sheet, part)[1].includes('<sound tempo="60"/>'))).toEqual([true, false]);
    // On screen the opening tempo is not printed; a change of it is.
    expect(buildScoreMusicXml(sheet, { includeTempoMarking: false }).xml.match(/<per-minute>\d+/g)).toEqual(['<per-minute>60']);
  });

  test('beams follow the time of their bar', () => {
    const eighths = Array.from({ length: 6 }, () => 'C5:8').join(' ');
    const sheet = setBarChange(sheetOf([`S: ${eighths} | ${eighths}`], 0, '3/4'), 'time', 1, [6, 8])!;
    const begins = xmlBars(sheet).map(bar => bar.match(/<beam number="1">begin/g)?.length);
    expect(begins[1]).toBe(2);
    expect(begins[0]).not.toBe(2);
  });
});

describe('playing', () => {
  test('each bar at its own tempo, also when practising slower', () => {
    const sheet = setBarChange({ ...sheetOf([LINE]), tempo: 60 }, 'tempo', 1, 120)!;
    const starts = (factor: number) => timelineSounds(buildPlaybackTimeline(sheet), factor).map(sound => sound.time);
    expect(starts(1)).toEqual([0, 1, 2, 3, 4, 5, 6, 6.5, 7, 7.5, 8]);
    expect(starts(0.5)).toEqual(starts(1).map(time => time * 2));
    const [from] = timelineSounds(buildPlaybackTimeline(sheet, { startMeasure: 1 }));
    expect(from.time).toBe(0);
  });

  test('the metronome counts each bar in its time', () => {
    const sheet = setBarChange(sheetOf([LINE]), 'time', 1, [3, 4])!;
    const { beats } = buildPlaybackTimeline(sheet);
    expect(beats.filter(beat => beat.accent).map(beat => beat.beat)).toEqual([0, 4, 7, 10, 13]);
    expect(beats.length).toBe(16);
  });

  test('a repeat goes back to the tempo it started in, and a loop is as long as it sounds', () => {
    let sheet = setBarChange({ ...sheetOf(['S: C5:w | D5:w']), tempo: 60 }, 'tempo', 1, 120)!;
    sheet = { ...sheet, staves: sheet.staves.map(staff => ({ ...staff, measures: staff.measures.map((bar, index) => (index === 1 ? { ...bar, repeatEnd: true } : bar)) })) };
    const timeline = buildPlaybackTimeline(sheet);
    expect(timelineSounds(timeline).map(sound => sound.time)).toEqual([0, 4, 6, 10]);
    const scheduler = createRoundScheduler(timeline, 1, 0, true);
    expect(scheduler).toBeDefined();
  });

  test('MIDI says tempo, time and key where they change', () => {
    let sheet = sheetOf([LINE]);
    const count = (current: Sheet, type: number) => {
      const bytes = [...buildMidiBytes(current, 'x')];
      return bytes.filter((byte, index) => byte === 0xff && bytes[index + 1] === type).length;
    };
    expect([0x51, 0x58, 0x59].map(type => count(sheet, type))).toEqual([1, 1, 1]);
    sheet = setBarChange(setBarChange(setBarChange(sheet, 'key', 1, -2)!, 'time', 2, [2, 4])!, 'tempo', 3, 50)!;
    expect([0x51, 0x58, 0x59].map(type => count(sheet, type))).toEqual([2, 2, 2]);
  });
});
