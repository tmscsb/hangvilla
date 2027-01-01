import type { PageLayout } from './page-layout';

export type NoteName = 'C' | 'D' | 'E' | 'F' | 'G' | 'A' | 'B';
export type Accidental = '#' | 'b' | 'n' | '';
export type Duration = '1' | '2' | '4' | '8' | '16';
/** `treble8` is the octave-transposing G clef used for tenor parts (sounds an octave lower). */
export type Clef = 'treble' | 'treble8' | 'bass';
export type ChoirVoice = 'soprano' | 'alto' | 'tenor' | 'bass';

/** Signs on a note. */
export type Mark = 'staccato' | 'tenuto' | 'accent' | 'fermata' | 'breath';
export const MARKS: Mark[] = ['staccato', 'tenuto', 'accent', 'fermata', 'breath'];
/** How loud, from this note on. */
export type Dynamic = 'ppp' | 'pp' | 'p' | 'mp' | 'mf' | 'f' | 'ff' | 'fff';
export const DYNAMICS: Dynamic[] = ['ppp', 'pp', 'p', 'mp', 'mf', 'f', 'ff', 'fff'];
/** Getting louder or softer. */
export type Hairpin = 'cresc' | 'dim';

/**
 * What is written at a chord beside its notes. Stored on the chord root. Slurs and hairpins
 * are a start and the next stop in the same part; one without the other is not drawn.
 */
export interface Expression {
  marks?: Mark[];
  dynamic?: Dynamic;
  hairpinStart?: Hairpin;
  hairpinStop?: boolean;
  /** Slurs written by hand; held syllables get theirs by themselves (lyrics.ts). */
  slurStart?: boolean;
  slurStop?: boolean;
  /** Words above the staff: "rit.", "Refrain". */
  text?: string;
}

export interface Note extends Expression {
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
  /** Lyrics of verse 2, 3…: `verses[0]` is verse 2 (`lyric` is verse 1). Empty strings keep a place. */
  verses?: string[];
}

export interface Measure {
  id: string;
  notes: Note[];
  repeatStart?: boolean;
  repeatEnd?: boolean;
  /** Under the bracket of the 1st, 2nd… ending. Neighbouring bars with the same number share one. */
  ending?: number;
  /** A double bar line at its end (a new section begins). */
  doubleBar?: boolean;
  /** Another key, time signature or tempo from this bar on; absent: as before. Never on the first bar (the score's own fields say it there). */
  keyChange?: number;
  timeChange?: TimeSignature;
  tempoChange?: number;
}

/** The signs of a bar that hold for the whole score: every staff carries the same ones. */
export type BarSigns = Pick<Measure, 'repeatStart' | 'repeatEnd' | 'ending' | 'doubleBar'>;

export function barSigns(measure: Measure | undefined): BarSigns {
  return {
    ...(measure?.repeatStart ? { repeatStart: true } : {}),
    ...(measure?.repeatEnd ? { repeatEnd: true } : {}),
    ...(measure?.ending ? { ending: measure.ending } : {}),
    ...(measure?.doubleBar ? { doubleBar: true } : {}),
  };
}

/** What changes from a bar on. Like the bar signs, the same in every staff. */
export type BarChanges = Pick<Measure, 'keyChange' | 'timeChange' | 'tempoChange'>;

export function barChanges(measure: BarChanges | undefined): BarChanges {
  return {
    ...(measure?.keyChange !== undefined ? { keyChange: measure.keyChange } : {}),
    ...(measure?.timeChange !== undefined ? { timeChange: measure.timeChange } : {}),
    ...(measure?.tempoChange !== undefined ? { tempoChange: measure.tempoChange } : {}),
  };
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
  /** On a merged staff: the upper part's own clef, when it is drawn in another (a tenor in treble 8vb drawn in bass). */
  voice1Clef?: Clef;
  /** On a merged staff: the lower part's own staff name, given back when the voices are split. */
  voice2Name?: string;
}

/** Beats and beat unit, or null for music without one (free metre): each bar is as long as its notes. */
export type TimeSignature = [number, number] | null;

export interface Sheet {
  id: string;
  title: string;
  /** Who wrote the music, and the words: printed under the title. */
  composer?: string;
  lyricist?: string;
  /** What the score opens with. A bar can change each of them: ask `timeAt`, `keyAt`, `tempoAt` what holds in a bar. */
  timeSignature: TimeSignature;
  keySignature: number;
  tempo: number;
  /**
   * Length in quarter beats of a shorter first bar (a pickup / upbeat). Absent or a
   * full bar: the first bar is a normal one.
   */
  pickup?: number;
  /**
   * Every part sings the same words: print them once, under the top staff (between the
   * staves), or there and under the bottom staff too. Absent: each part has its own.
   */
  sharedLyrics?: SharedLyrics;
  /** How it sits on paper (margins, sizes, gaps). Absent: never chosen; the layout chosen last on the device is used. */
  page?: PageLayout;
  staves: Staff[];
}

export type SharedLyrics = 'between' | 'between-and-below';

type WithBars = { staves?: Sheet['staves'] };

/** The last change at or before bar `index`, or what the score opens with. Past the end: as in the last bar. */
function inForce<K extends keyof BarChanges>(sheet: WithBars, index: number, field: K, opening: Exclude<BarChanges[K], undefined>): Exclude<BarChanges[K], undefined> {
  const bars = sheet.staves?.[0]?.measures ?? [];
  for (let at = Math.min(index, bars.length - 1); at > 0; at--) {
    const change = bars[at][field];
    if (change !== undefined) return change as Exclude<BarChanges[K], undefined>;
  }
  return opening;
}

/** The key signature (fifths) that holds in bar `index`. */
export function keyAt(sheet: Pick<Sheet, 'keySignature'> & WithBars, index: number): number {
  return inForce(sheet, index, 'keyChange', sheet.keySignature);
}

/** The time signature that holds in bar `index` (null: none). */
export function timeAt(sheet: Pick<Sheet, 'timeSignature'> & WithBars, index: number): TimeSignature {
  return inForce(sheet, index, 'timeChange', sheet.timeSignature);
}

/** The tempo (quarters a minute) that holds in bar `index`. */
export function tempoAt(sheet: Pick<Sheet, 'tempo'> & WithBars, index: number): number {
  return inForce(sheet, index, 'tempoChange', sheet.tempo);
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
  // Choir scores usually print the tenor in the bass clef (often on a shared T/B staff).
  return voice === 'tenor' || voice === 'bass' ? 'bass' : 'treble';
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

/** The accidental to write in key `to` for a note that is written with `accidental` in key `from`: the same sound on the same line. */
export function accidentalInKey(name: NoteName, accidental: Accidental, from: number, to: number): Accidental {
  if (from === to) return accidental;
  return normalizeAccidentalForKey(name, accidental || keySignatureAccidentalFor(name, from) || 'n', to);
}

/** A note moved from a bar in key `from` to a bar in key `to`: it sounds as before. */
export function noteInKey<T extends Pick<Note, 'noteName' | 'accidental' | 'isRest'>>(note: T, from: number, to: number): T {
  if (from === to || note.isRest) return note;
  return { ...note, accidental: accidentalInKey(note.noteName, note.accidental, from, to) };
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



/**
 * Diatonic index (octave * 7 + letter) of the pitch on the bottom staff line.
 * treble: E4 = 30, treble 8vb: E3 = 23, bass: G2 = 18.
 */
function clefBottomLineDiatonic(clef: Clef): number {
  if (clef === 'bass') return 18;
  if (clef === 'treble8') return 23;
  return 30;
}

/** Staff step (0 = bottom line, 2 = next line up) of a written pitch in a clef: the inverse of staffStepToNote. */
export function staffStepOf(name: NoteName, octave: number, clef: Clef): number {
  return octave * 7 + NOTE_ORDER.indexOf(name) - clefBottomLineDiatonic(clef);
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

/** How many quarter beats a bar can hold: no limit without a time signature. */
export function getMeasureCapacity(ts: TimeSignature): number {
  return ts ? (ts[0] / ts[1]) * 4 : Infinity;
}

/** The pickup length in quarter beats, or 0 when the first bar is a full one. */
export function pickupBeats(sheet: Pick<Sheet, 'timeSignature' | 'pickup'>): number {
  if (!sheet.timeSignature) return 0; // Any bar may be short: the first is nothing special.
  const full = getMeasureCapacity(sheet.timeSignature);
  const pickup = sheet.pickup ?? 0;
  return pickup > BEAT_EPS && pickup < full - BEAT_EPS ? pickup : 0;
}

/** The number printed at bar `index`: a pickup is bar 0, and the bars after it count from 1. */
export function barNumber(sheet: Pick<Sheet, 'timeSignature' | 'pickup'>, index: number): number {
  return pickupBeats(sheet) ? index : index + 1;
}

/** What a bar, or bars, are called: "bar 5", "bars 5–8", "the upbeat". */
export function barsLabel(sheet: Pick<Sheet, 'timeSignature' | 'pickup'>, from: number, to = from): string {
  const [first, last] = [barNumber(sheet, from), barNumber(sheet, to)];
  if (first === last) return first === 0 ? 'the upbeat' : `bar ${first}`;
  return `bars ${first}–${last}`;
}

/** How many quarter beats bar `index` can hold: the first bar holds less when the score starts with a pickup. */
export function measureCapacity(sheet: Pick<Sheet, 'timeSignature' | 'pickup'> & WithBars, index: number): number {
  return index === 0 && pickupBeats(sheet) ? pickupBeats(sheet) : getMeasureCapacity(timeAt(sheet, index));
}

/** An empty bar without a time signature is drawn and played as a whole rest. */
const EMPTY_FREE_BAR_BEATS = 4;

/**
 * How long bar `index` lasts, in quarter beats: what it can hold, or without a time
 * signature as long as its longest voice.
 */
export function measureLength(sheet: Pick<Sheet, 'timeSignature' | 'pickup' | 'staves'>, index: number): number {
  if (timeAt(sheet, index)) return measureCapacity(sheet, index);
  let longest = 0;
  for (const staff of sheet.staves) {
    const beats = { 1: 0, 2: 0 };
    for (const note of staff.measures[index]?.notes ?? []) if (!note.chord) beats[note.voice === 2 ? 2 : 1] += noteDurationBeats(note);
    longest = Math.max(longest, beats[1], beats[2]);
  }
  return longest > BEAT_EPS ? longest : EMPTY_FREE_BAR_BEATS;
}

/** Length in quarter beats of one counted beat: a dotted quarter in 6/8, 9/8, 12/8; otherwise the denominator (a quarter without a time signature). */
export function countedBeatLength(ts: TimeSignature): number {
  if (!ts) return 1;
  const [num, den] = ts;
  const unit = 4 / den;
  return den === 8 && num > 3 && num % 3 === 0 ? unit * 3 : unit;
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

/**
 * Greedy measure packing: items fill a measure in order; an item that would
 * overflow starts the next measure. An item longer than a measure gets a
 * measure of its own. This is the one packing rule for reflow and imports.
 * `capacity`: the same for every measure, or by its number (0 = the first one packed).
 */
export function packIntoMeasures<T>(items: T[], beatsOf: (item: T) => number, capacity: number | ((index: number) => number)): T[][] {
  const capacityOf = typeof capacity === 'number' ? () => capacity : capacity;
  const packed: T[][] = [];
  let current: T[] = [];
  let used = 0;
  for (const item of items) {
    const beats = beatsOf(item);
    if (current.length > 0 && used + beats > capacityOf(packed.length) + BEAT_EPS) {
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

export function createEmptyMeasure(): Measure {
  return { id: genId(), notes: [] };
}

export function createEmptyStaff(clef: Clef = 'treble', choirVoice?: ChoirVoice): Staff {
  return { id: genId(), clef, measures: [createEmptyMeasure()], choirVoice };
}

export function createNewSheet(title = 'Untitled'): Sheet {
  // A new choir score: Soprano, Alto, Tenor and Bass, each on its own staff in its usual clef (choirVoiceClef).
  return {
    id: genId(),
    title,
    timeSignature: [4, 4],
    keySignature: 0,
    tempo: 120,
    staves: CHOIR_VOICES.map(voice => createEmptyStaff(choirVoiceClef(voice), voice)),
  };
}

export const TIME_SIGNATURES: TimeSignature[] = [
  [4, 4], [3, 4], [2, 4], [2, 2],
  [3, 2], [6, 8], [9, 8], [12, 8], [3, 8],
  null,
];

/** A time signature as text ("3/4", or "none"): the value of a choice, and how page text writes it. */
export function timeSignatureKey(ts: TimeSignature): string {
  return ts ? ts.join('/') : 'none';
}

export function timeSignatureFromKey(key: string): TimeSignature {
  if (key === 'none') return null;
  const [beats, unit] = key.split('/').map(Number);
  return [beats, unit];
}

export function sameTime(a: TimeSignature, b: TimeSignature): boolean {
  return timeSignatureKey(a) === timeSignatureKey(b);
}

/** A time signature as people read it. */
export function timeSignatureLabel(ts: TimeSignature): string {
  return ts ? ts.join('/') : 'No time';
}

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

/** What a chord root carries for the whole chord besides its words. */
export function expressionOf(note: Expression): Expression {
  const { marks, dynamic, hairpinStart, hairpinStop, slurStart, slurStop, text } = note;
  return {
    ...(marks?.length ? { marks } : {}),
    ...(dynamic ? { dynamic } : {}),
    ...(hairpinStart ? { hairpinStart } : {}),
    ...(hairpinStop ? { hairpinStop } : {}),
    ...(slurStart ? { slurStart } : {}),
    ...(slurStop ? { slurStop } : {}),
    ...(text ? { text } : {}),
  };
}

/** A note's lyric in each verse: index 0 is verse 1. */
export function noteLyrics(note: Pick<Note, 'lyric' | 'verses'>): Array<string | undefined> {
  return [note.lyric, ...(note.verses ?? []).map(text => text || undefined)];
}

/** The note with its lyric in `verse` (1-based) set, or cleared when `value` is empty. */
export function withVerseLyric<T extends Pick<Note, 'lyric' | 'verses'>>(note: T, verse: number, value: string): T {
  const next = { ...note };
  if (verse <= 1) {
    if (value) next.lyric = value;
    else delete next.lyric;
    return next;
  }
  const verses = [...(note.verses ?? [])];
  while (verses.length < verse - 1) verses.push('');
  verses[verse - 2] = value;
  while (verses.length && !verses[verses.length - 1]) verses.pop();
  if (verses.length) next.verses = verses;
  else delete next.verses;
  return next;
}

/**
 * The score without some verses (1-based), e.g. to read only the first. The verses that
 * stay move up to fill the lines. With nothing left out the score comes back unchanged.
 */
export function sheetWithoutVerses<T extends Pick<Sheet, 'staves'>>(sheet: T, hidden: readonly number[]): T {
  if (!hidden.length) return sheet;
  const hide = new Set(hidden);
  const staves = sheet.staves.map(staff => ({
    ...staff,
    measures: staff.measures.map(measure => ({
      ...measure,
      notes: measure.notes.map(note => {
        if (!note.lyric && !note.verses?.length) return note;
        const kept = noteLyrics(note).filter((_, index) => !hide.has(index + 1)).map(text => text ?? '');
        while (kept.length && !kept[kept.length - 1]) kept.pop();
        const { lyric: _lyric, verses: _verses, ...rest } = note;
        return { ...rest, ...(kept[0] ? { lyric: kept[0] } : {}), ...(kept.length > 1 ? { verses: kept.slice(1) } : {}) };
      }),
    })),
  }));
  return { ...sheet, staves };
}

/** How many verses of lyrics a score has (at least 1). */
export function verseCount(sheet: Sheet): number {
  let count = 1;
  for (const staff of sheet.staves) for (const measure of staff.measures) for (const note of measure.notes) {
    if (note.verses?.length) count = Math.max(count, note.verses.length + 1);
  }
  return count;
}
