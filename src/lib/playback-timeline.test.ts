import { pageTextToSheet, parsePageText } from './score-text';
import { describe, expect, test } from 'bun:test';
import { createNewSheet, type Note } from './music';
import { buildPlaybackTimeline, createRoundScheduler, measurePlayOrder, type PlaybackTimeline } from './playback-timeline';

function n(id: string, duration: Note['duration'], extra: Partial<Note> = {}): Note {
  return { id, noteName: 'C', accidental: '', octave: 4, duration, dotted: false, isRest: false, ...extra };
}

describe('playback timeline', () => {
  test('all staves sound together', () => {
    const sheet = createNewSheet('t');
    sheet.staves[0].measures[0].notes = [n('s', '1')];
    sheet.staves[3].measures[0].notes = [n('b', '1', { octave: 3 })];
    const timeline = buildPlaybackTimeline(sheet);
    expect(timeline.notes.map(note => [note.noteId, note.beat])).toEqual([['b', 0], ['s', 0]]);
    expect(timeline.totalBeats).toBe(4);
  });

  test('ties merge into one longer sound across the barline', () => {
    const sheet = createNewSheet('t');
    sheet.staves.forEach(staff => staff.measures.push({ id: `${staff.id}2`, notes: [] }));
    sheet.staves[0].measures[0].notes = [n('a', '2'), n('b', '2', { tie: true })];
    sheet.staves[0].measures[1].notes = [n('c', '4'), n('d', '4', { noteName: 'D' })];
    const notes = buildPlaybackTimeline(sheet).notes;
    expect(notes.map(note => [note.noteId, note.beat, note.beats])).toEqual([['a', 0, 2], ['b', 2, 3], ['d', 5, 1]]);
  });

  test('triplets take two thirds of their written value', () => {
    const sheet = createNewSheet('t');
    sheet.staves[0].measures[0].notes = [n('a', '8', { triplet: true }), n('b', '8', { triplet: true }), n('c', '8', { triplet: true }), n('d', '4')];
    const beats = buildPlaybackTimeline(sheet).notes.map(note => Number(note.beat.toFixed(3)));
    expect(beats).toEqual([0, 0.333, 0.667, 1]);
  });

  test('repeats play twice and playback can start mid-score', () => {
    expect(measurePlayOrder([{}, { repeatStart: true }, { repeatEnd: true }, {}])).toEqual([0, 1, 2, 1, 2, 3]);
    const sheet = createNewSheet('t');
    sheet.staves.forEach(staff => staff.measures.push({ id: `${staff.id}2`, notes: [] }));
    sheet.staves[0].measures[0].notes = [n('a', '1')];
    sheet.staves[0].measures[1].notes = [n('b', '1')];
    expect(buildPlaybackTimeline(sheet, { startMeasure: 1 }).notes.map(note => [note.noteId, note.beat])).toEqual([['b', 0]]);
  });
});

describe('round scheduler', () => {
  function timeline() {
    // Two quarter notes in a 2/4 bar: beats 0 and 1, two beats a round.
    return {
      notes: [
        { id: 'a', staffId: 's', voice: 1 as const, midi: 60, beat: 0, beats: 1 },
        { id: 'b', staffId: 's', voice: 1 as const, midi: 62, beat: 1, beats: 1 },
      ],
      frames: [], beats: [{ beat: 0, accent: true }, { beat: 1, accent: false }], totalBeats: 2,
      bars: [{ measureIndex: 0, start: 0, time: [2, 4], tempo: 120, offset: 0 }],
    } as unknown as PlaybackTimeline;
  }

  test('a repeat starts exactly where the round ends, even when booked ahead', () => {
    const rounds = createRoundScheduler(timeline(), 1, 10, true); // a round is 1 s
    expect(rounds.book(10.2).sounds.map(sound => sound.at)).toEqual([10]);
    // Booking 1 s ahead from 10.4 reaches into round 2: its first note at 11, the second at 11.5.
    expect(rounds.book(11.4).sounds.map(sound => sound.at)).toEqual([10.5, 11]);
    expect(rounds.book(12.1).sounds.map(sound => sound.at)).toEqual([11.5, 12]);
    expect(rounds.position(11.6).round).toBe(1);
    expect(rounds.position(11.6).beat).toBeCloseTo(1.2);
    expect(rounds.finished(100)).toBe(false);
  });

  test('Loop switched on or off while playing is heard from the end of the round', () => {
    let loop = false;
    const rounds = createRoundScheduler(timeline(), 1, 0, () => loop); // a round is 1 s
    expect(rounds.book(0.6).sounds.map(sound => sound.at)).toEqual([0, 0.5]);
    loop = true; // switched on in round 1: round 2 follows
    expect(rounds.book(1.6).sounds.map(sound => sound.at)).toEqual([1, 1.5]);
    expect(rounds.finished(1.9)).toBe(false);
    loop = false; // switched off in round 2: it ends there
    expect(rounds.book(5).sounds).toEqual([]);
    expect(rounds.finished(1.9)).toBe(false);
    expect(rounds.finished(2)).toBe(true);
  });

  test('without repeat it books one round and then finishes', () => {
    const rounds = createRoundScheduler(timeline(), 1, 0, false);
    expect(rounds.book(5)).toEqual({
      sounds: [expect.objectContaining({ midi: 60, at: 0 }), expect.objectContaining({ midi: 62, at: 0.5 })],
      clicks: [{ at: 0, accent: true }, { at: 0.5, accent: false }],
    });
    expect(rounds.book(9).sounds).toEqual([]);
    expect(rounds.finished(0.9)).toBe(false);
    expect(rounds.finished(1)).toBe(true);
  });

  test('a score with a pickup repeats from the pickup, one round the length of the score', () => {
    const parsed = parsePageText(['title: Pickup', 'time: 3/4', 'pickup: 1', '', 'system 1', 'S: G4:q | C5:q D5:e E5:e F5:q | G5:h.'].join('\n'));
    if (!parsed.ok) throw new Error(parsed.error);
    const line = buildPlaybackTimeline({ ...pageTextToSheet(parsed.page), tempo: 120 });
    const rounds = createRoundScheduler(line, 1, 0, true); // 7 beats = 3.5 s a round
    const onsets = rounds.book(7.2).sounds.map(sound => sound.at);
    expect(onsets).toEqual([0, 0.5, 1, 1.25, 1.5, 2, 3.5, 4, 4.5, 4.75, 5, 5.5, 7]);
  });
});
