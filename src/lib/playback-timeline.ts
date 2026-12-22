import { countedBeatLength, getMeasureCapacity, measureLength, noteDurationBeats, type Measure, type Note, type Sheet, type TimeSignature } from '$lib/music';
import { soundOf } from '$lib/expression';
import { chordGroups, contentMeasureCount, midiOf, tieLandsOn, voiceNotes, type Voice } from '$lib/editor';

export interface TimelineNote {
  noteId: string;
  staffId: string;
  voice: Voice;
  midi: number;
  /** Start and length in quarter-note beats from the start of playback. */
  beat: number;
  beats: number;
  /** From the dynamics and marks: how loud next to a note without any, and how much of its length is held (absent: 1). */
  loudness?: number;
  held?: number;
}

export interface TimelineBeat {
  beat: number;
  accent: boolean;
}

export interface PlaybackTimeline {
  notes: TimelineNote[];
  /** Highlight changes: at `beat`, these note ids are sounding. */
  frames: Array<{ beat: number; noteIds: string[]; measureIndex: number }>;
  beats: TimelineBeat[];
  totalBeats: number;
  /** Beats of a bar already gone when playback starts (a pickup starts late in its bar), for accents. */
  barOffset: number;
  /** Where each bar played starts: what the accents follow when there is no time signature. */
  barStarts: number[];
}

/**
 * Written measure order with repeats: each repeat sign goes back once. On the second pass the
 * bars of the 1st ending are left out, on a third those of the 2nd.
 */
export function measurePlayOrder(measures: Array<Pick<Measure, 'repeatStart' | 'repeatEnd' | 'ending'>>): number[] {
  const order: number[] = [];
  const repeated = new Set<number>();
  let repeatStart = 0;
  let pass = 1;
  let wentBack = false;
  for (let index = 0; index < measures.length; index++) {
    const measure = measures[index];
    const before = measures[index - 1];
    // Past a finished repeat and its endings, or at another start sign, a new section begins.
    const pastRepeat = !measure?.ending && !!(before?.ending || before?.repeatEnd);
    if (!wentBack && (pastRepeat || (measure?.repeatStart && index !== repeatStart))) {
      repeatStart = index;
      pass = 1;
    }
    wentBack = false;
    if (measure?.ending && measure.ending < pass) continue;
    order.push(index);
    if (measure?.repeatEnd && !repeated.has(index)) {
      repeated.add(index);
      pass += 1;
      wentBack = true;
      index = repeatStart - 1;
    }
  }
  return order;
}

export function buildPlaybackTimeline(
  sheet: Sheet,
  options: { startMeasure?: number; endMeasure?: number; staffIds?: string[] } = {},
): PlaybackTimeline {
  const capacity = getMeasureCapacity(sheet.timeSignature);
  const lastContent = Math.max(0, contentMeasureCount(sheet) - 1);
  const end = Math.min(options.endMeasure ?? lastContent, (sheet.staves[0]?.measures.length ?? 1) - 1);
  const written = (sheet.staves[0]?.measures ?? []).slice(0, end + 1);
  let order = measurePlayOrder(written);
  const start = Math.max(0, Math.min(options.startMeasure ?? 0, end));
  const startAt = order.indexOf(start);
  if (startAt > 0) order = order.slice(startAt);

  // Where each bar starts in the order played (a pickup bar is shorter).
  const starts: number[] = [];
  let totalBeats = 0;
  for (const measureIndex of order) {
    starts.push(totalBeats);
    totalBeats += measureLength(sheet, measureIndex);
  }

  const staffFilter = options.staffIds ? new Set(options.staffIds) : null;
  const notes: TimelineNote[] = [];

  for (const staff of sheet.staves) {
    if (staffFilter && !staffFilter.has(staff.id)) continue;
    for (const voice of [1, 2] as const) {
      // Tie chains in written order: source note id → continuation notes.
      const tieChains = buildTieChains(sheet, staff.measures, voice);
      const continuation = new Set([...tieChains.values()].flat().map(entry => entry.id));
      const sounds = soundOf(staff, voice);
      order.forEach((measureIndex, position) => {
        const measureStart = starts[position];
        let beat = 0;
        for (const group of chordGroups(voiceNotes(staff.measures[measureIndex], voice))) {
          const root = group[0];
          const length = noteDurationBeats(root);
          if (!root.isRest) {
            for (const note of group) {
              if (continuation.has(note.id) && !(position === 0 && beat === 0)) continue;
              const chain = tieChains.get(note.id) ?? [];
              notes.push({
                noteId: note.id,
                staffId: staff.id,
                voice,
                midi: midiOf(note, sheet.keySignature),
                beat: measureStart + beat,
                beats: length + chain.reduce((sum, entry) => sum + entry.beats, 0),
                ...sounds.get(root.id),
              });
            }
          }
          beat += length;
        }
      });
    }
  }

  notes.sort((a, b) => a.beat - b.beat || a.midi - b.midi);

  // Highlight frames: one at every onset (rests too) in any staff. Each written note is lit for its
  // own length, however the other parts move; in a tie the light passes to the next written note.
  const onsets = new Set<number>();
  const spans: Array<{ noteId: string; beat: number; end: number }> = [];
  for (const staff of sheet.staves) {
    if (staffFilter && !staffFilter.has(staff.id)) continue;
    for (const voice of [1, 2] as const) {
      order.forEach((measureIndex, position) => {
        let beat = starts[position];
        for (const group of chordGroups(voiceNotes(staff.measures[measureIndex], voice))) {
          const end = beat + noteDurationBeats(group[0]);
          onsets.add(round(beat));
          if (!group[0].isRest) for (const note of group) spans.push({ noteId: note.id, beat, end });
          beat = end;
        }
      });
    }
  }
  const frames = [...onsets].sort((a, b) => a - b).map(frameBeat => ({
    beat: frameBeat,
    noteIds: spans.filter(span => span.beat <= frameBeat + 1e-4 && span.end > frameBeat + 1e-4).map(span => span.noteId),
    measureIndex: order[positionAt(starts, frameBeat)] ?? 0,
  }));

  const click = countedBeatLength(sheet.timeSignature);
  const beats: TimelineBeat[] = [];
  // Clicks keep counting the bar's beats: a pickup's clicks are the last beats of a bar.
  const offset = sheet.timeSignature && order[0] === 0 ? capacity - measureLength(sheet, 0) : 0;
  if (!sheet.timeSignature) {
    // Bars of any length: every bar is counted from its own start.
    starts.forEach((barStart, position) => {
      const barEnd = starts[position + 1] ?? totalBeats;
      for (let beat = barStart; beat < barEnd - 1e-6; beat += click) beats.push({ beat, accent: beat === barStart });
    });
  } else for (let beat = 0; beat < totalBeats - 1e-6; beat += click) {
    const inBar = (beat + offset) % capacity;
    beats.push({ beat, accent: Math.abs(inBar) < 1e-6 || Math.abs(inBar - capacity) < 1e-6 });
  }

  return { notes, frames, beats, totalBeats, barOffset: offset, barStarts: starts };
}

/** Index of the bar (in play order) that contains `beat`. */
function positionAt(starts: number[], beat: number): number {
  let position = 0;
  while (position + 1 < starts.length && starts[position + 1] <= beat + 1e-9) position += 1;
  return position;
}

function buildTieChains(sheet: Sheet, measures: Measure[], voice: Voice): Map<string, Array<{ id: string; beats: number }>> {
  const sequence: Note[][] = measures.flatMap(measure => chordGroups(voiceNotes(measure, voice)));
  const chains = new Map<string, Array<{ id: string; beats: number }>>();
  for (let index = 0; index < sequence.length; index++) {
    for (const note of sequence[index]) {
      if (note.isRest || !note.tie) continue;
      const chain: Array<{ id: string; beats: number }> = [];
      let current = note;
      let cursor = index;
      while (current.tie && cursor + 1 < sequence.length) {
        const target = tieLandsOn(current, sequence[cursor + 1], sheet.keySignature)[0];
        if (!target) break;
        chain.push({ id: target.id, beats: noteDurationBeats(target) });
        current = target;
        cursor += 1;
      }
      if (chain.length) chains.set(note.id, chain);
    }
  }
  // Only chain heads start a sound: drop chains that begin inside another chain.
  const inner = new Set([...chains.values()].flat().map(entry => entry.id));
  for (const id of [...chains.keys()]) if (inner.has(id)) chains.delete(id);
  return chains;
}

function round(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/** How long a note sounds: a little shorter than written, so repeated notes are heard. */
export function gate(durationSec: number): number {
  if (durationSec <= 0.08) return durationSec * 0.9;
  return Math.max(0.03, durationSec - Math.min(0.035, durationSec * 0.08));
}

/** Accent: the first beat of a bar loudest, other beats a little, offbeats least. */
export function velocity(beat: number, timeSignature: TimeSignature): number {
  const capacity = getMeasureCapacity(timeSignature);
  const inMeasure = timeSignature ? ((beat % capacity) + capacity) % capacity : beat;
  if (inMeasure < 0.001) return 0.84;
  return Math.abs(inMeasure - Math.round(inMeasure)) < 0.001 ? 0.76 : 0.68;
}

/** A timeline's notes as sounds in seconds (as live playback plays them), with their part. */
export function timelineSounds(
  timeline: PlaybackTimeline,
  timeSignature: TimeSignature,
  secPerBeat: number,
): Array<{ staffId: string; voice: Voice; midi: number; time: number; duration: number; velocity: number }> {
  return timeline.notes.map(note => ({
    staffId: note.staffId,
    voice: note.voice,
    midi: note.midi,
    time: note.beat * secPerBeat,
    duration: gate(note.beats * secPerBeat) * (note.held ?? 1),
    velocity: Math.min(1, (note.loudness ?? 1) * velocity(timeSignature ? note.beat + timeline.barOffset : note.beat - (timeline.barStarts[positionAt(timeline.barStarts, note.beat)] ?? 0), timeSignature)),
  }));
}


/** A sound of the timeline in seconds from the start of a round, with its part. */
export type TimedSound = ReturnType<typeof timelineSounds>[number];

/**
 * Books a timeline's sounds on the audio clock, round after round when looping. Each
 * round starts exactly where the last one ends: the next round is booked as soon as its
 * start comes within the look-ahead, not after the previous one has finished.
 */
export function createRoundScheduler(timeline: PlaybackTimeline, timeSignature: TimeSignature, secPerBeat: number, start: number, loop: boolean) {
  const sounds = timelineSounds(timeline, timeSignature, secPerBeat);
  const clicks = timeline.beats.map(beat => ({ time: beat.beat * secPerBeat, accent: beat.accent }));
  const roundSec = timeline.totalBeats * secPerBeat;
  const roundStarts = [start];
  let nextSound = 0;
  let nextClick = 0;

  return {
    /** Sounds and metronome clicks due before `horizon` that are not booked yet, with their clock time. */
    book(horizon: number): { sounds: Array<TimedSound & { at: number }>; clicks: Array<{ at: number; accent: boolean }> } {
      const out = { sounds: [] as Array<TimedSound & { at: number }>, clicks: [] as Array<{ at: number; accent: boolean }> };
      for (;;) {
        const roundStart = roundStarts[roundStarts.length - 1];
        while (nextSound < sounds.length && roundStart + sounds[nextSound].time <= horizon) {
          out.sounds.push({ ...sounds[nextSound], at: roundStart + sounds[nextSound].time });
          nextSound += 1;
        }
        while (nextClick < clicks.length && roundStart + clicks[nextClick].time <= horizon) {
          out.clicks.push({ at: roundStart + clicks[nextClick].time, accent: clicks[nextClick].accent });
          nextClick += 1;
        }
        const roundEnd = roundStart + roundSec;
        if (!loop || nextSound < sounds.length || nextClick < clicks.length || roundEnd > horizon || roundSec <= 0) return out;
        roundStarts.push(roundEnd);
        nextSound = 0;
        nextClick = 0;
      }
    },
    /** Where playback is at clock time `now`: the round and the beat within it. */
    position(now: number): { round: number; beat: number } {
      let round = 0;
      while (round + 1 < roundStarts.length && roundStarts[round + 1] <= now) round += 1;
      return { round, beat: (now - roundStarts[round]) / secPerBeat };
    },
    /** Whether a playback without repeat has played everything by `now`. */
    finished(now: number): boolean {
      return !loop && nextSound >= sounds.length && now >= roundStarts[0] + roundSec;
    },
  };
}
