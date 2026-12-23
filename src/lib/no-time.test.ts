import { describe, expect, test } from 'bun:test';
import { changeTimeSignature, voiceBeats } from './editor';
import { applyEntry, DEFAULT_PALETTE, initialCursor, type EntryCommand, type EntryState } from './entry';
import { buildMidiBytes } from './export';
import { SONGS } from './fixtures/songs';
import { importScore, linkIdentity, normalizeImported } from './interchange';
import { createNewSheet, getMeasureCapacity, measureLength, type Sheet } from './music';
import { buildScoreMusicXml } from './musicxml';
import { buildPlaybackTimeline, timelineSounds } from './playback-timeline';
import { checkPage, formatPageText, parsePageText } from './score-text';
import { decodeSheet, encodeSheet } from './sheet-url';

const PAGE = `title: Free
key: 0
time: none
system 1
S: C5:q D5:q E5:q F5:q G5:h | E5:q D5:e | C5:w
A: A4:q A4:q A4:q A4:q B4:h | G4:q G4:e | E4:w`;

function free(text = PAGE): Sheet {
  const result = importScore(text);
  if (!result.ok) throw new Error(result.error);
  return result.sheet;
}

const names = (sheet: Sheet, staff = 0) => sheet.staves[staff].measures.map(measure => measure.notes.map(note => note.noteName).join(''));

function enter(state: EntryState, ...commands: EntryCommand[]): EntryState {
  return commands.reduce((current, command) => applyEntry(current, command).state, state);
}

const start = (sheet: Sheet): EntryState => ({ sheet, cursor: initialCursor(sheet), palette: { ...DEFAULT_PALETTE } });
const letters = (text: string) => [...text].map(name => ({ kind: 'letter', name }) as EntryCommand);

describe('a score without a time signature', () => {
  test('each bar is as long as its longest voice, an empty one a whole note', () => {
    const sheet = free();
    expect(sheet.timeSignature).toBeNull();
    expect(sheet.pickup).toBeUndefined();
    expect([0, 1, 2, 3].map(index => measureLength(sheet, index))).toEqual([6, 1.5, 4, 4]);
  });

  test('choosing it keeps the bars and drops the pickup; a time signature counts them again', () => {
    const metered: Sheet = { ...changeTimeSignature(free(), [4, 4]), pickup: 1 };
    const none = changeTimeSignature(metered, null);
    expect(none.pickup).toBeUndefined();
    expect(names(none)).toEqual(names(metered));
    expect(names(changeTimeSignature(free(), [2, 4]))).toEqual(['CD', 'EF', 'G', 'ED', 'C']);
  });

  test('notes stay in the bar until the bar line is entered', () => {
    let state = enter(start(changeTimeSignature(createNewSheet(), null)), ...letters('CDEFGAB'));
    expect(names(state.sheet)).toEqual(['CDEFGAB']);
    state = enter(state, { kind: 'barline' }, ...letters('CD'));
    expect(names(state.sheet)).toEqual(['CDEFGAB', 'CD']);
    expect(new Set(state.sheet.staves.map(staff => staff.measures.length))).toEqual(new Set([2]));
  });

  test('a bar line in the middle of a bar divides it in every part', () => {
    const sheet = free();
    const state = enter(start(sheet), { kind: 'select', noteId: sheet.staves[0].measures[0].notes[1].id }, { kind: 'barline' });
    expect(names(state.sheet)).toEqual(['CD', 'EFG', 'ED', 'C']);
    expect(names(state.sheet, 1)).toEqual(['AA', 'AAB', 'GG', 'E']);
  });

  test('a bar line never cuts a note another part holds', () => {
    const sheet = free(PAGE.replace('A: A4:q A4:q', 'A: A4:h'));
    const selected = enter(start(sheet), { kind: 'select', noteId: sheet.staves[0].measures[0].notes[0].id });
    const result = applyEntry(selected, { kind: 'barline' });
    expect(result.notice?.tone).toBe('warn');
    expect(names(result.state.sheet)).toEqual(names(sheet));
  });

  test('with a time signature the bar line key does nothing', () => {
    const state = enter(start(createNewSheet()), ...letters('CD'), { kind: 'barline' }, ...letters('E'));
    expect(names(state.sheet)).toEqual(['CDE']);
  });

  test('MusicXML: every bar has its length, no sign is printed', () => {
    const { xml } = buildScoreMusicXml(free());
    const soprano = xml.split('<part id="P2">')[0];
    expect(soprano.match(/<time[^>]*>.*?<\/time>/g)).toEqual([
      '<time print-object="no"><beats>6</beats><beat-type>4</beat-type></time>',
      '<time print-object="no"><beats>3</beats><beat-type>8</beat-type></time>',
      '<time print-object="no"><beats>4</beats><beat-type>4</beat-type></time>',
    ]);
  });

  test('playback: bars follow each other, each accented and counted from its start', () => {
    const sheet = { ...free(), tempo: 60 };
    const timeline = buildPlaybackTimeline(sheet);
    expect(timeline.totalBeats).toBe(11.5);
    expect(timeline.beats.filter(beat => beat.accent).map(beat => beat.beat)).toEqual([0, 6, 7.5]);
    const loud = timelineSounds(timeline).filter(sound => sound.velocity === 0.84).map(sound => sound.time);
    expect([...new Set(loud)]).toEqual([0, 6, 7.5]);
  });

  test('saved, shared, as page text and as MIDI', () => {
    const sheet = free();
    expect(normalizeImported(JSON.parse(JSON.stringify(sheet))).timeSignature).toBeNull();
    const linked = decodeSheet(encodeSheet(sheet))!;
    expect(linked.timeSignature).toBeNull();
    expect(linkIdentity(linked)).toBe(linkIdentity(sheet));
    const page = parsePageText(PAGE);
    if (!page.ok) throw new Error(page.error);
    expect(formatPageText(page.page)).toContain('time: none');
    expect(checkPage(page.page)).toEqual([]);
    expect(buildMidiBytes(sheet, 'x').join().includes('255,88,4')).toBe(false);
  });

  test('page text: only voices that disagree are pointed out', () => {
    const page = parsePageText(PAGE.replace('G4:q G4:e', 'G4:q'));
    if (!page.ok) throw new Error(page.error);
    expect(checkPage(page.page).map(problem => [problem.bar, problem.voice])).toEqual([[2, 'alto']]);
  });
});

describe('the real songs without a time signature', () => {
  for (const [name, code] of Object.entries(SONGS)) {
    test(`${name}: same notes in the same bars, at the same moments where the bars are full`, () => {
      const sheet = decodeSheet(code)!;
      const none = changeTimeSignature(sheet, null);
      expect(names(none)).toEqual(names(sheet));
      none.staves[0].measures.forEach((_, index) => {
        const longest = Math.max(...none.staves.flatMap(staff => [voiceBeats(staff.measures[index], 1), voiceBeats(staff.measures[index], 2)]));
        expect(measureLength(none, index)).toBeCloseTo(longest || 4, 6);
        expect(longest).toBeLessThanOrEqual(getMeasureCapacity(sheet.timeSignature) + 1e-6);
      });
      const { xml } = buildScoreMusicXml(none);
      expect(xml).not.toContain('<time>');
      expect(xml).not.toMatch(/NaN|Infinity/);
      const [a, b] = [buildPlaybackTimeline(sheet), buildPlaybackTimeline(none)];
      expect(b.notes.map(note => [note.noteId, note.beats])).toEqual(a.notes.map(note => [note.noteId, note.beats]));
      const back = decodeSheet(encodeSheet(none))!;
      expect(names(back)).toEqual(names(sheet));
    });
  }
});
