export type NoteName = 'C' | 'D' | 'E' | 'F' | 'G' | 'A' | 'B';
export type Accidental = '#' | 'b' | '';
export type Duration = '1' | '2' | '4' | '8' | '16';
export type Clef = 'treble' | 'bass';

export interface Note {
  id: string;
  noteName: NoteName;
  accidental: Accidental;
  octave: number;
  duration: Duration;
  dotted: boolean;
  isRest: boolean;
}

export interface Measure {
  id: string;
  notes: Note[];
  repeatStart?: boolean;
  repeatEnd?: boolean;
}

export interface Staff {
  id: string;
  clef: Clef;
  measures: Measure[];
  groupId?: string;
}

export interface Sheet {
  id: string;
  title: string;
  timeSignature: [number, number];
  keySignature: number;
  tempo: number;
  staves: Staff[];
}

const NOTE_ORDER: NoteName[] = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];

const NOTE_SEMITONES: Record<NoteName, number> = {
  C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11
};

const MIDI_NOTE_MAP: [NoteName, Accidental][] = [
  ['C', ''], ['C', '#'], ['D', ''], ['D', '#'], ['E', ''],
  ['F', ''], ['F', '#'], ['G', ''], ['G', '#'], ['A', ''], ['A', '#'], ['B', '']
];

export function genId(): string {
  return Math.random().toString(36).slice(2, 9) + Date.now().toString(36);
}

export function noteToMidi(name: NoteName, accidental: Accidental, octave: number): number {
  const base = NOTE_SEMITONES[name];
  const acc = accidental === '#' ? 1 : accidental === 'b' ? -1 : 0;
  return (octave + 1) * 12 + base + acc;
}

export function midiToNote(midi: number): { name: NoteName; accidental: Accidental; octave: number } {
  const octave = Math.floor(midi / 12) - 1;
  const semitone = ((midi % 12) + 12) % 12;
  const [name, accidental] = MIDI_NOTE_MAP[semitone];
  return { name, accidental, octave };
}

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function noteToStaffStep(name: NoteName, octave: number, clef: Clef): number {
  const idx = NOTE_ORDER.indexOf(name);
  const diatonic = octave * 7 + idx;
  // treble: E4 = 4*7+2 = 30 = step 0 (bottom line)
  // bass:   G2 = 2*7+4 = 18 = step 0 (bottom line)
  const ref = clef === 'treble' ? 30 : 18;
  return diatonic - ref;
}

export function durationToBeats(duration: Duration, dotted: boolean): number {
  const beats: Record<Duration, number> = { '1': 4, '2': 2, '4': 1, '8': 0.5, '16': 0.25 };
  return dotted ? beats[duration] * 1.5 : beats[duration];
}

export function getMeasureCapacity(ts: [number, number]): number {
  return (ts[0] / ts[1]) * 4;
}

export function durationLabel(d: Duration): string {
  return { '1': 'Whole', '2': 'Half', '4': 'Quarter', '8': 'Eighth', '16': '16th' }[d];
}

export function createEmptyMeasure(): Measure {
  return { id: genId(), notes: [] };
}

export function createEmptyStaff(clef: Clef = 'treble'): Staff {
  return { id: genId(), clef, measures: [createEmptyMeasure()] };
}

export function createNewSheet(title = 'Untitled'): Sheet {
  return {
    id: genId(),
    title,
    timeSignature: [4, 4],
    keySignature: 0,
    tempo: 120,
    staves: [createEmptyStaff('treble')],
  };
}

export const TIME_SIGNATURES: [number, number][] = [
  [4, 4], [3, 4], [2, 4], [2, 2],
  [6, 8], [9, 8], [12, 8], [3, 8],
];

export const KEY_SIGNATURES = [
  { value: -7, label: 'Cb — 7♭' },
  { value: -6, label: 'Gb — 6♭' },
  { value: -5, label: 'Db — 5♭' },
  { value: -4, label: 'Ab — 4♭' },
  { value: -3, label: 'Eb — 3♭' },
  { value: -2, label: 'Bb — 2♭' },
  { value: -1, label: 'F — 1♭' },
  { value: 0, label: 'C — ♮' },
  { value: 1, label: 'G — 1♯' },
  { value: 2, label: 'D — 2♯' },
  { value: 3, label: 'A — 3♯' },
  { value: 4, label: 'E — 4♯' },
  { value: 5, label: 'B — 5♯' },
  { value: 6, label: 'F# — 6♯' },
  { value: 7, label: 'C# — 7♯' },
];

// Piano key layout helpers
export interface PianoKey {
  midi: number;
  name: NoteName;
  accidental: Accidental;
  octave: number;
  isBlack: boolean;
  whiteIndex: number; // index among white keys
}

export function buildKeyboard(startOctave = 2, endOctave = 7): PianoKey[] {
  const keys: PianoKey[] = [];
  let whiteIndex = 0;
  for (let oct = startOctave; oct <= endOctave; oct++) {
    for (let ni = 0; ni < NOTE_ORDER.length; ni++) {
      const name = NOTE_ORDER[ni];
      const midi = noteToMidi(name, '', oct);
      keys.push({ midi, name, accidental: '', octave: oct, isBlack: false, whiteIndex: whiteIndex++ });
      // Add black key after C, D, F, G, A (not E, B)
      if (name !== 'E' && name !== 'B') {
        const bmidi = midi + 1;
        const bn = midiToNote(bmidi);
        keys.push({ midi: bmidi, name: bn.name, accidental: bn.accidental, octave: bn.octave, isBlack: true, whiteIndex: whiteIndex - 1 });
      }
    }
  }
  // Add final C
  const lastMidi = noteToMidi('C', '', endOctave + 1);
  keys.push({ midi: lastMidi, name: 'C', accidental: '', octave: endOctave + 1, isBlack: false, whiteIndex: whiteIndex });
  return keys;
}

export function noteLabelFull(n: Note): string {
  return `${n.noteName}${n.accidental}${n.octave}`;
}
