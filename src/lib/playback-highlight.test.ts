import { describe, expect, test } from 'bun:test';
import { SONGS } from './fixtures/songs';
import { createNewSheet, noteDurationBeats, type Duration, type Note, type Sheet } from './music';
import { buildPlaybackTimeline } from './playback-timeline';
import { decodeSheet } from './sheet-url';

const note = (id: string, duration: Duration, extra: Partial<Note> = {}): Note =>
  ({ id, noteName: 'A', accidental: '', octave: 4, duration, dotted: false, isRest: false, ...extra });

function twoStaves(upper: Note[][], lower: Note[][]): Sheet {
  const sheet = createNewSheet('Highlights');
  const staves = [upper, lower].map((bars, index) => ({
    ...sheet.staves[index],
    measures: bars.map((notes, bar) => ({ id: `m${index}${bar}`, notes })),
  }));
  return { ...sheet, timeSignature: [4, 4], staves };
}

const lit = (sheet: Sheet) => buildPlaybackTimeline(sheet).frames.map(frame => [frame.beat, [...frame.noteIds].sort().join(' ')]);

describe('highlighted notes', () => {
  test('a held note stays lit while another part moves, and goes out when it ends', () => {
    const sheet = twoStaves(
      [[note('a', '4'), note('b', '4'), note('c', '4'), note('d', '4')]],
      [[note('low', '2'), note('rest', '2', { isRest: true })]],
    );
    expect(lit(sheet)).toEqual([[0, 'a low'], [1, 'b low'], [2, 'c'], [3, 'd']]);
  });

  test('in a tie only the written note being sung is lit', () => {
    const sheet = twoStaves(
      [[note('a', '2'), note('b', '2')], [note('c', '2'), note('d', '2')]],
      [[note('t1', '1', { tie: true })], [note('t2', '1')]],
    );
    expect(lit(sheet)).toEqual([[0, 'a t1'], [2, 'b t1'], [4, 'c t2'], [6, 'd t2']]);
  });

  for (const [name, code] of Object.entries(SONGS)) {
    test(`${name}: every sounding part is lit in every frame, with one note each`, () => {
      const sheet = decodeSheet(code)!;
      const timeline = buildPlaybackTimeline(sheet);
      const notes = new Map(sheet.staves.flatMap(staff => staff.measures.flatMap(m => m.notes.map(n => [n.id, { staff: staff.id, beats: noteDurationBeats(n) }] as const))));
      for (const frame of timeline.frames) {
        const sounding = timeline.notes.filter(n => n.beat <= frame.beat + 1e-4 && n.beat + n.beats > frame.beat + 1e-4);
        expect(frame.noteIds.map(id => notes.get(id)!.staff).sort()).toEqual(sounding.map(n => n.staffId).sort());
      }
    });
  }
});
