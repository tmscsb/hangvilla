import { getMeasureCapacity, noteDurationBeats, noteToMidiInKey, type Measure, type Note, type Sheet } from '$lib/music';
import { chordGroups, voiceNotes, type Voice } from '$lib/editor';

export interface TimelineNote {
  noteId: string;
  staffId: string;
  voice: Voice;
  midi: number;
  /** Start and length in quarter-note beats from the start of playback. */
  beat: number;
  beats: number;
  /** Notes highlighted while this event sounds (tie continuations included). */
  highlightIds: string[];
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
}

/** Written measure order with simple repeats (each repeat played twice). */
export function measurePlayOrder(measures: Array<Pick<Measure, 'repeatStart' | 'repeatEnd'>>): number[] {
  const order: number[] = [];
  const repeated = new Set<number>();
  let repeatStart = 0;
  for (let index = 0; index < measures.length; index++) {
    order.push(index);
    if (measures[index]?.repeatStart) repeatStart = index;
    if (measures[index]?.repeatEnd && !repeated.has(index)) {
      repeated.add(index);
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
  const lastContent = Math.max(0, ...sheet.staves.map(staff => {
    let last = -1;
    staff.measures.forEach((measure, index) => { if (measure.notes.length) last = index; });
    return last;
  }));
  const end = Math.min(options.endMeasure ?? lastContent, (sheet.staves[0]?.measures.length ?? 1) - 1);
  const written = (sheet.staves[0]?.measures ?? []).slice(0, end + 1);
  let order = measurePlayOrder(written);
  const start = Math.max(0, Math.min(options.startMeasure ?? 0, end));
  const startAt = order.indexOf(start);
  if (startAt > 0) order = order.slice(startAt);

  const staffFilter = options.staffIds ? new Set(options.staffIds) : null;
  const notes: TimelineNote[] = [];

  for (const staff of sheet.staves) {
    if (staffFilter && !staffFilter.has(staff.id)) continue;
    for (const voice of [1, 2] as const) {
      // Tie chains in written order: source note id → continuation notes.
      const tieChains = buildTieChains(sheet, staff.measures, voice);
      const continuation = new Set([...tieChains.values()].flat().map(entry => entry.id));
      order.forEach((measureIndex, position) => {
        const measureStart = position * capacity;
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
                midi: noteToMidiInKey(note.noteName, note.accidental, note.octave, sheet.keySignature),
                beat: measureStart + beat,
                beats: length + chain.reduce((sum, entry) => sum + entry.beats, 0),
                highlightIds: [note.id, ...chain.map(entry => entry.id)],
              });
            }
          }
          beat += length;
        }
      });
    }
  }

  notes.sort((a, b) => a.beat - b.beat || a.midi - b.midi);
  const totalBeats = order.length * capacity;

  // Highlight frames: every onset of any note (including tie continuations) in any staff.
  const onsets = new Map<number, Set<string>>();
  for (const staff of sheet.staves) {
    if (staffFilter && !staffFilter.has(staff.id)) continue;
    for (const voice of [1, 2] as const) {
      order.forEach((measureIndex, position) => {
        let beat = 0;
        for (const group of chordGroups(voiceNotes(staff.measures[measureIndex], voice))) {
          const key = round(position * capacity + beat);
          const set = onsets.get(key) ?? new Set<string>();
          if (!group[0].isRest) group.forEach(note => set.add(note.id));
          onsets.set(key, set);
          beat += noteDurationBeats(group[0]);
        }
      });
    }
  }
  const frameBeats = [...onsets.keys()].sort((a, b) => a - b);
  const frames = frameBeats.map(frameBeat => {
    const sounding = notes
      .filter(note => note.beat <= frameBeat + 1e-6 && note.beat + note.beats > frameBeat + 1e-6)
      .flatMap(note => {
        // Show only the currently sounding written note of a tie chain.
        const onsetIds = onsets.get(frameBeat)!;
        const current = note.highlightIds.filter(id => onsetIds.has(id));
        return current.length ? current : [];
      });
    return {
      beat: frameBeat,
      noteIds: [...new Set([...sounding, ...onsets.get(frameBeat)!])],
      measureIndex: order[Math.min(order.length - 1, Math.floor(frameBeat / capacity + 1e-9))] ?? 0,
    };
  });

  const beatUnit = 4 / sheet.timeSignature[1];
  const compound = sheet.timeSignature[1] === 8 && sheet.timeSignature[0] % 3 === 0 && sheet.timeSignature[0] > 3;
  const click = compound ? beatUnit * 3 : beatUnit;
  const beats: TimelineBeat[] = [];
  for (let beat = 0; beat < totalBeats - 1e-6; beat += click) {
    beats.push({ beat, accent: Math.abs(beat % capacity) < 1e-6 });
  }

  return { notes, frames, beats, totalBeats };
}

function buildTieChains(sheet: Sheet, measures: Measure[], voice: Voice): Map<string, Array<{ id: string; beats: number }>> {
  const sequence: Note[][] = measures.flatMap(measure => chordGroups(voiceNotes(measure, voice)));
  const chains = new Map<string, Array<{ id: string; beats: number }>>();
  const midiOf = (note: Note) => noteToMidiInKey(note.noteName, note.accidental, note.octave, sheet.keySignature);
  for (let index = 0; index < sequence.length; index++) {
    for (const note of sequence[index]) {
      if (note.isRest || !note.tie) continue;
      const chain: Array<{ id: string; beats: number }> = [];
      let current = note;
      let cursor = index;
      while (current.tie && cursor + 1 < sequence.length) {
        const target = sequence[cursor + 1].find(candidate => !candidate.isRest && midiOf(candidate) === midiOf(current));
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
