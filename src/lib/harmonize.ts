/**
 * Harmonise: write alto, tenor and bass under a soprano melody, by the rules of
 * four-part (chorale) writing, on the device and at once.
 *
 * 1. The melody is read note by note. As in a hymn book, all four voices sing every
 *    syllable together, in the soprano's rhythm: a note that starts a syllable (or, in a
 *    melody without words, every note) is **sung** by the lower voices too. A note that
 *    holds a syllable on (a melisma) or is tied over is sung over the lower voices' held
 *    notes. Each sung note falls on the first beat of a bar, on another beat, or between
 *    beats.
 * 2. Under every sung note the lower voices either take a chord of their own, or carry
 *    the chord before it on: they sing their notes again, or the alto and tenor step
 *    with the soprano in thirds and sixths over its passing and neighbour notes. The
 *    chords are those of the key that contain the melody note (I, ii, iii, IV, V, V7,
 *    vi, vii°, and V/V; in minor i, ii°, III, iv, V, V7, VI, VII, vii°), each in root
 *    position or first inversion, each in every voicing that keeps the voices in range,
 *    in order and close enough.
 * 3. A shortest-path search (Viterbi, with a beam) picks what every sung note gets.
 *    What it costs: weak progressions, a chord changing between beats or held over a
 *    bar line, missing chord tones, bad doublings, parallel fifths and octaves, leaps,
 *    a passing note that does not move on by step, an unresolved leading tone or
 *    seventh, and anything but a cadence where a phrase ends (a fermata, a rest after,
 *    a double bar, the end).
 *
 * `variation` adds a seeded wobble to the chord choices, so "another version" gives
 * another good harmony, and the same number always gives the same one.
 */
import { chordGroups, equalizeMeasureCounts, insertStaff, replaceStaffVoices, voiceNotes } from './editor';
import {
  BEAT_EPS, CHOIR_VOICES, choirVoiceClef, countedBeatLength, createEmptyStaff, genId, keyAt, keySignatureAccidentalFor, midiToNoteInKey, pickupBeats, noteDurationBeats, noteLyrics, noteToMidiInKey,
  timeAt,
  type Accidental, type Duration, type Measure, type Note, type NoteName, type Sheet,
} from './music';
import { partForRole, scoreParts, type Part } from './parts';

export type HarmonyMode = 'major' | 'minor';

export interface HarmonizeOptions {
  /** Major or minor; left out: guessed from the melody's last note. */
  mode?: HarmonyMode;
  /** 0: the best harmony. Any other number: another good one, the same each time. */
  variation?: number;
}

export interface Harmony {
  /** The bars of each new part, one per bar of the score. */
  alto: Measure[];
  tenor: Measure[];
  bass: Measure[];
  mode: HarmonyMode;
  /** The chords in order ("I", "V7", "ii6" …), a chord held on named once. */
  chords: string[];
}

export type HarmonizeResult = { ok: true; harmony: Harmony } | { ok: false; error: string };

// ─────────────────────────────────────────────────────────── voices

type Voicing = [soprano: number, alto: number, tenor: number, bass: number];

/** The furthest the lower voices go (MIDI). Leaving the middle of it costs (`voicingCost`). */
const RANGE = {
  alto: [52, 76], // E3 … E5
  tenor: [45, 69], // A2 … A4
  bass: [36, 64], // C2 … E4
} as const;

/** Where each lower voice sings most comfortably: the middle of its range. */
const MIDDLE = { alto: 63, tenor: 59, bass: 50 } as const;

// ─────────────────────────────────────────────────────────── chords

const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const MINOR = [0, 2, 3, 5, 7, 8, 10];

/** A chord tone: a scale degree (0 = tonic) and how far it is raised (+1) or lowered. */
interface Tone { degree: number; alter?: number }

interface ChordKind {
  name: string;
  /** Root, third, fifth (and seventh). */
  tones: Tone[];
  /** Which inversions are written: 0 root position, 1 first inversion. */
  inversions: number[];
  /** What the chord costs by itself: common chords are cheap. */
  cost: number;
  /** The tone that must not be doubled and wants to rise (a leading tone), if any. */
  leading?: Tone;
  /** A dominant: its leading tone and seventh resolve into the next chord. */
  dominant?: boolean;
}

const t = (degree: number, alter = 0): Tone => (alter ? { degree, alter } : { degree });

const MAJOR_CHORDS: ChordKind[] = [
  { name: 'I', tones: [t(0), t(2), t(4)], inversions: [0, 1], cost: 0 },
  { name: 'ii', tones: [t(1), t(3), t(5)], inversions: [0, 1], cost: 0.6 },
  { name: 'iii', tones: [t(2), t(4), t(6)], inversions: [0], cost: 1.6 },
  { name: 'IV', tones: [t(3), t(5), t(0)], inversions: [0, 1], cost: 0.2 },
  { name: 'V', tones: [t(4), t(6), t(1)], inversions: [0, 1], cost: 0.1, leading: t(6), dominant: true },
  { name: 'V7', tones: [t(4), t(6), t(1), t(3)], inversions: [0, 1, 2, 3], cost: 0.6, leading: t(6), dominant: true },
  { name: 'I64', tones: [t(0), t(2), t(4)], inversions: [2], cost: 0.6 },
  { name: 'vi', tones: [t(5), t(0), t(2)], inversions: [0], cost: 0.6 },
  { name: 'vii', tones: [t(6), t(1), t(3)], inversions: [1], cost: 1.4, leading: t(6), dominant: true },
  { name: 'V/V', tones: [t(1), t(3, 1), t(5)], inversions: [0, 1], cost: 1.6, leading: t(3, 1) },
];

const MINOR_CHORDS: ChordKind[] = [
  { name: 'I', tones: [t(0), t(2), t(4)], inversions: [0, 1], cost: 0 },
  { name: 'ii', tones: [t(1), t(3), t(5)], inversions: [1], cost: 0.8 },
  { name: 'iii', tones: [t(2), t(4), t(6)], inversions: [0, 1], cost: 0.9 },
  { name: 'IV', tones: [t(3), t(5), t(0)], inversions: [0, 1], cost: 0.2 },
  { name: 'V', tones: [t(4), t(6, 1), t(1)], inversions: [0, 1], cost: 0.1, leading: t(6, 1), dominant: true },
  { name: 'V7', tones: [t(4), t(6, 1), t(1), t(3)], inversions: [0, 1, 2, 3], cost: 0.6, leading: t(6, 1), dominant: true },
  { name: 'I64', tones: [t(0), t(2), t(4)], inversions: [2], cost: 0.6 },
  { name: 'vi', tones: [t(5), t(0), t(2)], inversions: [0], cost: 0.5 },
  { name: 'VII', tones: [t(6), t(1), t(3)], inversions: [0], cost: 1.2 },
  { name: 'vii', tones: [t(6, 1), t(1), t(3)], inversions: [1], cost: 1.4, leading: t(6, 1), dominant: true },
];

/** How the chord is printed for the user, in the mode's case (ii, iv, V7, vii°6 …). */
function chordLabel(kind: ChordKind, inversion: number, mode: HarmonyMode): string {
  const minorNames: Record<string, string> = { I: 'i', I64: 'i', ii: 'ii°', iii: 'III', IV: 'iv', vi: 'VI', vii: 'vii°' };
  const majorNames: Record<string, string> = { I64: 'I', vii: 'vii°' };
  const name = (mode === 'minor' ? minorNames : majorNames)[kind.name] ?? kind.name;
  if (!inversion) return name;
  if (name.endsWith('7')) return `${name.slice(0, -1)}${['', '65', '43', '42'][inversion]}`;
  return `${name}${inversion === 2 ? '64' : '6'}`;
}

/** How well chord `to` follows chord `from` (0 best). Unlisted: 3. */
const PROGRESSION: Record<string, Record<string, number>> = {
  I64: { V: 0, V7: 0 },
  I: { I: 2, ii: 1, iii: 1.8, IV: 0.5, V: 0.5, V7: 1, vi: 1, vii: 1.5, VII: 2, 'V/V': 1.5 },
  ii: { V: 0, V7: 0, I64: 0.2, vii: 0.5, IV: 2, ii: 1.5, I: 3, 'V/V': 2 },
  iii: { vi: 0, IV: 0.5, ii: 1.5, I: 2, V: 2.5 },
  IV: { V: 0.3, V7: 0.3, I64: 0.4, I: 0.8, ii: 1, vii: 1, IV: 1.5, vi: 2.5, 'V/V': 1.5 },
  V: { I: 0, vi: 1, V7: 0.5, V: 1.5, IV: 4, ii: 5, iii: 3, vii: 3, 'V/V': 5 },
  V7: { I: 0, vi: 1.2, V: 5, 'V/V': 6 },
  vi: { ii: 0.3, IV: 0.3, V: 1, V7: 1.2, iii: 2, I: 1.2, vi: 2, 'V/V': 1.5 },
  vii: { I: 0, iii: 2.5, vi: 3 },
  VII: { iii: 0.5, I: 1.5, vi: 2, V: 3 },
  'V/V': { V: 0, V7: 0, I64: 0.3, I: 4 },
};

function progressionCost(from: string, to: string): number {
  const row = PROGRESSION[from];
  if (!row) return 3;
  return row[to] ?? (from === 'I64' ? 8 : from === 'V7' || from === 'V/V' || from === 'vii' ? 6 : 3);
}

// ─────────────────────────────────────────────────────────── key

const LETTERS: NoteName[] = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const NATURAL: Record<NoteName, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const mod = (value: number, by: number) => ((value % by) + by) % by;

interface Tonality {
  key: number;
  mode: HarmonyMode;
  /** Pitch class and letter index of the tonic. */
  tonic: number;
  letter: number;
  scale: number[];
}

function tonality(key: number, mode: HarmonyMode): Tonality {
  const majorTonic = mod(key * 7, 12);
  const majorLetter = mod(key * 4, 7);
  return mode === 'major'
    ? { key, mode, tonic: majorTonic, letter: majorLetter, scale: MAJOR }
    : { key, mode, tonic: mod(majorTonic + 9, 12), letter: mod(majorLetter + 5, 7), scale: MINOR };
}

function tonePitchClass(tone: Tone, key: Tonality): number {
  return mod(key.tonic + key.scale[tone.degree] + (tone.alter ?? 0), 12);
}

/** A MIDI pitch written on the letter of its scale degree, as notes are stored (the key signature applies). */
function spell(midi: number, tone: Tone | undefined, key: Tonality): Pick<Note, 'noteName' | 'accidental' | 'octave'> {
  if (tone) {
    const name = LETTERS[mod(key.letter + tone.degree, 7)];
    const shift = mod(midi - NATURAL[name] + 6, 12) - 6;
    if (Math.abs(shift) <= 1) {
      const sounding: Accidental = shift === 1 ? '#' : shift === -1 ? 'b' : '';
      const signature = keySignatureAccidentalFor(name, key.key);
      const accidental: Accidental = sounding === signature ? '' : sounding === '' ? 'n' : sounding;
      return { noteName: name, accidental, octave: Math.floor((midi - shift) / 12) - 1 };
    }
  }
  const note = midiToNoteInKey(midi, key.key);
  return { noteName: note.name, accidental: note.accidental, octave: note.octave };
}

// ─────────────────────────────────────────────────────────── the melody

/** Where a note falls: on the first beat of a bar, on another beat (or long enough to count as one), or between beats. */
type Level = 'down' | 'beat' | 'off';

interface MelodyEvent {
  measure: number;
  note: Note;
  rest: boolean;
  midi: number;
  key: number;
  /** The lower voices sing a note here too (a new syllable); otherwise they hold theirs. */
  sung: boolean;
  /** The soprano holds its syllable on over this note: the tenor and bass hold, the alto may move with it. */
  melisma: boolean;
  level: Level;
  /** The counted beat of the bar, in quarters (1.5 in 6/8). */
  beat: number;
  /** The melody note is tied over from the one before. */
  tiedOver: boolean;
  /** A phrase ends on this note. */
  cadence: boolean;
}

/** The melody part: the soprano, or else the top part of the score when it sings no other role. */
export function melodyPart(sheet: Sheet): Part | null {
  const top = scoreParts(sheet)[0];
  return partForRole(sheet, 'soprano') ?? (top && !top.role ? top : null);
}

function melodyEvents(sheet: Sheet, part: Part): MelodyEvent[] {
  const staff = sheet.staves[part.staffIndex];
  const events: MelodyEvent[] = [];
  // With words, a note without a syllable holds the one before (a melisma). Without words, every note is sung.
  const hasWords = staff.measures.some(measure => voiceNotes(measure, part.voice).some(note => noteLyrics(note).some(Boolean)));
  staff.measures.forEach((measure, index) => {
    const key = keyAt(sheet, index);
    const beat = countedBeatLength(timeAt(sheet, index));
    const groups = chordGroups(voiceNotes(measure, part.voice));
    const length = groups.reduce((sum, group) => sum + noteDurationBeats(group[0]), 0);
    // A pickup bar is the end of a bar: its notes fall on the beats they would there.
    let at = index === 0 && pickupBeats(sheet) ? Math.max(0, fullBar(sheet) - length) : 0;
    for (const group of groups) {
      const note = group[0];
      const beats = noteDurationBeats(note);
      const rest = note.isRest;
      const midi = rest ? 0 : Math.max(...group.filter(member => !member.isRest).map(member => noteToMidiInKey(member.noteName, member.accidental, member.octave, key)));
      const previous = events[events.length - 1];
      const tiedOver = !rest && !!previous && !previous.rest && !!previous.note.tie && previous.midi === midi;
      const onBeat = Math.abs(at / beat - Math.round(at / beat)) < BEAT_EPS;
      const afterRest = !previous || previous.rest;
      const syllable = !hasWords || group.some(member => noteLyrics(member).some(Boolean));
      const level: Level = !onBeat && beats < beat - BEAT_EPS && !afterRest ? 'off' : Math.abs(at) < BEAT_EPS ? 'down' : 'beat';
      events.push({ measure: index, note, rest, midi, key, tiedOver, sung: !rest && !tiedOver && (syllable || afterRest), melisma: !rest && !tiedOver && !syllable && !afterRest, level, beat, cadence: false });
      at += beats;
    }
  });
  // Where phrases end: a fermata, a rest or a double bar after, the end of the piece.
  const bars = staff.measures;
  for (let index = 0; index < events.length; index++) {
    const event = events[index];
    if (event.rest) continue;
    const next = events[index + 1];
    const lastInBar = !next || next.measure !== event.measure;
    const barEnds = lastInBar && (bars[event.measure]?.doubleBar || bars[event.measure]?.repeatEnd || bars[event.measure + 1]?.repeatStart);
    if (!next || next.rest || event.note.marks?.includes('fermata') || barEnds) {
      // The chord of a held note's phrase end is the one it was sung on.
      let sung = index;
      while (sung > 0 && !events[sung].sung) sung--;
      events[sung].cadence = true;
    }
  }
  return events;
}

function fullBar(sheet: Sheet): number {
  const time = timeAt(sheet, 0);
  return time ? (time[0] / time[1]) * 4 : 0;
}

/** Major, or minor when the melody ends on the tonic of the relative minor. */
export function guessMode(sheet: Sheet): HarmonyMode {
  const part = melodyPart(sheet);
  if (!part) return 'major';
  const sung = melodyEvents(sheet, part).filter(event => !event.rest);
  const last = sung[sung.length - 1];
  if (!last) return 'major';
  return mod(last.midi, 12) === tonality(last.key, 'minor').tonic ? 'minor' : 'major';
}

// ─────────────────────────────────────────────────────────── candidates

interface Candidate {
  kind: ChordKind;
  inversion: number;
  voicing: Voicing;
  /** The chord tone each voice sings (soprano may be none: a note outside the chord). */
  tones: Array<Tone | undefined>;
  cost: number;
  key: Tonality;
}

const sameTone = (a: Tone | undefined, b: Tone | undefined) => !!a && !!b && a.degree === b.degree && (a.alter ?? 0) === (b.alter ?? 0);

function pitchesOf(low: number, high: number, classes: number[]): number[] {
  const out: number[] = [];
  for (let midi = low; midi <= high; midi++) if (classes.includes(mod(midi, 12))) out.push(midi);
  return out;
}

/** The voicings of every chord that fit a melody note, cheapest first, a few per chord. */
function candidates(soprano: number, key: Tonality, strict: boolean): Candidate[] {
  const chords = key.mode === 'major' ? MAJOR_CHORDS : MINOR_CHORDS;
  const found: Candidate[] = [];
  for (const kind of chords) {
    const classes = kind.tones.map(tone => tonePitchClass(tone, key));
    const melodyTone = kind.tones[classes.indexOf(mod(soprano, 12))];
    if (strict && !melodyTone) continue;
    for (const inversion of kind.inversions) {
      const own: Candidate[] = [];
      const bassClass = classes[inversion];
      for (const bass of pitchesOf(RANGE.bass[0], RANGE.bass[1], [bassClass])) {
        if (bass >= soprano - 5) continue;
        for (const tenor of pitchesOf(Math.max(RANGE.tenor[0], bass + 1), RANGE.tenor[1], classes)) {
          if (tenor - bass > 24) continue;
          for (const alto of pitchesOf(Math.max(RANGE.alto[0], tenor), Math.min(RANGE.alto[1], soprano), classes)) {
            if (alto - tenor > 12 || soprano - alto > 12) continue;
            const voicing: Voicing = [soprano, alto, tenor, bass];
            const tones = voicing.map(midi => kind.tones[classes.indexOf(mod(midi, 12))]);
            const cost = voicingCost(kind, inversion, voicing, tones, !melodyTone);
            if (cost < Infinity) own.push({ kind, inversion, voicing, tones, cost: cost + kind.cost + [0, 1.1, 1.4, 1.6][inversion], key });
          }
        }
      }
      found.push(...own.sort((a, b) => a.cost - b.cost).slice(0, 10));
    }
  }
  return found;
}

/** What a chord's voicing costs by itself: completeness, doubling, spacing, comfort. */
function voicingCost(kind: ChordKind, inversion: number, voicing: Voicing, tones: Array<Tone | undefined>, outside: boolean): number {
  const [soprano, alto, tenor, bass] = voicing;
  const count = (tone: Tone) => tones.filter(sung => sameTone(sung, tone)).length;
  const [root, third, fifth, seventh] = kind.tones;
  if (!count(root) || !count(third)) return Infinity;
  if (seventh && !count(seventh)) return Infinity;
  let cost = outside ? 4 : 0;
  if (!count(fifth)) cost += seventh ? (inversion >= 2 ? 1.5 : 0.3) : 1.5;
  if (kind.leading && count(kind.leading) > 1) cost += 10;
  if (seventh && count(seventh) > 1) cost += 10;
  if (!seventh) {
    const doubled = kind.tones.find(tone => count(tone) > 1);
    if (kind.name === 'I64') cost += doubled && sameTone(doubled, fifth) ? 0 : 1;
    else if (kind.name === 'vii' || kind.name === 'ii') cost += doubled && sameTone(doubled, third) ? 0 : 0.6;
    else if (doubled && sameTone(doubled, third)) cost += inversion ? 1.2 : 1.5;
    else if (doubled && sameTone(doubled, fifth)) cost += 0.8;
    if (count(root) > 2) cost += 1;
  }
  if (alto === tenor) cost += 1.5;
  if (alto === soprano) cost += 2;
  // Each voice pulled towards the middle of its range, hard beyond the comfortable part.
  cost += Math.abs(alto - MIDDLE.alto) * 0.12 + Math.abs(tenor - MIDDLE.tenor) * 0.12 + Math.abs(bass - MIDDLE.bass) * 0.3;
  if (alto < 55 || alto > 74) cost += 2;
  if (tenor < 48 || tenor > 67) cost += 2;
  if (bass < 40 || bass > 62) cost += 2;
  if (bass < 43) cost += (43 - bass) * 0.15;
  if (soprano - alto > 9) cost += 0.6;
  if (tenor - bass > 19) cost += 1;
  return cost;
}

// ─────────────────────────────────────────────────────────── motion

/**
 * A note outside the chord (a passing or neighbour note, in any voice) moves on by step.
 * Held, or left by a leap, it costs.
 */
function resolutionCost(from: Candidate, to: Voicing): number {
  let cost = 0;
  for (let voice = 0; voice < 4; voice++) {
    if (from.tones[voice]) continue;
    const move = Math.abs(to[voice] - from.voicing[voice]);
    if (move < 1 || move > 2) cost += voice === 0 ? 1.5 : 4;
  }
  return cost;
}

/**
 * The chord changing, or not, where the new one falls. A hymn's harmony moves at the pace
 * of the beats: a chord changing between beats costs, one carried on within the bar is
 * cheap, one carried over the bar line costs a little.
 */
function rhythmCost(from: Candidate, to: Candidate, { level, beat, intoPhrase = 9 }: Moment): number {
  if (from.kind.name === to.kind.name && from.key.tonic === to.key.tonic) {
    // Short beats (quarters) usually each get a chord; long ones (6/8) often share one. Held into
    // a downbeat it works against the metre, except the tonic opening a phrase.
    const openingTonic = from.kind.name === 'I' && intoPhrase <= 1;
    const again = level === 'down' ? (openingTonic ? 1.2 : 2.5) : level === 'off' ? 0.6 : beat >= 1.5 - BEAT_EPS ? 0.3 : 1.5;
    // A new bass note (another inversion, another octave) livens a repeated chord.
    return from.voicing[3] === to.voicing[3] ? again : again * 0.5;
  }
  return progressionCost(from.kind.name, to.kind.name) + (level === 'off' ? 2.5 : 0);
}

/** Where the new chord falls, and whether a phrase has just ended (a new one starts freely). */
type Moment = Pick<MelodyEvent, 'level' | 'beat'> & {
  phraseStart?: boolean;
  /** Bars since the phrase began (0: its first bar). */
  intoPhrase?: number;
  /** Notes on to the end of the phrase (0: the phrase ends on this one). */
  toCadence?: number;
};

/** All four voices frozen on their notes from one beat to the next: rare in a good hymn book, where the harmony moves under a repeated melody note. */
function frozenCost({ level, beat }: Moment): number {
  if (level === 'off') return 0.3;
  return beat >= 1.5 - BEAT_EPS ? 1.2 : 2.5;
}

function transitionCost(from: Candidate, to: Candidate, at: Moment): number {
  const a = from.voicing;
  const b = to.voicing;
  let cost = rhythmCost(from, to, at) + resolutionCost(from, b);
  // Every voice frozen on its note, beat after beat, is dull: under a repeated melody note the harmony should move.
  if (from.kind === to.kind && from.inversion === to.inversion && a.every((pitch, index) => pitch === b[index])) cost += frozenCost(at);

  for (let upper = 0; upper < 4; upper++) {
    for (let lower = upper + 1; lower < 4; lower++) {
      const before = mod(a[upper] - a[lower], 12);
      const after = mod(b[upper] - b[lower], 12);
      const upperMove = b[upper] - a[upper];
      const lowerMove = b[lower] - a[lower];
      if (!upperMove || !lowerMove) continue;
      const perfect = (interval: number) => interval === 0 || interval === 7;
      if (perfect(before) && before === after) cost += Math.sign(upperMove) === Math.sign(lowerMove) ? 50 : 10;
    }
  }
  // Hidden fifths and octaves in the outer voices, the soprano leaping into them.
  const outer = mod(b[0] - b[3], 12);
  const sopranoMove = b[0] - a[0];
  const bassMove = b[3] - a[3];
  if ((outer === 0 || outer === 7) && Math.sign(sopranoMove) === Math.sign(bassMove) && sopranoMove && Math.abs(sopranoMove) > 2 && !at.phraseStart) cost += 0.8;

  // A cross relation: a note raised in one voice, its natural in another, one after the other.
  for (let voice = 0; voice < 4; voice++) {
    if (from.key.scale.includes(mod(a[voice] - from.key.tonic, 12))) continue;
    for (let other = 0; other < 4; other++) {
      if (other !== voice && mod(b[other] - a[voice], 12) === 11 && mod(a[voice] - b[voice], 12) !== 1 && !a.includes(b[other])) cost += 3;
    }
  }

  // Overlaps: a voice moving past where its neighbour just was. Following a neighbour that has leapt away is fine.
  const overlaps: Array<[mover: number, passed: number, up: boolean]> = [[1, 0, true], [1, 2, false], [2, 1, true], [2, 3, false], [3, 2, true]];
  let overlap = 0;
  for (const [mover, passed, up] of overlaps) {
    if (up ? b[mover] <= a[passed] : b[mover] >= a[passed]) continue;
    const leptAway = up ? b[passed] - a[passed] > 2 : a[passed] - b[passed] > 2;
    overlap = Math.max(overlap, leptAway || at.phraseStart ? 1 : 4);
  }
  cost += overlap;

  for (const voice of [1, 2]) {
    const leap = Math.abs(b[voice] - a[voice]);
    cost += leap * 0.25;
    if (leap > 5) cost += 1;
    if (leap > 7) cost += 3;
    if (leap > 12) cost += 10;
    if (leap === 6) cost += 3;
  }
  const bassLeap = Math.abs(bassMove);
  cost += bassLeap * 0.05;
  if (bassLeap >= 1 && bassLeap <= 2) cost -= 0.3;
  // Under a repeated melody note the bass moves.
  if (!sopranoMove && bassMove && at.level !== 'off') cost -= 0.6;
  if (sopranoMove && bassMove && Math.sign(sopranoMove) !== Math.sign(bassMove)) cost -= 0.5;
  else if (Math.abs(sopranoMove) > 2 && bassLeap > 2 && Math.sign(sopranoMove) === Math.sign(bassMove)) cost += 0.4;
  if (from.kind.tones[3] && from.inversion === 3 && !(bassMove === -1 || bassMove === -2)) cost += 4;
  if (from.kind.tones[3] && from.inversion === 2 && !(bassLeap >= 1 && bassLeap <= 2)) cost += 2;
  // The six-four: its bass stays for the dominant, and its upper voices fall by step.
  if (from.kind.name === 'I64' && bassMove !== 0) cost += 3;
  if (bassLeap > 12) cost += 5;
  // A melodic bass leaps by thirds, fourths, fifths and octaves; a sixth is awkward, a seventh or tritone unsingable.
  if (bassLeap === 6 || bassLeap === 10 || bassLeap === 11) cost += 8;
  else if (bassLeap === 8 || bassLeap === 9) cost += 2;

  // A cadence is approached through a pre-dominant: (ii6 / IV / V/V / I64) – V – I.
  const toCadence = at.toCadence ?? Infinity;
  if (to.kind.dominant && to.kind.name !== 'vii' && from.kind.name !== to.kind.name && toCadence <= 3) {
    const name = from.kind.name;
    cost += name === 'ii' || name === 'IV' || name === 'V/V' || name === 'I64' ? -1.5 : name === 'I' || name === 'vi' || name === 'iii' ? 1 : 0;
  }

  // A dominant's leading tone rises and its seventh falls, into the tonic chord.
  if (from.kind.dominant && (to.kind.name === 'I' || to.kind.name === 'vi')) {
    for (let voice = 0; voice < 4; voice++) {
      const tone = from.tones[voice];
      const move = b[voice] - a[voice];
      if (from.kind.leading && sameTone(tone, from.kind.leading) && move !== 1) cost += voice === 0 || voice === 3 ? 5 : 1;
      if (from.kind.tones[3] && sameTone(tone, from.kind.tones[3]) && !(move === -1 || move === -2)) cost += 5;
    }
  }
  return cost;
}

/** What a chord costs where it stands: the opening, before a cadence, a cadence, the end. */
function placeCost(candidate: Candidate, level: Level, toCadence: number, first: boolean, cadence: boolean, last: boolean, beforeLast: boolean): number {
  const name = candidate.kind.name;
  const tonicInBass = name === 'I' && candidate.inversion === 0;
  let cost = 0;
  // The six-four is a strong-beat chord, on its way to the dominant of a cadence (a note or two before it).
  if (name === 'I64') cost += (level === 'off' ? 6 : level === 'beat' ? 0.6 : 0) + (toCadence >= 1 && toCadence <= 2 ? 0 : 5);
  // The final cadence is a perfect one: the dominant in root position, then the tonic.
  if (beforeLast) cost += candidate.kind.dominant && candidate.inversion === 0 && name !== 'vii' ? 0 : name === 'IV' || name === 'ii' ? 2 : 3;
  if (first) cost += tonicInBass ? 0 : name === 'V' && candidate.inversion === 0 ? 1.5 : 3;
  if (last) cost += tonicInBass ? 0 : 20;
  else if (cadence) {
    cost += tonicInBass ? 0 : (name === 'V' && candidate.inversion === 0) ? 0.8 : 4;
  }
  return cost;
}

/** A seeded random number in [0, 1), the same for the same inputs. */
function wobble(seed: number, slot: number, name: string): number {
  let hash = (seed * 2654435761) ^ (slot * 40503);
  for (const char of name) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  hash = Math.imul(hash ^ (hash >>> 15), 2246822507);
  hash = Math.imul(hash ^ (hash >>> 13), 3266489909);
  return ((hash ^ (hash >>> 16)) >>> 0) / 4294967296;
}

// ─────────────────────────────────────────────────────────── carrying a chord on

/** How many scale steps a pitch is above the tonic nearest middle C (counting octaves), or null when it is not in the scale. */
function stepsOf(midi: number, key: Tonality): number | null {
  const relative = midi - key.tonic;
  const at = key.scale.indexOf(mod(relative, 12));
  return at < 0 ? null : at + 7 * Math.floor(relative / 12);
}

/** A pitch of the scale moved by `steps` scale steps. */
function stepBy(midi: number, steps: number, key: Tonality): number {
  const relative = mod(midi - key.tonic, 12);
  const next = key.scale.indexOf(relative) + steps;
  return midi - relative + 12 * Math.floor(next / 7) + key.scale[mod(next, 7)];
}

/** The voices in order, close enough, and the alto and tenor in range. */
function fits([soprano, alto, tenor, bass]: Voicing): boolean {
  return soprano >= alto && alto >= tenor && tenor > bass && soprano - alto <= 12 && alto - tenor <= 12
    && alto >= RANGE.alto[0] && alto <= RANGE.alto[1] && tenor >= RANGE.tenor[0] && tenor <= RANGE.tenor[1];
}

/** Inner voices that can move with the soprano, and what doing so costs: the alto in thirds and sixths under it is the hymn-book way. */
const FOLLOWING: Array<[voices: number[], cost: number]> = [[[1], -0.5], [[1, 2], -0.3], [[2], -0.1]];

/**
 * What the lower voices can sing under a melody note without a chord of their own: their
 * notes again, or the alto and tenor stepping with the soprano in thirds and sixths, the
 * bass held. Between beats the soprano may sing a note outside the chord (a passing or
 * neighbour note, reached by step); on a beat only a chord tone.
 */
function carried(from: Candidate, soprano: number, at: Moment, melisma = false): Candidate[] {
  const { level } = at;
  const { key, kind } = from;
  const classes = kind.tones.map(tone => tonePitchClass(tone, key));
  const toneOf = (midi: number) => kind.tones[classes.indexOf(mod(midi, 12))];
  const sopranoTone = toneOf(soprano);
  const move = Math.abs(soprano - from.voicing[0]);
  const step = move >= 1 && move <= 2;
  // Over a melisma the lower voices hold whatever the soprano does.
  if (!sopranoTone && (level !== 'off' || !step) && !melisma) return [];
  const out: Candidate[] = [];
  // On a beat, carrying the chord on is repeating it: it costs as much (more if nothing moves at all).
  const onBeat = level !== 'off' && !melisma;
  const again = onBeat ? rhythmCost(from, from, at) : 0;
  const add = (voicing: Voicing, cost: number) => {
    if (!fits(voicing)) return;
    if (onBeat) cost += again + (voicing.every((pitch, voice) => pitch === from.voicing[voice]) ? frozenCost(at) : 0);
    const tones = voicing.map((midi, voice) => (voice === 0 ? sopranoTone : midi === from.voicing[voice] ? from.tones[voice] : toneOf(midi)));
    out.push({ ...from, voicing, tones, cost: cost + (sopranoTone ? 0 : step ? 1 : 3) + (voicing[0] === voicing[1] ? 2 : 0) + (voicing[1] === voicing[2] ? 1.5 : 0) + resolutionCost(from, voicing) });
  };
  add([soprano, from.voicing[1], from.voicing[2], from.voicing[3]], 0);

  // The alto and tenor moving with the soprano, as many scale steps, keeping their thirds and sixths under it.
  const before = stepsOf(from.voicing[0], key);
  const after = stepsOf(soprano, key);
  if (before === null || after === null) return out;
  const steps = after - before;
  if (!steps || Math.abs(steps) > 4) return out;
  for (const [voices, cost] of melisma ? FOLLOWING.slice(0, 1) : FOLLOWING) {
    const voicing: Voicing = [soprano, from.voicing[1], from.voicing[2], from.voicing[3]];
    const parallel = voices.every(voice => {
      const below = mod(from.voicing[0] - from.voicing[voice], 12);
      if (![3, 4, 8, 9].includes(below) || stepsOf(from.voicing[voice], key) === null) return false;
      voicing[voice] = stepBy(from.voicing[voice], steps, key);
      // A leap lands on chord tones only; a step may pass through a note outside the chord.
      return Math.abs(steps) === 1 || (!!sopranoTone && !!toneOf(voicing[voice]));
    });
    if (!parallel) continue;
    // Alto and tenor together must not move in fifths or octaves with each other.
    if (voices.length === 2 && [0, 7].includes(mod(voicing[1] - voicing[2], 12))) continue;
    const leaps = voices.reduce((sum, voice) => sum + Math.abs(voicing[voice] - from.voicing[voice]), 0) * 0.08;
    // Stepping away from a chord tone while the soprano keeps to the chord is a needless dissonance.
    const needless = sopranoTone && voices.some(voice => !toneOf(voicing[voice])) ? 1.5 : 0;
    add(voicing, cost + leaps + needless);
  }
  return out;
}

// ─────────────────────────────────────────────────────────── the search

/** How many of the best paths the search keeps at each note. */
const BEAM = 160;

/** What a path remembers of itself, for what costs more than one chord back. */
interface Trail {
  /** On how many beats in a row the alto, tenor and bass have sung the same note. */
  held: [number, number, number];
  /** The bass's last move, in semitones (0: it held). */
  bassMove: number;
  /** The chord before the present one. */
  before: string;
}

interface Step { state: Candidate; score: number; back: number; trail: Trail }

const START: Trail = { held: [0, 0, 0], bassMove: 0, before: '' };

/**
 * Costs that look further back along the path: an inner voice stuck on one note for bar
 * after bar, the bass on one note a third time, two bass leaps the same way or a leap not
 * turned back by step, and two chords rocking back and forth (I–V–I–V).
 */
/** A beat that counts for how long a voice has held: every beat of a simple metre; in a compound one (6/8), every bar. */
function counted(at: Moment, melisma: boolean): boolean {
  return !melisma && (at.level === 'down' || (at.level === 'beat' && at.beat < 1.5 - BEAT_EPS));
}

function historyCost({ state: from, trail }: Step, to: Candidate, at: Moment, melisma: boolean): number {
  if (!counted(at, melisma)) return 0;
  let cost = 0;
  for (let voice = 0; voice < 2; voice++) {
    if (to.voicing[voice + 1] === from.voicing[voice + 1] && trail.held[voice] >= 3) cost += 0.5 * (trail.held[voice] - 2);
  }
  const move = to.voicing[3] - from.voicing[3];
  if (!move && trail.held[2] >= 1) cost += 1.5;
  const before = trail.bassMove;
  if (Math.abs(move) > 2 && Math.abs(before) > 2 && Math.sign(move) === Math.sign(before) && Math.abs(move) !== 12) cost += 1.5;
  if (Math.abs(before) > 4 && Math.abs(before) !== 12 && move && !(Math.sign(move) !== Math.sign(before) && Math.abs(move) <= 2)) cost += 1;
  const rocking = new Set([from.kind.name, to.kind.name]);
  if (from.kind.name !== to.kind.name && trail.before === to.kind.name && rocking.has('I') && (rocking.has('V') || rocking.has('V7'))) cost += 1;
  return cost;
}

function nextTrail({ state: from, trail }: Step, to: Candidate, at: Moment, melisma: boolean): Trail {
  const onBeat = counted(at, melisma);
  const held = trail.held.map((count, voice) => (to.voicing[voice + 1] !== from.voicing[voice + 1] ? 0 : onBeat ? count + 1 : count)) as Trail['held'];
  const move = to.voicing[3] - from.voicing[3];
  return { held, bassMove: move || (onBeat ? 0 : trail.bassMove), before: from.kind.name !== to.kind.name ? from.kind.name : trail.before };
}

function choose(events: MelodyEvent[], mode: HarmonyMode, variation: number): Candidate[] | string {
  const history: Step[][] = [];
  let layer: Step[] = [];
  // The same melody note in the same key has the same chords: worked out once.
  const known = new Map<string, Candidate[]>();
  const chordsFor = (midi: number, key: Tonality) => {
    const id = `${midi} ${key.key} ${key.mode}`;
    let found = known.get(id);
    if (!found) {
      found = candidates(midi, key, true);
      if (!found.length) found = candidates(midi, key, false);
      known.set(id, found);
    }
    return found;
  };
  const last = events.length - 1;
  let phraseBar = 0;
  // How many notes on to the next phrase end, from each note.
  const toCadence = events.map((_, index) => {
    const next = events.findIndex((event, at) => at >= index && event.cadence);
    return next < 0 ? Infinity : next - index;
  });
  for (const [index, event] of events.entries()) {
    const key = tonality(event.key, mode);
    if (index === 0 || events[index - 1].cadence) phraseBar = event.measure;
    const moment: Moment = { ...event, phraseStart: !!events[index - 1]?.cadence, intoPhrase: event.measure - phraseBar, toCadence: toCadence[index] };
    const place = (candidate: Candidate) => placeCost(candidate, event.level, toCadence[index], index === 0, event.cadence, index === last, index === last - 1 && events.length > 2);
    const fresh = event.melisma ? [] : chordsFor(event.midi, key);
    const next: Step[] = [];
    for (const candidate of fresh) {
      const own = candidate.cost + place(candidate) + (variation ? wobble(variation, index, `${candidate.kind.name}${candidate.inversion}`) * 2.5 : 0);
      let score = layer.length ? Infinity : 0;
      let back = -1;
      for (let at = 0; at < layer.length; at++) {
        const total = layer[at].score + transitionCost(layer[at].state, candidate, moment) + historyCost(layer[at], candidate, moment, false);
        if (total < score) {
          score = total;
          back = at;
        }
      }
      next.push({ state: candidate, score: score + own, back, trail: back < 0 ? START : nextTrail(layer[back], candidate, moment, false) });
    }
    for (let at = 0; at < layer.length; at++) {
      const previous = layer[at].state;
      if (previous.key.key !== key.key || previous.key.mode !== key.mode) continue;
      for (const state of carried(previous, event.midi, moment, event.melisma)) {
        next.push({ state, score: layer[at].score + state.cost + place(state) + historyCost(layer[at], state, moment, event.melisma), back: at, trail: nextTrail(layer[at], state, moment, event.melisma) });
      }
    }
    if (!next.length) return `the melody note in bar ${event.measure + 1} is too low to put three voices under it`;
    layer = next.sort((a, b) => a.score - b.score).slice(0, BEAM);
    history.push(layer);
  }
  if (!history.length) return 'the melody has no notes';
  const path: Candidate[] = [];
  for (let index = history.length - 1, at = 0; index >= 0; index--) {
    path.unshift(history[index][at].state);
    at = history[index][at].back;
  }
  return path;
}

// ─────────────────────────────────────────────────────────── writing it out

const WRITTEN: Array<[beats: number, duration: Duration, dotted: boolean]> = [
  [6, '1', true], [4, '1', false], [3, '2', true], [2, '2', false], [1.5, '4', true], [1, '4', false], [0.75, '8', true], [0.5, '8', false], [0.25, '16', false],
];

function writtenAs(beats: number): { duration: Duration; dotted: boolean } | null {
  const found = WRITTEN.find(([length]) => Math.abs(length - beats) < BEAT_EPS);
  return found ? { duration: found[1], dotted: found[2] } : null;
}

/** Held notes tied to the one before them become one longer note, where one note value says it. */
function joinHeld(notes: Note[]): Note[] {
  const out: Note[] = [];
  for (const note of notes) {
    const previous = out[out.length - 1];
    if (previous && previous.tie && !previous.isRest && !previous.triplet && !note.triplet
      && previous.noteName === note.noteName && previous.accidental === note.accidental && previous.octave === note.octave) {
      const joined = writtenAs(noteDurationBeats(previous) + noteDurationBeats(note));
      if (joined) {
        out[out.length - 1] = {
          ...previous,
          ...joined,
          tie: note.tie || undefined,
          ...(note.marks?.includes('fermata') ? { marks: [...new Set([...(previous.marks ?? []), 'fermata' as const])] } : {}),
        };
        if (!out[out.length - 1].tie) delete out[out.length - 1].tie;
        continue;
      }
    }
    out.push(note);
  }
  return out;
}

function voiceNote(event: MelodyEvent, pitch: Pick<Note, 'noteName' | 'accidental' | 'octave'> | null): Note {
  const { note } = event;
  return {
    id: genId(),
    noteName: pitch?.noteName ?? 'B',
    accidental: pitch?.accidental ?? '',
    octave: pitch?.octave ?? 4,
    duration: note.duration,
    dotted: note.dotted,
    isRest: !pitch,
    ...(note.triplet ? { triplet: true } : {}),
    ...(event.sung && note.dynamic ? { dynamic: note.dynamic } : {}),
    ...(note.marks?.includes('fermata') ? { marks: ['fermata'] } : {}),
  };
}

/** Alto, tenor and bass for the score's soprano (or top part). */
export function harmonize(sheet: Sheet, options: HarmonizeOptions = {}): HarmonizeResult {
  const part = melodyPart(sheet);
  if (!part) return { ok: false, error: 'The score has no melody to harmonise' };
  const events = melodyEvents(sheet, part);
  const sung = events.filter(event => event.sung || event.melisma);
  if (!events.some(event => event.sung)) return { ok: false, error: 'Write the soprano first: there are no notes to put chords under' };
  const mode = options.mode ?? guessMode(sheet);
  const chosen = choose(sung, mode, Math.trunc(options.variation ?? 0));
  if (typeof chosen === 'string') return { ok: false, error: `Could not harmonise: ${chosen}` };

  const bars = sheet.staves[part.staffIndex].measures.length;
  const notes: Note[][][] = [0, 1, 2].map(() => Array.from({ length: bars }, () => []));
  let sungIndex = -1;
  let current: Candidate | null = null;
  for (const event of events) {
    if (event.rest) {
      current = null;
      for (const voice of notes) voice[event.measure].push(voiceNote(event, null));
      continue;
    }
    const before = current;
    if (event.sung || event.melisma) current = chosen[++sungIndex];
    if (!current) continue;
    for (let voice = 0; voice < 3; voice++) {
      const bar = notes[voice][event.measure];
      const last = bar[bar.length - 1] ?? notes[voice][event.measure - 1]?.at(-1);
      // Held over a tie or a melisma, unless the voice moves with the soprano.
      const held = !event.sung && before?.voicing[voice + 1] === current.voicing[voice + 1];
      if (held && last && !last.isRest) last.tie = true;
      bar.push(voiceNote(event, spell(current.voicing[voice + 1], current.tones[voice + 1], current.key)));
    }
  }
  const [alto, tenor, bass] = notes.map(voice => voice.map(bar => ({ id: genId(), notes: joinHeld(bar) })));
  return {
    ok: true,
    harmony: { alto, tenor, bass, mode, chords: chosen.map(candidate => chordLabel(candidate.kind, candidate.inversion, mode)).filter((label, index, all) => label !== all[index - 1]) },
  };
}

// ─────────────────────────────────────────────────────────── into the score

/**
 * The score with these alto, tenor and bass parts: each replaces the part that sings
 * the role, or goes on a new staff of its own, in S-A-T-B order. Other parts stay.
 */
export function withLowerParts(sheet: Sheet, parts: Pick<Harmony, 'alto' | 'tenor' | 'bass'>): Sheet {
  let next = sheet;
  for (const role of ['alto', 'tenor', 'bass'] as const) {
    if (partForRole(next, role)) continue;
    const later = next.staves.findIndex(staff => staff.choirVoice && CHOIR_VOICES.indexOf(staff.choirVoice) > CHOIR_VOICES.indexOf(role));
    next = equalizeMeasureCounts(insertStaff(next, createEmptyStaff(choirVoiceClef(role), role), later > 0 ? later - 1 : next.staves.length - 1));
  }
  const updates = (['alto', 'tenor', 'bass'] as const).map(role => {
    const part = partForRole(next, role)!;
    return { staffId: part.staffId, voice: part.voice, measures: parts[role] };
  });
  return replaceStaffVoices(next, updates).sheet;
}
