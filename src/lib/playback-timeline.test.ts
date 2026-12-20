import { describe, expect, test } from 'bun:test';
import { createNewSheet, type Note } from './music';
import { buildPlaybackTimeline, measurePlayOrder } from './playback-timeline';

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
