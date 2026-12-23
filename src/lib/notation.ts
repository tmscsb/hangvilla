/**
 * Notation decisions: how each part of each bar is written. Ties, triplet brackets, the
 * accidentals that show, stem directions, beams, held-syllable slurs and their side,
 * syllables, and the rests that fill a bar. Returns plain data; the MusicXML writer only
 * prints it. Two voices on a staff follow the engraver's rule: upper voice stems and
 * slurs up, lower voice down. One voice: stems by the notes' place on the staff, slurs
 * on the notehead side.
 */
import { chordGroups, midiOf, tieTargets, voiceNotes } from './editor';
import { spansOf } from './expression';
import { lyricContinues, lyricPlaces, lyricsShown, lyricText, melismas, partNotes, type LyricPlace } from './lyrics';
import {
  countedBeatLength,
  getMeasureCapacity,
  keyAt,
  keySignatureAccidentalFor,
  measureLength,
  noteDurationBeats,
  noteLyrics,
  timeAt,
  type Accidental,
  type Clef,
  type Duration,
  type Dynamic,
  type Hairpin,
  type Mark,
  type Note,
  type Sheet,
  type Staff,
  type TimeSignature,
} from './music';
import { drawnClef, staffHasVoice2, type Voice } from './parts';

export type Stem = 'up' | 'down';
export type BeamKind = 'begin' | 'continue' | 'end' | 'forward hook' | 'backward hook';
export type Syllabic = 'single' | 'begin' | 'middle' | 'end';

export type Side = 'above' | 'below';

/** Something written over or under the staff at a chord, not on it. */
export type Direction =
  | { kind: 'text'; text: string }
  | { kind: 'dynamic'; dynamic: Dynamic; side: Side }
  | { kind: 'hairpinStart'; hairpin: Hairpin; side: Side }
  | { kind: 'hairpinStop'; side: Side };

/** One written note (a chord has one per pitch, lowest first). */
export interface PlannedNote {
  note: Note;
  /** A chord member after the first pitch. */
  chord: boolean;
  /** Sounding alteration in semitones (key signature included). */
  alter: number;
  /** The accidental printed, if any. */
  shownAccidental: Accidental | '';
  tieStart: boolean;
  tieStop: boolean;
  tuplet: 'start' | 'stop' | 'both' | null;
  stem?: Stem;
  beams: Array<{ level: 1 | 2; kind: BeamKind }>;
  /** Slurs that end and start here (ends first); `number` tells overlapping ones apart. */
  slurs: PlannedSlur[];
  marks: Mark[];
  /** Written before and after the chord (on its first note only). */
  before: Direction[];
  after: Direction[];
  lyrics: Array<{ verse: number; text: string; syllabic: Syllabic; place: LyricPlace }>;
}

export interface PlannedSlur {
  type: 'start' | 'stop';
  number: number;
  placement: Side;
}

/** A rest that fills the rest of a bar. */
export interface PaddingRest {
  duration: Duration;
  dotted: boolean;
  /** The whole bar is empty (drawn as a centred bar rest). */
  wholeBar: boolean;
}

export interface VoiceMeasurePlan {
  /** Chord groups in order, each lowest pitch first (a rest is a group of one). */
  groups: PlannedNote[][];
  padding: PaddingRest[];
}

/** Score-wide decisions that cross bar lines: stems (for slur sides), held-syllable slurs and where the words go. */
export interface ScorePlan {
  stems: Map<string, Stem>;
  slurs: Map<string, PlannedSlur[]>;
  /** What is written over or under the staff, by chord root. */
  directions: Map<string, { before: Direction[]; after: Direction[] }>;
  /** By note id, for staves with two parts that print their own words; elsewhere `below`. */
  lyricPlaces: Map<string, LyricPlace>;
}

// ─────────────────────────────────────────────── score-wide

export function planScore(sheet: Sheet): ScorePlan {
  const stems = new Map<string, Stem>();
  sheet.staves.forEach(staff => {
    staff.measures.forEach((measure, measureIndex) => {
      for (const voice of [1, 2] as Voice[]) {
        const roots = chordGroups(voiceNotes(measure, voice));
        for (const [id, stem] of voiceStems(sheet, staff, measureIndex, voice, roots)) stems.set(id, stem);
      }
    });
  });
  const slurs: ScorePlan['slurs'] = new Map();
  const addSlur = (id: string, slur: PlannedSlur) => {
    const all = [...(slurs.get(id) ?? []), slur];
    slurs.set(id, all.sort((a, b) => Number(a.type === 'start') - Number(b.type === 'start')));
  };
  for (const staff of sheet.staves) {
    const shared = staffHasVoice2(staff);
    for (const voice of [1, 2] as Voice[]) {
      const notes = partNotes(staff, voice);
      const sideOf = (under: Note[]): Side => shared ? (voice === 1 ? 'above' : 'below') : under.every(note => stems.get(note.id) !== 'down') ? 'below' : 'above';
      const held = new Set<string>();
      for (const run of melismas(notes)) {
        const placement = sideOf([run.start, ...run.held]);
        const last = run.held[run.held.length - 1];
        addSlur(run.start.id, { type: 'start', number: 1, placement });
        addSlur(last.id, { type: 'stop', number: 1, placement });
        held.add(`${run.start.id} ${last.id}`);
      }
      spansOf(notes, 'slur').forEach((span, index) => {
        if (held.has(`${span.start.id} ${span.stop.id}`)) return; // a held syllable has this slur already
        const placement = sideOf(notes.slice(notes.indexOf(span.start), notes.indexOf(span.stop) + 1).filter(note => !note.isRest));
        // A slur may start on the note where the last one ends: they take turns.
        const number = 2 + (index % 2);
        addSlur(span.start.id, { type: 'start', number, placement });
        addSlur(span.stop.id, { type: 'stop', number, placement });
      });
    }
  }
  // Shared lyrics are one part's words: nothing to tell apart.
  const places = new Map(sheet.sharedLyrics ? [] : sheet.staves.flatMap(staff => [...lyricPlaces(sheet, staff)]));
  const directions = new Map(sheet.staves.flatMap(staff => [...staffDirections(staff)]));
  return { stems, slurs, directions, lyricPlaces: places };
}

/**
 * Words, dynamics and hairpins of a staff, by chord root. In choir music the words to sing
 * are under the staff, so they go above it. On a staff with two parts the lower one's go
 * below, and what both have at the same moment is written once.
 */
function staffDirections(staff: Staff): ScorePlan['directions'] {
  const out: ScorePlan['directions'] = new Map();
  const upper = new Set<string>();
  const shared = staffHasVoice2(staff);
  for (const voice of [1, 2] as Voice[]) {
    const side: Side = shared && voice === 2 ? 'below' : 'above';
    const moments = new Map<string, string>();
    staff.measures.forEach((measure, measureIndex) => {
      let beat = 0;
      for (const group of chordGroups(voiceNotes(measure, voice))) {
        moments.set(group[0].id, `${measureIndex}:${Math.round(beat * 1000)}`);
        beat += noteDurationBeats(group[0]);
      }
    });
    const roots = partNotes(staff, voice);
    const at = (id: string) => {
      const found = out.get(id) ?? { before: [], after: [] };
      out.set(id, found);
      return found;
    };
    const isNew = (key: string) => {
      if (voice === 1) upper.add(key);
      return voice === 1 || !upper.has(key);
    };
    for (const root of roots) {
      if (root.text && isNew(`text ${moments.get(root.id)} ${root.text}`)) at(root.id).before.push({ kind: 'text', text: root.text });
      if (root.dynamic && isNew(`dynamic ${moments.get(root.id)} ${root.dynamic}`)) at(root.id).before.push({ kind: 'dynamic', dynamic: root.dynamic, side });
    }
    for (const { start, stop } of spansOf(roots, 'hairpin')) {
      if (!isNew(`hairpin ${moments.get(start.id)} ${moments.get(stop.id)} ${start.hairpinStart}`)) continue;
      at(start.id).before.push({ kind: 'hairpinStart', hairpin: start.hairpinStart!, side });
      // It ends before the dynamic it leads to.
      if (stop.dynamic) at(stop.id).before.unshift({ kind: 'hairpinStop', side });
      else at(stop.id).after.push({ kind: 'hairpinStop', side });
    }
  }
  return out;
}

/**
 * Stem directions of one voice in one bar, by chord root. Two voices on a staff: fixed.
 * One voice: away from the note farthest from the middle line, the same for every note
 * of a chord or a beamed group; on the middle line, down.
 */
function voiceStems(sheet: Sheet, staff: Staff, measureIndex: number, voice: Voice, groups: Note[][]): Map<string, Stem> {
  const out = new Map<string, Stem>();
  if (staffHasVoice2(staff)) {
    for (const group of groups) out.set(group[0].id, voice === 1 ? 'up' : 'down');
    return out;
  }
  const clef = drawnClef(staff);
  const runs = beamRuns(sheet, measureIndex, groups.map(group => group[0]));
  const runOf = new Map<string, Note[]>();
  for (const run of runs) for (const root of run) runOf.set(root.id, run);
  const groupOf = new Map(groups.map(group => [group[0].id, group]));
  for (const group of groups) {
    const root = group[0];
    if (root.isRest) continue;
    const members = (runOf.get(root.id) ?? [root]).flatMap(member => groupOf.get(member.id) ?? [member]);
    const farthest = members.reduce((best, note) => Math.abs(staffStep(note, clef)) > Math.abs(best) ? staffStep(note, clef) : best, 0);
    out.set(root.id, farthest < 0 ? 'up' : 'down');
  }
  return out;
}

const STEP_OF: Record<string, number> = { C: 0, D: 1, E: 2, F: 3, G: 4, A: 5, B: 6 };
/** The middle line of each clef as a diatonic step (octave × 7 + step). */
const MIDDLE_LINE: Record<Clef, number> = { treble: 4 * 7 + 6, treble8: 3 * 7 + 6, bass: 3 * 7 + 1 };

/** Staff steps above (+) or below (−) the middle line. */
export function staffStep(note: Pick<Note, 'noteName' | 'octave'>, clef: Clef): number {
  return note.octave * 7 + STEP_OF[note.noteName] - MIDDLE_LINE[clef];
}

// ─────────────────────────────────────────────── beams

/**
 * Eighths and sixteenths are beamed by the counted beat (a dotted quarter in 6/8, 9/8,
 * 12/8); in 3/8 the whole bar is one group, in other x/8 times a quarter.
 */
export function beamUnit(timeSignature: TimeSignature): number {
  if (!timeSignature) return countedBeatLength(timeSignature);
  const [count, unit] = timeSignature;
  if (unit === 8) return count % 3 === 0 ? 1.5 : 1;
  return countedBeatLength(timeSignature);
}

/** Groups of chord roots of one voice in a bar that share a beam. */
function beamRuns(sheet: Sheet, measureIndex: number, roots: Note[]): Note[][] {
  const time = timeAt(sheet, measureIndex);
  const unit = beamUnit(time);
  // A pickup bar is the end of a full bar: its beats sit on the full bar's grid.
  const gridOffset = time ? getMeasureCapacity(time) - measureLength(sheet, measureIndex) : 0;
  const runs: Note[][] = [];
  let run: Note[] = [];
  let runBeat = -1;
  let at = 0;
  for (const root of roots) {
    const beamable = !root.isRest && (root.duration === '8' || root.duration === '16');
    const beat = Math.floor((at + gridOffset + 1e-6) / unit);
    if (beamable && beat === runBeat) {
      run.push(root);
    } else {
      if (run.length > 1) runs.push(run);
      run = beamable ? [root] : [];
      runBeat = beamable ? beat : -1;
    }
    at += noteDurationBeats(root);
  }
  if (run.length > 1) runs.push(run);
  return runs;
}

/** The beams of each chord root of one voice in a bar. */
export function beamsOf(sheet: Sheet, measureIndex: number, roots: Note[]): Map<string, PlannedNote['beams']> {
  const out = new Map<string, PlannedNote['beams']>();
  for (const notes of beamRuns(sheet, measureIndex, roots)) {
    notes.forEach((note, index) => {
      const first = index === 0;
      const last = index === notes.length - 1;
      const beams: PlannedNote['beams'] = [{ level: 1, kind: first ? 'begin' : last ? 'end' : 'continue' }];
      if (note.duration === '16') {
        const before = notes[index - 1]?.duration === '16';
        const after = notes[index + 1]?.duration === '16';
        beams.push({ level: 2, kind: before && after ? 'continue' : after ? 'begin' : before ? 'end' : first ? 'forward hook' : 'backward hook' });
      }
      out.set(note.id, beams);
    });
  }
  return out;
}

// ─────────────────────────────────────────────── one voice in one bar

export const REST_SPLIT: Array<{ duration: Duration; dotted: boolean; beats: number }> = [
  { duration: '1', dotted: true, beats: 6 },
  { duration: '1', dotted: false, beats: 4 },
  { duration: '2', dotted: true, beats: 3 },
  { duration: '2', dotted: false, beats: 2 },
  { duration: '4', dotted: true, beats: 1.5 },
  { duration: '4', dotted: false, beats: 1 },
  { duration: '8', dotted: true, beats: 0.75 },
  { duration: '8', dotted: false, beats: 0.5 },
  { duration: '16', dotted: true, beats: 0.375 },
  { duration: '16', dotted: false, beats: 0.25 },
];

/** A length as written note values, longest first. */
export function splitRest(beats: number): Array<{ duration: Duration; dotted: boolean }> {
  const parts: Array<{ duration: Duration; dotted: boolean }> = [];
  let remaining = Math.round(beats * 1e6) / 1e6;
  while (remaining > 1e-4) {
    const next = REST_SPLIT.find(candidate => candidate.beats <= remaining + 1e-4);
    if (!next) break;
    parts.push({ duration: next.duration, dotted: next.dotted });
    remaining = Math.max(0, remaining - next.beats);
  }
  return parts;
}

function alterOf(accidental: Accidental): number {
  return accidental === '#' ? 1 : accidental === 'b' ? -1 : 0;
}

/** The note's sounding alteration: its own accidental, else the key signature's. */
export function effectiveAlter(note: Note, keySignature: number): number {
  if (note.accidental === 'n') return 0;
  if (note.accidental === '') return alterOf(keySignatureAccidentalFor(note.noteName, keySignature));
  return alterOf(note.accidental);
}

function syllabicOf(previous: string | undefined, current: string): Syllabic {
  const continues = lyricContinues(current);
  const fromPrevious = lyricContinues(previous);
  return continues ? (fromPrevious ? 'middle' : 'begin') : (fromPrevious ? 'end' : 'single');
}

/** How one voice of one staff is written in one bar. */
export function planVoiceMeasure(sheet: Sheet, staff: Staff, measureIndex: number, voice: Voice, score: ScorePlan): VoiceMeasurePlan {
  const measure = staff.measures[measureIndex];
  const keySignature = keyAt(sheet, measureIndex);
  const groups = chordGroups(voiceNotes(measure, voice));
  const showLyrics = lyricsShown(sheet, sheet.staves.indexOf(staff), voice);
  const accidentalState = new Map<string, number>();

  // Notes tied into from the previous group (possibly the previous bar).
  const tiedInto = new Set<string>();
  const previousMeasure = measureIndex > 0 ? staff.measures[measureIndex - 1] : undefined;
  const lastPrevious = chordGroups(voiceNotes(previousMeasure, voice)).at(-1) ?? [];
  for (const note of [...lastPrevious, ...groups.flat()]) {
    if (note.tie) for (const target of tieTargets(sheet, note.id)) tiedInto.add(target.id);
  }

  // The last sung note before this bar: a word split over the bar line ("gasz- | tal") goes on.
  let previousLyrics: Array<string | undefined> = [];
  for (let index = measureIndex - 1; index >= 0; index--) {
    const sung = chordGroups(voiceNotes(staff.measures[index], voice)).map(group => group[0]).filter(root => root && !root.isRest).at(-1);
    if (sung) {
      previousLyrics = noteLyrics(sung);
      break;
    }
  }

  const beams = beamsOf(sheet, measureIndex, groups.map(group => group[0]));
  const tuplets = { open: false, beats: 0 };
  let used = 0;
  const planned: PlannedNote[][] = groups.map((group, groupIndex) => {
    const root = group[0];
    const beats = noteDurationBeats(root);
    let tuplet: PlannedNote['tuplet'] = null;
    if (root.triplet) {
      const starting = !tuplets.open;
      tuplets.open = true;
      tuplets.beats += beats;
      const nextIsTriplet = !!groups[groupIndex + 1]?.[0]?.triplet;
      const complete = Math.abs(tuplets.beats * 2 - Math.round(tuplets.beats * 2)) < 1e-4;
      if (complete || !nextIsTriplet) {
        tuplet = starting ? 'both' : 'stop';
        tuplets.open = false;
        tuplets.beats = 0;
      } else if (starting) {
        tuplet = 'start';
      }
    } else {
      tuplets.open = false;
      tuplets.beats = 0;
    }
    used += beats;

    const sorted = root.isRest ? [root] : [...group].sort((a, b) => midiOf(a, keySignature) - midiOf(b, keySignature));
    const lyrics = !root.isRest && showLyrics
      ? noteLyrics(root).flatMap((lyric, index) => lyric && lyricText(lyric)
        ? [{ verse: index + 1, text: lyricText(lyric), syllabic: syllabicOf(previousLyrics[index], lyric), place: score.lyricPlaces.get(root.id) ?? 'below' }]
        : [])
      : [];
    if (!root.isRest) previousLyrics = noteLyrics(root);

    return sorted.map((note, index) => {
      let alter = 0;
      let shownAccidental: Accidental | '' = '';
      const tieStop = tiedInto.has(note.id);
      if (!note.isRest) {
        alter = effectiveAlter(note, keySignature);
        // Show an accidental only when it differs from what the bar already implies.
        const key = `${note.noteName}${note.octave}`;
        const implied = accidentalState.get(key) ?? alterOf(keySignatureAccidentalFor(note.noteName, keySignature));
        if (alter !== implied && !tieStop) shownAccidental = alter === 1 ? '#' : alter === -1 ? 'b' : 'n';
        accidentalState.set(key, alter);
      }
      const first = index === 0;
      return {
        note,
        chord: !first,
        alter,
        shownAccidental,
        tieStart: !!note.tie && tieTargets(sheet, note.id).length > 0,
        tieStop,
        tuplet: first ? tuplet : null,
        stem: note.isRest || note.duration === '1' ? undefined : score.stems.get(root.id),
        beams: first ? beams.get(root.id) ?? [] : [],
        slurs: first ? score.slurs.get(root.id) ?? [] : [],
        marks: first ? (root.marks ?? []).filter(mark => mark === 'fermata' || !root.isRest) : [],
        before: first ? score.directions.get(root.id)?.before ?? [] : [],
        after: first ? score.directions.get(root.id)?.after ?? [] : [],
        lyrics: first ? lyrics : [],
      };
    });
  });

  const length = measureLength(sheet, measureIndex);
  const remaining = Math.max(0, length - used);
  const padding = splitRest(remaining).map(rest => ({
    ...rest,
    wholeBar: groups.length === 0 && voice === 1 && Math.abs(remaining - length) < 1e-6,
  }));
  return { groups: planned, padding };
}
