/**
 * From a melody that was heard (melody-from-audio: notes in seconds, a tempo, a time, the beats)
 * to a score: one soprano staff, on eighths, or on sixteenths when the tune has them. Pure: the same
 * recording is counted again when the user picks another key, time or tempo.
 */
import { clockOf, type Heard } from 'melody-from-audio';
import { genId, midiToNoteInKey, type Measure, type Note, type Sheet } from '$lib/music';
import { splitRest } from '$lib/notation';
import { clampTempo } from '$lib/score';

/** The times a melody can be counted in; the beat that is heard is their quarter. */
export const MELODY_TIMES: Array<[number, number]> = [[4, 4], [3, 4], [2, 4]];

export interface MelodyChoices {
  title: string;
  /** What the user picked instead of what was heard. */
  keySignature?: number;
  timeSignature?: [number, number];
  /** The heard tempo, or half or twice that. */
  tempo?: number;
  /** Beats before the first bar line, 0 for none; without beats that were heard nobody else can know. */
  pickup?: number;
}

export interface MelodyScore {
  sheet: Sheet;
  bars: number;
  /** How many octaves higher than it was sung the melody is written (lower: below 0). */
  octaves: number;
}

/** A note on the grid, in quarter beats; `held` is its length as it was sung. */
interface Placed {
  midi: number;
  at: number;
  beats: number;
  held: number;
}

/** The upbeats a user can choose, in beats: shorter than the bar. */
export const upbeats = ([beats, unit]: [number, number]): number[] =>
  Array.from({ length: (beats / unit) * 8 - 1 }, (_, index) => (index + 1) / 2);

/** The same upbeat when the beats are counted `factor` times as fast; null when none like it can be chosen. */
export function upbeatAt(pickup: number, factor: number, time: [number, number]): number | null {
  const beats = pickup * factor;
  return beats === 0 || upbeats(time).includes(beats) ? beats : null;
}

/** Faster than this the beat is doubted, and this share of the notes may still be shorter than it. */
const DOUBTED_TEMPO = 150;
const FEW_SHORT = 0.1;

/**
 * The tempo and the time to count a tune in. Of an even hum the beats are often heard twice as fast
 * as they are sung: a fast beat that hardly a note is shorter than is taken for half of one.
 */
export function heardCount({ notes, tempo, meter, beats }: Heard): { tempo: number; time: [number, number] } {
  const time = meter ? (meter.split('/').map(Number) as [number, number]) : null;
  const short = notes.filter(note => ((note.end - note.start) * tempo) / 60 < 0.75).length;
  if (!beats || tempo <= DOUBTED_TEMPO || time?.[0] === 3 || short > notes.length * FEW_SHORT) return { tempo, time: time ?? [4, 4] };
  return { tempo: tempo / 2, time: meter === '4/4' ? [2, 4] : [4, 4] };
}

export function scoreFromMelody(heard: Heard, choices: MelodyChoices): MelodyScore {
  const count = heardCount(heard);
  const timeSignature = choices.timeSignature ?? count.time;
  const tempo = choices.tempo ?? count.tempo;
  const bar = (timeSignature[0] / timeSignature[1]) * 4;
  const octaves = octavesToSoprano(heard.notes.map(note => note.pitch));
  const placed = place(heard, tempo, bar);
  const keySignature = choices.keySignature ?? findKey(placed);

  // Whole bars of silence before the tune are not part of it.
  const lead = choices.pickup === undefined ? placed[0].at - Math.floor(placed[0].at / bar) * bar : (bar - choices.pickup) % bar;
  // Beginning late in a bar is a pickup; beginning a little after its line is a rest.
  const pickup = choices.pickup ?? (lead >= bar / 2 ? bar - lead : 0);
  const shift = placed[0].at - (pickup ? 0 : lead);
  // A last note held a little over the bar line is no reason for another bar.
  const last = placed[placed.length - 1];
  const over = (last.at + last.beats - shift - pickup) % bar;
  if (over > 0 && over <= LAST_OVER && last.beats - over >= 1) last.beats -= over;
  const writer = barWriter(bar, pickup);
  for (const note of placed) {
    writer.rest(note.at - shift);
    const { name, accidental, octave } = midiToNoteInKey(note.midi + octaves * 12, keySignature);
    writer.note({ noteName: name, accidental, octave }, note.beats);
  }
  const measures = writer.end();
  return {
    sheet: {
      id: genId(),
      title: choices.title,
      timeSignature,
      keySignature,
      tempo: clampTempo(Math.round(tempo)),
      ...(pickup ? { pickup } : {}),
      staves: [{ id: genId(), clef: 'treble', choirVoice: 'soprano', measures }],
    },
    bars: measures.length,
    octaves,
  };
}

// ─────────────────────────────────────────────────────────── time

const EIGHTH = 0.5;
const SIXTEENTH = 0.25;
/** Sung shorter than this (in beats), a note is a slide into its neighbour or an ornament. */
const SHORTEST = 0.2;
/** This many notes may fall together on the eighths before the whole tune is written on sixteenths. */
const FEW = 1;
/** A silence of at least this many beats is a rest; a shorter one is a breath. */
const REST = 1;
/** The last note may be held this much over its bar line, in beats, before it is written so. */
const LAST_OVER = 0.5;

function place({ notes, beats }: Heard, tempo: number, bar: number): Placed[] {
  const clock = clockOf(notes, { tempo, beats, bar });
  const sung = notes.map(note => ({ midi: note.pitch, at: clock(note.start), held: clock(note.end) - clock(note.start) }));
  const on = (grid: number) => sung.map(note => ({ ...note, at: Math.round(note.at / grid) * grid }));

  const eighths = on(EIGHTH);
  const meets = (index: number) => index > 0 && index < sung.length && eighths[index].at <= eighths[index - 1].at && Math.min(sung[index].held, sung[index - 1].held) >= SHORTEST;
  const together = eighths.filter((_, index) => meets(index));
  const grid = together.length > FEW ? SIXTEENTH : EIGHTH;

  const sixteenths = on(SIXTEENTH);
  // The few that fall together step apart by a sixteenth; the first note stays, as the bars are counted from it.
  const apart = eighths.map((note, index) => {
    if (meets(1) && index < 2) return { ...note, at: note.at + index * SIXTEENTH };
    return meets(index) || meets(index + 1) ? sixteenths[index] : note;
  });

  const placed: Placed[] = [];
  for (const note of grid === EIGHTH ? apart : sixteenths) {
    const last = placed[placed.length - 1];
    // People let go a little early: a length is rounded up rather than down.
    const next = { ...note, beats: Math.max(grid, Math.round(note.held / grid + 0.35) * grid) };
    if (!last || next.at > last.at) placed.push(next);
    else if (next.held > last.held) placed[placed.length - 1] = { ...next, at: last.at };
  }
  // A note lasts until the next one, unless there is a real silence between them.
  for (let index = 0; index + 1 < placed.length; index++) {
    const room = placed[index + 1].at - placed[index].at;
    if (room - placed[index].beats < REST) placed[index].beats = room;
  }
  return placed;
}

/** Writes one voice bar by bar: a note over a bar line becomes tied ones, an all-silent bar stays empty. */
function barWriter(bar: number, pickup: number) {
  const measures: Measure[] = [];
  let at = 0;
  let current: Note[] = [];
  let room = pickup || bar;

  const add = (beats: number, note: (last: boolean) => Partial<Note>) => {
    for (let left = beats; left > 1e-6;) {
      const taken = Math.min(left, room);
      left -= taken;
      const parts = splitRest(taken);
      parts.forEach((part, index) => current.push({
        id: genId(), noteName: 'B', accidental: '', octave: 4, isRest: true, ...part, ...note(left < 1e-6 && index === parts.length - 1),
      }));
      at += taken;
      room -= taken;
      if (room < 1e-6) {
        measures.push({ id: genId(), notes: current.every(entry => entry.isRest) ? [] : current });
        current = [];
        room = bar;
      }
    }
  };
  return {
    /** Silence up to this beat. */
    rest: (until: number) => add(until - at, () => ({})),
    note: (pitch: Pick<Note, 'noteName' | 'accidental' | 'octave'>, beats: number) => add(beats, last => ({ ...pitch, isRest: false, ...(last ? {} : { tie: true }) })),
    end: () => {
      if (current.length) add(room, () => ({}));
      return measures;
    },
  };
}

// ─────────────────────────────────────────────────────────── pitch

/** Where the middle of a soprano's tune lies, and how far from it a tune may lie as it is. */
const SOPRANO_MIDDLE = 71;
const SOPRANO_REACH = 9;

function octavesToSoprano(pitches: number[]): number {
  const sorted = [...pitches].sort((a, b) => a - b);
  const off = SOPRANO_MIDDLE - sorted[Math.floor(sorted.length / 2)];
  return Math.abs(off) <= SOPRANO_REACH ? 0 : Math.round(off / 12) || 0;
}

const MAJOR = [0, 2, 4, 5, 7, 9, 11];
/** What a strange note costs, by how long it is; the raised sixth and seventh of a minor tune cost less. */
const RAISED_COST = 0.6;
/**
 * What it is worth that the tune ends on the first note of the key, as a share of all its beats:
 * enough to choose between keys that fit alike, too little to outweigh a note that does not.
 */
const HOME_MAJOR = 0.04;
const HOME_MINOR = 0.025;

/** The key signature that fits the notes best; of several that do, the one the tune comes to rest in. */
export function findKey(notes: Array<{ midi: number; beats: number }>): number {
  const total = notes.reduce((sum, note) => sum + note.beats, 0) || 1;
  const last = notes[notes.length - 1];
  let best = 0;
  let bestScore = -Infinity;
  // The simplest signature first: a later one has to fit better.
  for (const fifths of [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6]) {
    const tonic = (((fifths * 7) % 12) + 12) % 12;
    const degree = (midi: number) => (((midi - tonic) % 12) + 12) % 12;
    for (const mode of ['major', 'minor'] as const) {
      const cost = notes.reduce((sum, note) => {
        const step = degree(note.midi);
        if (MAJOR.includes(step)) return sum;
        return sum + note.beats * (mode === 'minor' && (step === 6 || step === 8) ? RAISED_COST : 1);
      }, 0) / total;
      const home = last && degree(last.midi) === (mode === 'major' ? 0 : 9) ? (mode === 'major' ? HOME_MAJOR : HOME_MINOR) : 0;
      if (home - cost > bestScore + 1e-9) [best, bestScore] = [fifths, home - cost];
    }
  }
  return best;
}
