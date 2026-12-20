export type NoteName = 'C' | 'D' | 'E' | 'F' | 'G' | 'A' | 'B';
export type Accidental = '#' | 'b' | 'n' | '';
export type Duration = '1' | '2' | '4' | '8' | '16';
/** `treble8` is the octave-transposing G clef used for tenor parts (sounds an octave lower). */
export type Clef = 'treble' | 'treble8' | 'bass';
export type ChoirVoice = 'soprano' | 'alto' | 'tenor' | 'bass';

export interface Note {
  id: string;
  noteName: NoteName;
  accidental: Accidental;
  octave: number;
  duration: Duration;
  dotted: boolean;
  isRest: boolean;
  chord?: boolean;
  voice?: 1 | 2;
  /** Tied to the following note of the same pitch in the same voice. */
  tie?: boolean;
  /** Part of a triplet (three in the time of two). */
  triplet?: boolean;
  /** Lyric syllable; a trailing '-' joins it to the next syllable. Stored on the chord root. */
  lyric?: string;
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
  /** Optional custom label; defaults to the choir voice name. */
  name?: string;
  choirVoice?: ChoirVoice;
  /** Choir role carried by the second notation voice after two staves are merged. */
  voice2ChoirVoice?: ChoirVoice;
  voice2Clef?: Clef;
}

export interface Sheet {
  id: string;
  title: string;
  timeSignature: [number, number];
  keySignature: number;
  tempo: number;
  staves: Staff[];
}

export const BEAT_EPS = 1e-6;

export const CHOIR_VOICES: ChoirVoice[] = ['soprano', 'alto', 'tenor', 'bass'];

export const CHOIR_VOICE_LABELS: Record<ChoirVoice, string> = {
  soprano: 'Soprano',
  alto: 'Alto',
  tenor: 'Tenor',
  bass: 'Bass',
};

export function inferredChoirVoice(staffIndex: number): ChoirVoice | undefined {
  return CHOIR_VOICES[staffIndex];
}

export function choirVoiceClef(voice: ChoirVoice): Clef {
  if (voice === 'bass') return 'bass';
  if (voice === 'tenor') return 'treble8';
  return 'treble';
}

export const CLEF_LABELS: Record<Clef, string> = {
  treble: 'Treble',
  treble8: 'Treble 8vb (tenor)',
  bass: 'Bass',
};

export function staffLabel(staff: Pick<Staff, 'name' | 'choirVoice'>, index: number): string {
  if (staff.name?.trim()) return staff.name.trim();
  if (staff.choirVoice) return CHOIR_VOICE_LABELS[staff.choirVoice];
  return `Staff ${index + 1}`;
}

export function staffShortLabel(staff: Pick<Staff, 'name' | 'choirVoice'>, index: number): string {
  if (staff.name?.trim()) return staff.name.trim().slice(0, 3);
  if (staff.choirVoice) return CHOIR_VOICE_LABELS[staff.choirVoice][0];
  return String(index + 1);
}

const NOTE_ORDER: NoteName[] = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];

const NOTE_SEMITONES: Record<NoteName, number> = {
  C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11
};

const MIDI_NOTE_MAP: [NoteName, Accidental][] = [
  ['C', ''], ['C', '#'], ['D', ''], ['D', '#'], ['E', ''],
  ['F', ''], ['F', '#'], ['G', ''], ['G', '#'], ['A', ''], ['A', '#'], ['B', '']
];

const SHARP_KEY_ORDER: NoteName[] = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
const FLAT_KEY_ORDER: NoteName[] = ['B', 'E', 'A', 'D', 'G', 'C', 'F'];

export function genId(): string {
  return Math.random().toString(36).slice(2, 9) + Date.now().toString(36);
}

export function noteToMidi(name: NoteName, accidental: Accidental, octave: number): number {
  const base = NOTE_SEMITONES[name];
  const acc = accidental === '#' ? 1 : accidental === 'b' ? -1 : 0;
  return (octave + 1) * 12 + base + acc;
}

export function keySignatureAccidentalFor(name: NoteName, keySignature: number): Accidental {
  const count = Math.min(7, Math.abs(keySignature));
  if (keySignature > 0 && SHARP_KEY_ORDER.slice(0, count).includes(name)) return '#';
  if (keySignature < 0 && FLAT_KEY_ORDER.slice(0, count).includes(name)) return 'b';
  return '';
}

export function normalizeAccidentalForKey(
  name: NoteName,
  accidental: Accidental,
  keySignature: number,
): Accidental {
  const keyAccidental = keySignatureAccidentalFor(name, keySignature);
  if (accidental === keyAccidental) return '';
  if (accidental === 'n' && keyAccidental === '') return '';
  return accidental;
}

export function noteToMidiInKey(
  name: NoteName,
  accidental: Accidental,
  octave: number,
  keySignature: number
): number {
  const effectiveAccidental = accidental === ''
    ? keySignatureAccidentalFor(name, keySignature)
    : accidental === 'n' ? '' : accidental;
  return noteToMidi(name, effectiveAccidental, octave);
}

export function midiToNote(midi: number): { name: NoteName; accidental: Accidental; octave: number } {
  const octave = Math.floor(midi / 12) - 1;
  const semitone = ((midi % 12) + 12) % 12;
  const [name, accidental] = MIDI_NOTE_MAP[semitone];
  return { name, accidental, octave };
}

export function midiToNoteInKey(midi: number, keySignature: number): { name: NoteName; accidental: Accidental; octave: number } {
  const keyCandidates = NOTE_ORDER
    .map(name => noteCandidateForMidi(midi, name, keySignatureAccidentalFor(name, keySignature), keySignature))
    .filter((note): note is { name: NoteName; accidental: Accidental; octave: number } => !!note);
  if (keyCandidates.length > 0) {
    const note = keyCandidates[0];
    return {
      ...note,
      accidental: normalizeAccidentalForKey(note.name, note.accidental, keySignature),
    };
  }

  const accidentalOrder: Accidental[] = ['n', keySignature < 0 ? 'b' : '#', keySignature < 0 ? '#' : 'b'];
  for (const accidental of accidentalOrder) {
    for (const name of NOTE_ORDER) {
      const note = noteCandidateForMidi(midi, name, accidental, keySignature);
      if (note) {
        return {
          ...note,
          accidental: normalizeAccidentalForKey(note.name, note.accidental, keySignature),
        };
      }
    }
  }

  return midiToNote(midi);
}

function noteCandidateForMidi(
  midi: number,
  name: NoteName,
  accidental: Accidental,
  keySignature: number
): { name: NoteName; accidental: Accidental; octave: number } | null {
  const approxOctave = Math.floor(midi / 12) - 1;
  for (let octave = approxOctave - 1; octave <= approxOctave + 1; octave++) {
    if (noteToMidiInKey(name, accidental, octave, keySignature) === midi) {
      return { name, accidental, octave };
    }
  }
  return null;
}

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function noteToStaffStep(name: NoteName, octave: number, clef: Clef): number {
  const idx = NOTE_ORDER.indexOf(name);
  const diatonic = octave * 7 + idx;
  return diatonic - clefBottomLineDiatonic(clef);
}

/**
 * Diatonic index (octave * 7 + letter) of the pitch on the bottom staff line.
 * treble: E4 = 30, treble 8vb: E3 = 23, bass: G2 = 18.
 */
function clefBottomLineDiatonic(clef: Clef): number {
  if (clef === 'bass') return 18;
  if (clef === 'treble8') return 23;
  return 30;
}

export function staffStepToNote(step: number, clef: Clef): { name: NoteName; octave: number } {
  const ref = clefBottomLineDiatonic(clef);
  const diatonic = ref + step;
  const octave = Math.floor(diatonic / 7);
  const index = ((diatonic % 7) + 7) % 7;
  return { name: NOTE_ORDER[index], octave };
}

export function durationToBeats(duration: Duration, dotted: boolean): number {
  const beats: Record<Duration, number> = { '1': 4, '2': 2, '4': 1, '8': 0.5, '16': 0.25 };
  return dotted ? beats[duration] * 1.5 : beats[duration];
}

export function noteDurationBeats(note: Pick<Note, 'duration' | 'dotted'> & { triplet?: boolean }): number {
  const beats = durationToBeats(note.duration, note.dotted);
  return note.triplet ? (beats * 2) / 3 : beats;
}

export function getMeasureCapacity(ts: [number, number]): number {
  return (ts[0] / ts[1]) * 4;
}

export function measureUsedBeats(notes: Array<Pick<Note, 'duration' | 'dotted'> & { chord?: boolean; triplet?: boolean }>): number {
  return notes.reduce((sum, note) => {
    if (note.chord) return sum;
    return sum + noteDurationBeats(note);
  }, 0);
}

export function measureUsedBeatsForVoice(notes: Note[], voice: 1 | 2): number {
  return notes.reduce((sum, note) => {
    const noteVoice = note.voice ?? 1;
    if (noteVoice !== voice) return sum;
    if (note.chord) return sum;
    return sum + noteDurationBeats(note);
  }, 0);
}

export function getBeatUnit(ts: [number, number]): number {
  return 4 / ts[1];
}

export function getBeamGroupBeats(ts: [number, number]): number {
  const [num, den] = ts;
  const beat = getBeatUnit(ts);
  if (den === 8 && num > 3 && num % 3 === 0) return beat * 3;
  return beat;
}

export function fitsInMeasure(
  notes: Note[],
  ts: [number, number],
  note: Pick<Note, 'duration' | 'dotted'>,
  replaceNoteId?: string
): boolean {
  const cap = getMeasureCapacity(ts);
  const need = noteDurationBeats(note);
  if (need > cap + BEAT_EPS) return false;
  const used = notes.reduce((sum, n) => {
    if (n.id === replaceNoteId) return sum;
    if (n.chord) return sum;
    return sum + noteDurationBeats(n);
  }, 0);
  return used + need <= cap + BEAT_EPS;
}

export function getNoteOnsetBeats(notes: Note[], index: number): number {
  const targetIndex = notes[index]?.chord ? getChordRootIndex(notes, index) : index;
  let beats = 0;
  for (let i = 0; i < targetIndex; i++) {
    if (!notes[i].chord) beats += noteDurationBeats(notes[i]);
  }
  return beats;
}

export function getNoteOnsetBeatsForVoice(notes: Note[], index: number, voice: 1 | 2): number {
  const targetIndex = notes[index]?.chord ? getChordRootIndex(notes, index) : index;
  let beats = 0;
  for (let i = 0; i < targetIndex; i++) {
    if (!notes[i].chord && (notes[i].voice ?? 1) === voice) beats += noteDurationBeats(notes[i]);
  }
  return beats;
}

export function getChordRootIndex(notes: Note[], index: number): number {
  let i = Math.max(0, Math.min(index, notes.length - 1));
  while (i > 0 && notes[i].chord) i--;
  return i;
}

export function getChordRange(notes: Note[], index: number): { start: number; end: number } {
  const start = getChordRootIndex(notes, index);
  let end = start;
  while (end + 1 < notes.length && notes[end + 1].chord) end++;
  return { start, end };
}

export function normalizeChordFlags(notes: Note[]): Note[] {
  return notes.map((note, index) => {
    if (index === 0 || !note.chord) return { ...note, chord: undefined };
    const prev = notes[index - 1];
    if (prev.isRest || note.isRest) return { ...note, chord: undefined };
    if ((prev.voice ?? 1) !== (note.voice ?? 1)) return { ...note, chord: undefined };
    return note;
  });
}

type ReflowGroup = {
  onset: number;
  duration: number;
  notes: Note[];
};

function voiceGroups(notes: Note[], voice: 1 | 2): ReflowGroup[] {
  const voiceNotes = notes.filter(note => (note.voice ?? 1) === voice);
  const groups: ReflowGroup[] = [];

  for (let index = 0; index < voiceNotes.length; index++) {
    const root = voiceNotes[index];
    if (!root || root.chord) continue;

    const group = [root];
    while (voiceNotes[index + 1]?.chord) {
      group.push(voiceNotes[index + 1]);
      index++;
    }
    groups.push({ onset: 0, duration: noteDurationBeats(root), notes: group });
  }

  return groups;
}

/**
 * Greedy measure packing: items fill a measure in order; an item that would
 * overflow starts the next measure. An item longer than a measure gets a
 * measure of its own. This is the one packing rule for reflow and imports.
 */
export function packIntoMeasures<T>(items: T[], beatsOf: (item: T) => number, capacity: number): T[][] {
  const packed: T[][] = [];
  let current: T[] = [];
  let used = 0;
  for (const item of items) {
    const beats = beatsOf(item);
    if (current.length > 0 && used + beats > capacity + BEAT_EPS) {
      packed.push(current);
      current = [];
      used = 0;
    }
    current.push(item);
    used += beats;
  }
  if (current.length > 0) packed.push(current);
  return packed;
}

function packReflowGroups(groups: ReflowGroup[], capacity: number): ReflowGroup[][] {
  return packIntoMeasures(groups, group => group.duration, capacity).map(measure => {
    let onset = 0;
    return measure.map(group => {
      const placed = { ...group, onset };
      onset += group.duration;
      return placed;
    });
  });
}

export function reflowMeasuresForTimeSignature(
  measures: Measure[],
  timeSignature: [number, number],
): Measure[] {
  const capacity = getMeasureCapacity(timeSignature);
  const voice1 = packReflowGroups(measures.flatMap(measure => voiceGroups(measure.notes, 1)), capacity);
  const voice2 = packReflowGroups(measures.flatMap(measure => voiceGroups(measure.notes, 2)), capacity);
  const measureCount = Math.max(voice1.length, voice2.length, 1);

  return Array.from({ length: measureCount }, (_, index) => {
    const template = measures[index] ?? createEmptyMeasure();
    const entries = [
      ...(voice1[index] ?? []).map(group => ({ ...group, voice: 1 as const })),
      ...(voice2[index] ?? []).map(group => ({ ...group, voice: 2 as const })),
    ];
    const notes = entries
      .sort((a, b) => (a.onset - b.onset) || (a.voice - b.voice))
      .flatMap(entry => entry.notes);

    return { ...template, notes: normalizeChordFlags(notes) };
  });
}

export function durationLabel(d: Duration): string {
  return { '1': 'Whole', '2': 'Half', '4': 'Quarter', '8': 'Eighth', '16': '16th' }[d];
}

export function createEmptyMeasure(): Measure {
  return { id: genId(), notes: [] };
}

export function createEmptyStaff(clef: Clef = 'treble', choirVoice?: ChoirVoice): Staff {
  return { id: genId(), clef, measures: [createEmptyMeasure()], choirVoice };
}

export function createNewSheet(title = 'Untitled'): Sheet {
  // A new choir score: Soprano, Alto, Tenor (treble 8vb) and Bass, played together.
  return {
    id: genId(),
    title,
    timeSignature: [4, 4],
    keySignature: 0,
    tempo: 120,
    staves: CHOIR_VOICES.map(voice => createEmptyStaff(choirVoiceClef(voice), voice)),
  };
}

export const TIME_SIGNATURES: [number, number][] = [
  [4, 4], [3, 4], [2, 4], [2, 2],
  [3, 2], [6, 8], [9, 8], [12, 8], [3, 8],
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

export function accidentalSymbol(accidental: Accidental): string {
  return accidental === '#' ? '♯' : accidental === 'b' ? '♭' : accidental === 'n' ? '♮' : '';
}

export function notePitchLabel(note: Pick<Note, 'noteName' | 'accidental' | 'octave'>): string {
  return `${note.noteName}${accidentalSymbol(note.accidental)}${note.octave}`;
}

/** Midi pitch of the closest octave of a letter name to a reference pitch (MuseScore letter entry). */
export function nearestPitchForLetter(
  name: NoteName,
  referenceMidi: number,
  keySignature: number,
): { name: NoteName; accidental: Accidental; octave: number; midi: number } {
  let best: { name: NoteName; accidental: Accidental; octave: number; midi: number } | null = null;
  const baseOctave = Math.floor(referenceMidi / 12) - 1;
  for (let octave = baseOctave - 1; octave <= baseOctave + 1; octave++) {
    const midi = noteToMidiInKey(name, '', octave, keySignature);
    if (midi < 12 || midi > 115) continue;
    if (!best || Math.abs(midi - referenceMidi) < Math.abs(best.midi - referenceMidi)) {
      best = { name, accidental: '', octave, midi };
    }
  }
  return best ?? { name, accidental: '', octave: 4, midi: noteToMidiInKey(name, '', 4, keySignature) };
}

export function clefDefaultMidi(clef: Clef): number {
  if (clef === 'bass') return 50; // D3, middle of the bass staff
  if (clef === 'treble8') return 59; // B3
  return 71; // B4
}
