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
 *    a double bar, the end; else a line of the words ending on a long note, or a long note
 *    closing its bar). A full stop in the words asks for a full close, a comma allows a half one.
 *
 * 4. The search remembers a little of each path (how long a voice has held its note, the
 *    bass's last leap, the chord before) and keeps the best finished paths, judged again
 *    as whole pieces: chord variety per phrase, cadences that differ, one high point in
 *    the bass, about a quarter to two fifths of the chords inverted. Then, as an arranger
 *    revises, each short stretch is searched again and kept where the whole improves.
 *
 * Besides the key's own chords: borrowed dominants (V/V, V/vi, V7/IV, V/ii; in minor V/V,
 * V7/iv), the cadential and the passing six-four, a major tonic ending a minor piece, and
 * a phrase moving to a neighbouring key (the dominant, subdominant or relative key) where
 * the melody sings that key's notes, through a chord both keys share, ending at home.
 *
 * The costs are part set by hand, part measured: which chord real chorale settings put under
 * each note of the scale, and which follows which (`harmonize-habits.ts`).
 *
 * `ornamented` adds what a hymn book prints for the choir to enjoy: a 4–3 suspension (or
 * a passing seventh) at cadences, and passing notes between notes a third apart.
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
import { HABITS } from './harmonize-habits';
import { partForRole, scoreParts, type Part } from './parts';

export type HarmonyMode = 'major' | 'minor';

export interface HarmonizeOptions {
  /** Major or minor; left out: guessed from the melody's last note. */
  mode?: HarmonyMode;
  /** 0: the best harmony. Any other number: another good one, the same each time. */
  variation?: number;
  /** With suspensions at cadences and passing notes in the lower voices; left out: plain, note for note. */
  ornamented?: boolean;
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
  /** The chords it leads to, its leading tone rising and its seventh falling into them (dominants and borrowed dominants). */
  resolves?: string[];
  /** Only the last chord of the piece (the major tonic ending a minor piece). */
  final?: boolean;
}

const t = (degree: number, alter = 0): Tone => (alter ? { degree, alter } : { degree });

const MAJOR_CHORDS: ChordKind[] = [
  { name: 'I', tones: [t(0), t(2), t(4)], inversions: [0, 1], cost: 0 },
  { name: 'ii', tones: [t(1), t(3), t(5)], inversions: [0, 1], cost: 0.6 },
  { name: 'iii', tones: [t(2), t(4), t(6)], inversions: [0], cost: 1.6 },
  { name: 'IV', tones: [t(3), t(5), t(0)], inversions: [0, 1], cost: 0.2 },
  { name: 'V', tones: [t(4), t(6), t(1)], inversions: [0, 1, 2], cost: 0.1, leading: t(6), dominant: true, resolves: ['I', 'vi'] },
  { name: 'V7', tones: [t(4), t(6), t(1), t(3)], inversions: [0, 1, 2, 3], cost: 0.6, leading: t(6), dominant: true, resolves: ['I', 'vi'] },
  { name: 'I64', tones: [t(0), t(2), t(4)], inversions: [2], cost: 0.6 },
  { name: 'vi', tones: [t(5), t(0), t(2)], inversions: [0], cost: 0.6 },
  { name: 'vii', tones: [t(6), t(1), t(3)], inversions: [1], cost: 1.4, leading: t(6), dominant: true, resolves: ['I'] },
  // Borrowed dominants: of V, vi, IV and ii.
  { name: 'V/V', tones: [t(1), t(3, 1), t(5)], inversions: [0, 1], cost: 1.6, leading: t(3, 1), resolves: ['V', 'V7', 'I64'] },
  { name: 'V/vi', tones: [t(2), t(4, 1), t(6)], inversions: [0, 1], cost: 1.9, leading: t(4, 1), resolves: ['vi'] },
  { name: 'V7/IV', tones: [t(0), t(2), t(4), t(6, -1)], inversions: [0, 1, 2, 3], cost: 2, leading: t(2), resolves: ['IV'] },
  { name: 'V/ii', tones: [t(5), t(0, 1), t(2)], inversions: [0, 1], cost: 2, leading: t(0, 1), resolves: ['ii'] },
];

const MINOR_CHORDS: ChordKind[] = [
  { name: 'I', tones: [t(0), t(2), t(4)], inversions: [0, 1], cost: 0 },
  { name: 'ii', tones: [t(1), t(3), t(5)], inversions: [1], cost: 0.8 },
  { name: 'iii', tones: [t(2), t(4), t(6)], inversions: [0, 1], cost: 0.9 },
  { name: 'IV', tones: [t(3), t(5), t(0)], inversions: [0, 1], cost: 0.2 },
  { name: 'V', tones: [t(4), t(6, 1), t(1)], inversions: [0, 1, 2], cost: 0.1, leading: t(6, 1), dominant: true, resolves: ['I', 'vi', 'I+'] },
  { name: 'V7', tones: [t(4), t(6, 1), t(1), t(3)], inversions: [0, 1, 2, 3], cost: 0.6, leading: t(6, 1), dominant: true, resolves: ['I', 'vi', 'I+'] },
  { name: 'I64', tones: [t(0), t(2), t(4)], inversions: [2], cost: 0.6 },
  { name: 'vi', tones: [t(5), t(0), t(2)], inversions: [0], cost: 0.5 },
  { name: 'VII', tones: [t(6), t(1), t(3)], inversions: [0], cost: 1.2 },
  // The minor dominant, of the natural minor: where the tune comes down through its plain seventh.
  { name: 'v', tones: [t(4), t(6), t(1)], inversions: [0, 1], cost: 1 },
  { name: 'vii', tones: [t(6, 1), t(1), t(3)], inversions: [1], cost: 1.4, leading: t(6, 1), dominant: true, resolves: ['I', 'I+'] },
  // Borrowed dominants: of V and of iv (VII is already the dominant of III).
  { name: 'V/V', tones: [t(1), t(3, 1), t(5, 1)], inversions: [0, 1], cost: 1.8, leading: t(3, 1), resolves: ['V', 'V7', 'I64'] },
  { name: 'V7/iv', tones: [t(0), t(2, 1), t(4), t(6)], inversions: [0, 1, 2, 3], cost: 2, leading: t(2, 1), resolves: ['IV'] },
  // The Tierce de Picardy: a minor piece ending on the major tonic.
  { name: 'I+', tones: [t(0), t(2, 1), t(4)], inversions: [0], cost: 0, final: true },
];

/** How the chord is printed for the user, in the mode's case (ii, iv, V7, vii°6 …). */
function chordLabel(kind: ChordKind, inversion: number, mode: HarmonyMode): string {
  const minorNames: Record<string, string> = { I: 'i', I64: 'i', 'I+': 'I', ii: 'ii°', iii: 'III', IV: 'iv', vi: 'VI', vii: 'vii°' };
  const majorNames: Record<string, string> = { I64: 'I', vii: 'vii°' };
  const name = (mode === 'minor' ? minorNames : majorNames)[kind.name] ?? kind.name;
  if (!inversion) return name;
  // Figures go after the chord, before what it is borrowed from: V65, V43/IV, V/vi6 is written V6/vi.
  const [chord, of] = name.split('/');
  const figure = chord.endsWith('7') ? ['7', '65', '43', '42'][inversion] : ['', '6', '64'][inversion];
  return `${chord.replace(/7$/, '')}${figure}${of ? `/${of}` : ''}`;
}

/**
 * How well chord `to` follows chord `from` (0 best), after how often each move comes in
 * Bach's chorales and in hymn books: the dominant to the tonic, pre-dominants to the dominant,
 * falling fifths and thirds (I–vi–IV–ii–V–I) are cheap; moving backwards (V–IV, V–ii) is dear.
 * Unlisted: 3.
 */
const PROGRESSION: Record<string, Record<string, number>> = {
  I64: { V: 0, V7: 0 },
  I: { I: 2, ii: 1.1, iii: 1.8, IV: 0.5, V: 0.5, V7: 1, v: 0.9, vi: 0.8, vii: 1.3, VII: 2, 'V/V': 1.4, 'V/vi': 1.6, 'V7/IV': 1.2, 'V7/iv': 1.2, 'V/ii': 1.8 },
  ii: { V: 0, V7: 0, I64: 0.2, vii: 0.5, IV: 2, ii: 1.5, I: 3, 'V/V': 1.5 },
  iii: { vi: 0, IV: 0.4, ii: 1.2, I: 2, V: 2.5, v: 1.5, 'V/ii': 1.2, 'V7/IV': 1.5 },
  IV: { V: 0.3, V7: 0.3, I64: 0.4, I: 0.8, ii: 0.6, vii: 0.9, IV: 1.5, vi: 2.5, v: 1.6, 'V/V': 1.2 },
  // The minor dominant moves on down (to VI or iv) rather than home.
  v: { vi: 0.3, IV: 0.5, I: 1.2, iii: 1.2, VII: 1.5, ii: 2, V: 2 },
  V: { I: 0, vi: 1, V7: 0.5, V: 1.5, IV: 4, ii: 5, iii: 2.5, vii: 3, 'V/V': 5, 'V/vi': 1.8, 'V7/IV': 2.5 },
  V7: { I: 0, vi: 1.2, V: 5, 'V/V': 6 },
  vi: { ii: 0.2, IV: 0.3, V: 1, V7: 1.2, v: 1.4, iii: 1.8, I: 1.2, vi: 2, 'V/V': 1, 'V/ii': 1.4 },
  vii: { I: 0, iii: 2.5, vi: 3 },
  VII: { iii: 0.3, I: 1.5, vi: 2, V: 3, v: 1.5 },
  'V/V': { V: 0, V7: 0, I64: 0.3, I: 4 },
  'V/vi': { vi: 0, IV: 3 },
  'V7/IV': { IV: 0, ii: 3 },
  'V7/iv': { IV: 0 },
  'V/ii': { ii: 0, V: 3 },
};

function progressionCost(from: string, to: string, mode: HarmonyMode = 'major'): number {
  if (to === 'I+') return progressionCost(from, 'I', mode);
  const known = HABITS[mode].next[from];
  if (!known || from === to) return handCost(from, to);
  return (1 - HABIT_NEXT) * handCost(from, to) + HABIT_NEXT * (known[to] ?? UNHEARD);
}

/** The progression table's cost, set by hand. */
function handCost(from: string, to: string): number {
  const row = PROGRESSION[from];
  if (!row) return 3;
  // A borrowed dominant or a six-four that goes anywhere but where it leads sounds wrong.
  return row[to] ?? (from === 'I64' || from.includes('/') ? 8 : from === 'V7' || from === 'vii' ? 6 : 3);
}

// ─────────────────────────────────────────────────────────── key

/** How far the measured habits (harmonize-habits.ts) count beside the costs set by hand, 0 to 1. */
const HABIT_UNDER = 0.7;
const HABIT_NEXT = 0.5;
/** What a chord or a move the habits do not know costs. */
const UNHEARD = 5;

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

const sameKey = (a: Tonality, b: Tonality) => a.key === b.key && a.mode === b.mode;

/** The pitch classes a key's melodies use: its scale, and in minor the raised sixth and seventh too. */
function keyPitchClasses(key: Tonality): number[] {
  const classes = key.scale.map(step => mod(key.tonic + step, 12));
  return key.mode === 'minor' ? [...classes, mod(key.tonic + 9, 12), mod(key.tonic + 11, 12)] : classes;
}

/** The keys a piece may move to for a phrase: the dominant, the subdominant and the relative key. */
function neighbourKeys(home: Tonality): Tonality[] {
  return home.mode === 'major'
    ? [tonality(home.key + 1, 'major'), tonality(home.key - 1, 'major'), tonality(home.key, 'minor')]
    : [tonality(home.key, 'major'), tonality(home.key + 1, 'minor'), tonality(home.key - 1, 'minor')];
}

/** A key's name, as a chord list shows a move to it: "G", "e", "Bb". */
function keyName(key: Tonality): string {
  const name = LETTERS[key.letter];
  const shift = mod(key.tonic - NATURAL[name] + 6, 12) - 6;
  const written = `${name}${shift > 0 ? '#'.repeat(shift) : 'b'.repeat(-shift)}`;
  return key.mode === 'minor' ? written.toLowerCase() : written;
}

/** What a chord is called in another key, if it is one of that key's own chords there (a pivot chord). */
const pivots = new WeakMap<Candidate, Map<string, string | null>>();

function pivotName(candidate: Candidate, key: Tonality): string | null {
  let known = pivots.get(candidate);
  if (!known) pivots.set(candidate, (known = new Map()));
  const id = `${key.key} ${key.mode}`;
  if (!known.has(id)) known.set(id, findPivot(candidate, key));
  return known.get(id)!;
}

function findPivot(candidate: Candidate, key: Tonality): string | null {
  const classes = new Set(candidate.voicing.map(midi => mod(midi, 12)));
  if (candidate.tones.some(tone => !tone)) return null;
  for (const kind of key.mode === 'major' ? MAJOR_CHORDS : MINOR_CHORDS) {
    if (kind.name.includes('/') || kind.final || kind.name === 'I64') continue;
    const own = kind.tones.map(tone => tonePitchClass(tone, key));
    if (own.length === candidate.kind.tones.length && own.every(pc => classes.has(pc)) && [...classes].every(pc => own.includes(pc))) return kind.name;
  }
  return null;
}

function tonePitchClass(tone: Tone, key: Tonality): number {
  return mod(key.tonic + key.scale[tone.degree] + (tone.alter ?? 0), 12);
}

/** A MIDI pitch written on the letter of its scale degree, as notes are stored (the key signature applies). */
function spell(midi: number, tone: Tone | undefined, key: Tonality, signature: number): Pick<Note, 'noteName' | 'accidental' | 'octave'> {
  if (tone) {
    const name = LETTERS[mod(key.letter + tone.degree, 7)];
    const shift = mod(midi - NATURAL[name] + 6, 12) - 6;
    if (Math.abs(shift) <= 1) {
      const sounding: Accidental = shift === 1 ? '#' : shift === -1 ? 'b' : '';
      // Written against the key signature of the score, whatever key the music has moved to.
      const written = keySignatureAccidentalFor(name, signature);
      const accidental: Accidental = sounding === written ? '' : sounding === '' ? 'n' : sounding;
      return { noteName: name, accidental, octave: Math.floor((midi - shift) / 12) - 1 };
    }
  }
  const note = midiToNoteInKey(midi, signature);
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
  /** The phrase ends a sentence of the words (a full stop, "!" or "?"): it wants a full close. */
  stop?: boolean;
  /** Where in its bar the note ends, in quarters. */
  end: number;
  /** On the downbeat, or the middle of a bar of four beats (the third beat of 4/4): where a six-four may stand. */
  strong: boolean;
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
      const bar = fullBar(sheet, index);
      const strong = level === 'down' || (level === 'beat' && Math.round(bar / beat) === 4 && Math.abs(at - bar / 2) < BEAT_EPS);
      events.push({ measure: index, note, rest, midi, key, tiedOver, sung: !rest && !tiedOver && (syllable || afterRest), melisma: !rest && !tiedOver && !syllable && !afterRest, level, beat, cadence: false, strong, end: at + beats });
      at += beats;
    }
  });
  // Where phrases end: a fermata, a rest or a double bar after, the end of the piece; else a
  // line of the words ending (a comma, a full stop) on a note of a beat or more and longer than
  // the usual ones, or a note twice the usual length ending its bar (or followed by the
  // next line's upbeat, or, without words, four bars into its line); a phrase two bars or more.
  const bars = staff.measures;
  const lengths = events.filter(event => event.sung).map(event => noteDurationBeats(event.note)).sort((a, b) => a - b);
  const usual = lengths[Math.floor(lengths.length / 2)] ?? 1;
  // A tune that starts with an upbeat starts its other lines with one: a line may end that much before the bar line.
  const upbeat = pickupBeats(sheet);
  let phraseFrom = 0;
  let beatsIn = 0; // quarters since the line began
  for (let index = 0; index < events.length; index++) {
    const event = events[index];
    beatsIn += noteDurationBeats(event.note);
    if (event.rest) continue;
    const next = events[index + 1];
    const lastInBar = !next || next.measure !== event.measure;
    const barEnds = lastInBar && (bars[event.measure]?.doubleBar || bars[event.measure]?.repeatEnd || bars[event.measure + 1]?.repeatStart);
    // The whole held note: from its syllable to the end of its ties.
    let start = index;
    while (start > 0 && events[start].tiedOver) start--;
    const held = events.slice(start, index + 1).reduce((sum, each) => sum + noteDurationBeats(each.note), 0);
    const tiesOn = !!event.note.tie && next && !next.rest;
    const words = noteLyrics(events[start].note)[0] ?? '';
    const line = !tiesOn && held >= event.beat - BEAT_EPS && held >= 1.5 * usual - BEAT_EPS && /[.,;:!?…]["”»’)]*$/.test(words.trim());
    const beforeUpbeat = upbeat > 0 && Math.abs(event.end - (fullBar(sheet, event.measure) - upbeat)) < BEAT_EPS;
    const fourBars = beatsIn >= 4 * fullBar(sheet, event.measure) - BEAT_EPS && fullBar(sheet, event.measure) > 0;
    const long = !tiesOn && (lastInBar || beforeUpbeat || (!hasWords && fourBars)) && held >= 2 * usual - BEAT_EPS && held >= 2 * event.beat - BEAT_EPS;
    const room = event.measure - phraseFrom >= 1;
    if (!next || next.rest || event.note.marks?.includes('fermata') || barEnds || (room && (line || long))) {
      phraseFrom = event.measure + 1;
      beatsIn = 0;
      // The chord of a held note's phrase end is the one it was sung on.
      let sung = index;
      while (sung > 0 && !events[sung].sung) sung--;
      events[sung].cadence = true;
      events[sung].stop = /[.!?…]["”»’)]*$/.test(words.trim());
    }
  }
  return events;
}

function fullBar(sheet: Sheet, index = 0): number {
  const time = timeAt(sheet, index);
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
  /** The chord before carried on (sung again, or its inner voices stepping with the soprano). */
  carried?: boolean;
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
    if (inversion === 2) cost += doubled && sameTone(doubled, fifth) ? 0 : 1;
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
/** A dominant triad over its fifth: only as a passing chord, the bass stepping through it on a weak beat. */
function isPassingSixFour(candidate: Candidate): boolean {
  return candidate.inversion === 2 && candidate.kind.tones.length === 3 && candidate.kind.name !== 'I64';
}

/** The chord tone a pitch is in a candidate's chord, if it is one (an ornament's note may not be). */
function toneIn(candidate: Candidate, midi: number): Tone | undefined {
  const at = candidate.kind.tones.findIndex(tone => tonePitchClass(tone, candidate.key) === mod(midi, 12));
  if (at >= 0) return candidate.kind.tones[at];
  const degree = stepsOf(midi, candidate.key);
  return degree === null ? undefined : t(mod(degree, 7));
}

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
function rhythmCost(from: Candidate, to: Candidate, { level, beat, intoPhrase = 9, phraseStart, toCadence = Infinity }: Moment): number {
  if (from.kind.name === to.kind.name && sameKey(from.key, to.key)) {
    // Short beats (quarters) usually each get a chord; long ones (6/8) often share one. Held into
    // a downbeat it works against the metre, except the tonic opening a phrase.
    const openingTonic = from.kind.name === 'I' && intoPhrase <= 1;
    const again = level === 'down' ? (openingTonic ? 1.2 : 2.5) : level === 'off' ? 0.6 : beat >= 1.5 - BEAT_EPS ? 0.3 : 1.5;
    // A new bass note (another inversion, another octave) livens a repeated chord.
    return from.voicing[3] === to.voicing[3] ? again : again * 0.5;
  }
  if (!sameKey(from.key, to.key)) {
    // Into another key through a chord both keys share; without one, only where a phrase starts.
    const pivot = pivotName(from, to.key);
    return (pivot ? progressionCost(pivot, to.kind.name, to.key.mode) + (from.key.key === to.key.key ? 1 : 2.5) : phraseStart ? 1.5 : 5) + (level === 'off' ? 2.5 : 0);
  }
  // Off the beat a new chord is a stumble, but for the dominant arriving just before a phrase ends.
  return progressionCost(from.kind.name, to.kind.name, to.key.mode) + (level === 'off' ? (to.kind.dominant && toCadence === 1 ? 1 : 2.5) : 0);
}

/** Where the new chord falls, and whether a phrase has just ended (a new one starts freely). */
type Moment = Pick<MelodyEvent, 'level' | 'beat'> & {
  phraseStart?: boolean;
  /** Bars since the phrase began (0: its first bar). */
  intoPhrase?: number;
  /** Notes on to the end of the phrase (0: the phrase ends on this one). */
  toCadence?: number;
  /** The last chord of the piece. */
  final?: boolean;
};

/** All four voices frozen on their notes from one beat to the next: rare in a good hymn book, where the harmony moves under a repeated melody note. */
function frozenCost({ level, beat }: Moment): number {
  if (level === 'off') return 0.3;
  return beat >= 1.5 - BEAT_EPS ? 1.2 : 2.5;
}

/** Which voice could move past where which neighbour just was, and in which direction. */
const OVERLAPS: Array<[mover: number, passed: number, up: boolean]> = [[1, 0, true], [1, 2, false], [2, 1, true], [2, 3, false], [3, 2, true]];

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
      if ((before === 0 || before === 7) && before === after) cost += Math.sign(upperMove) === Math.sign(lowerMove) ? 50 : 10;
    }
  }
  // Hidden fifths and octaves in the outer voices, the soprano leaping into them.
  const outer = mod(b[0] - b[3], 12);
  const sopranoMove = b[0] - a[0];
  const bassMove = b[3] - a[3];
  if ((outer === 0 || outer === 7) && Math.sign(sopranoMove) === Math.sign(bassMove) && sopranoMove && Math.abs(sopranoMove) > 2 && !at.phraseStart) cost += 1.6;

  // A cross relation: a note raised in one voice, its natural in another, one after the other.
  for (let voice = 0; voice < 4; voice++) {
    if (from.key.scale.includes(mod(a[voice] - from.key.tonic, 12))) continue;
    for (let other = 0; other < 4; other++) {
      if (other !== voice && mod(b[other] - a[voice], 12) === 11 && mod(a[voice] - b[voice], 12) !== 1 && !a.includes(b[other])) cost += 3;
    }
  }
  // And the other way: a natural in one voice, then its raised (or lowered) note in another.
  for (let other = 0; other < 4; other++) {
    const alter = to.tones[other]?.alter;
    if (!alter) continue;
    for (let voice = 0; voice < 4; voice++) {
      if (voice !== other && mod(a[voice], 12) === mod(b[other] - alter, 12) && b[voice] - a[voice] !== alter) cost += 3;
    }
  }

  // Overlaps: a voice moving past where its neighbour just was. Following a neighbour that has leapt away is fine.
  let overlap = 0;
  for (const [mover, passed, up] of OVERLAPS) {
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
  // Soprano and bass stepping against each other (trading notes, as in I–V43–I6) is the best of it.
  if (Math.abs(sopranoMove) <= 2 && bassLeap <= 2 && sopranoMove && bassMove && Math.sign(sopranoMove) !== Math.sign(bassMove)) cost -= 0.5;
  // A passing six-four (V64 between I and I6) is reached by step in the bass.
  if (isPassingSixFour(to) && !(bassLeap >= 1 && bassLeap <= 2)) cost += 6;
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
  // (vii°6 is no way round it: it earns nothing, and a phrase closing from it is a weak close.)
  if (to.kind.dominant && from.kind.name !== to.kind.name && toCadence <= 3) {
    const name = from.kind.name;
    const prepared = name === 'ii' || name === 'IV' || name === 'V/V' || name === 'I64';
    cost += prepared ? (to.kind.name === 'vii' ? 0 : -1.5) : name === 'I' || name === 'vi' || name === 'iii' ? 1 : 0;
  }
  if (toCadence === 0 && from.kind.name === 'vii' && to.kind.name === 'I') cost += 1;

  // A dominant's leading tone rises and its seventh falls, into the chord it leads to. At the very end an
  // inner voice may drop from the leading tone to the fifth, so the last chord is complete.
  if (from.kind.resolves?.includes(to.kind.name)) {
    for (let voice = 0; voice < 4; voice++) {
      const tone = from.tones[voice];
      const move = b[voice] - a[voice];
      const dropsToFifth = at.final && (voice === 1 || voice === 2) && (move === -3 || move === -4);
      if (from.kind.leading && sameTone(tone, from.kind.leading) && move !== 1) cost += voice === 0 || voice === 3 ? 5 : dropsToFifth ? 0.2 : 1;
      if (from.kind.tones[3] && sameTone(tone, from.kind.tones[3]) && !(move === -1 || move === -2)) cost += 5;
    }
  }
  return cost;
}

/** What a chord costs where it stands: the opening, before a cadence, a cadence, the end. */
function placeCost(candidate: Candidate, level: Level, strong: boolean, toCadence: number, first: boolean, cadence: boolean, last: boolean, beforeLast: boolean, stop = false): number {
  const name = candidate.kind.name;
  const tonicInBass = (name === 'I' || name === 'I+') && candidate.inversion === 0;
  let cost = 0;
  if (isPassingSixFour(candidate) && level === 'down') cost += 6;
  if (candidate.kind.final) cost += last && candidate.inversion === 0 ? 1.5 : 20;
  // The six-four is a strong-beat chord, on its way to the dominant of a cadence (a note or two before it).
  if (name === 'I64') cost += (level === 'off' ? 6 : strong ? 0 : 2) + (toCadence >= 1 && toCadence <= 2 ? 0 : 5);
  // The final cadence is a perfect one: the dominant in root position, then the tonic.
  if (beforeLast) cost += candidate.kind.dominant && candidate.inversion === 0 && name !== 'vii' ? 0 : name === 'IV' ? 2 : 4.5;
  if (first) cost += tonicInBass ? 0 : name === 'V' && candidate.inversion === 0 ? 1.5 : 3;
  if (last) cost += tonicInBass ? 0 : 20;
  else if (cadence) {
    // Inside the piece a phrase may also end on the relative key's tonic: III in minor, vi in major.
    const relative = candidate.inversion === 0 && (candidate.key.mode === 'minor' ? name === 'iii' : name === 'vi');
    // Where the words end a sentence, a full close: a half close or the relative key only at a cost.
    cost += tonicInBass ? 0 : (name === 'V' && candidate.inversion === 0) ? (stop ? 2.5 : 0.8) : relative ? (stop ? 3 : 1.5) : 6;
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
    out.push({ ...from, carried: true, voicing, tones, cost: cost + (sopranoTone ? 0 : step ? 1 : 3) + (voicing[0] === voicing[1] ? 2 : 0) + (voicing[1] === voicing[2] ? 1.5 : 0) + resolutionCost(from, voicing) });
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

/** More than any move between two chords can take off the cost (its bonuses together, negated). */
const BEST_MOVE = -4;

/** How many of the likeliest chords under a note the search tries. */
const FRESH = 90;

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
  const leaving = to.voicing[3] - from.voicing[3];
  const through = isPassingSixFour(from) && leaving && !(Math.abs(leaving) <= 2 && Math.sign(leaving) === Math.sign(trail.bassMove)) ? 6 : 0;
  if (!counted(at, melisma)) return through;
  let cost = through;
  // An inner voice on one note for more than three beats grows dull, faster the longer it stays; both at once, more so.
  for (let voice = 0; voice < 2; voice++) {
    const long = trail.held[voice] - 2;
    if (to.voicing[voice + 1] === from.voicing[voice + 1] && long > 0) cost += 0.6 * long + 0.2 * long * long;
  }
  if (to.voicing[1] === from.voicing[1] && to.voicing[2] === from.voicing[2] && trail.held[0] >= 2 && trail.held[1] >= 2) cost += 0.6;
  const move = to.voicing[3] - from.voicing[3];
  if (!move && trail.held[2] >= 1) cost += 1.5;
  const before = trail.bassMove;
  if (Math.abs(move) > 2 && Math.abs(before) > 2 && Math.sign(move) === Math.sign(before) && Math.abs(move) !== 12) cost += 1.5;
  if (Math.abs(before) > 4 && Math.abs(before) !== 12 && move && !(Math.sign(move) !== Math.sign(before) && Math.abs(move) <= 2)) cost += 1;
  const pair = [from.kind.name, to.kind.name];
  if (pair[0] !== pair[1] && trail.before === pair[1] && pair.includes('I') && (pair.includes('V') || pair.includes('V7'))) cost += 1;
  return cost;
}

function nextTrail({ state: from, trail }: Step, to: Candidate, at: Moment, melisma: boolean): Trail {
  const onBeat = counted(at, melisma);
  const held = trail.held.map((count, voice) => (to.voicing[voice + 1] !== from.voicing[voice + 1] ? 0 : onBeat ? count + 1 : count)) as Trail['held'];
  const move = to.voicing[3] - from.voicing[3];
  return { held, bassMove: move || (onBeat ? 0 : trail.bassMove), before: from.kind.name !== to.kind.name ? from.kind.name : trail.before };
}

/** What the search knows of the melody: where its phrases go, which keys they may visit. */
interface Search {
  events: MelodyEvent[];
  mode: HarmonyMode;
  variation: number;
  last: number;
  /** How many notes on to the next phrase end, from each note. */
  toCadence: number[];
  /** The bar each note's phrase began in. */
  phraseBars: number[];
  /** The keys each note may be harmonised in: home, and a neighbouring key whose notes its phrase sings. */
  keysFor: Tonality[][];
  /** What the relative key costs for each note, by how well its line fits that key. */
  awayFor: number[];
  /** The chords under a melody note in a key (worked out once). */
  chordsFor: (midi: number, key: Tonality) => Candidate[];
}

/**
 * What each note of a line costs in the relative major of a minor home: less, the better the
 * line's notes, and the one it rests on, fit that key. (About one line in three of a minor
 * chorale is harmonised there.)
 */
function relativeCost(line: MelodyEvent[], home: Tonality): number {
  const sung = line.filter(event => !event.rest);
  if (home.mode !== 'minor' || !sung.length) return 0.6;
  const strange = (key: Tonality) => {
    const { note, end } = HABITS[key.mode];
    const degree = (event: MelodyEvent) => mod(event.midi - key.tonic, 12);
    return sung.reduce((sum, event) => sum + note[degree(event)], 0) + end[degree(sung[sung.length - 1])];
  };
  return Math.max(0, 0.4 + (3 * (strange(tonality(home.key, 'major')) - strange(home))) / sung.length);
}

function prepare(events: MelodyEvent[], mode: HarmonyMode, variation: number): Search {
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
  const toCadence = events.map((_, index) => {
    const next = events.findIndex((event, at) => at >= index && event.cadence);
    return next < 0 ? Infinity : next - index;
  });
  const phraseBars: number[] = [];
  const keysFor: Tonality[][] = [];
  const awayFor: number[] = [];
  for (let start = 0, index = 0; index < events.length; index++) {
    if (!events[index].cadence && index !== last) continue;
    const phrase = events.slice(start, index + 1);
    const home = tonality(phrase[0].key, mode);
    const outside = [...new Set(phrase.map(event => mod(event.midi, 12)))].filter(pc => !keyPitchClasses(home).includes(pc));
    // The relative major shares all of a minor tune's notes, so no strange note announces it: it is always open.
    const away = neighbourKeys(home).filter(key => (home.mode === 'minor' && key.key === home.key) || outside.some(pc => keyPitchClasses(key).includes(pc)));
    const awayCost = relativeCost(phrase, home);
    for (const event of phrase) {
      awayFor.push(awayCost);
      keysFor.push([tonality(event.key, mode), ...(sameKey(home, tonality(event.key, mode)) ? away : [])]);
      phraseBars.push(phrase[0].measure);
    }
    start = index + 1;
  }
  return { events, mode, variation, last, toCadence, phraseBars, keysFor, awayFor, chordsFor };
}

function momentAt(search: Search, index: number): Moment {
  const event = search.events[index];
  return {
    level: event.level,
    beat: event.beat,
    phraseStart: !!search.events[index - 1]?.cadence,
    intoPhrase: event.measure - search.phraseBars[index],
    toCadence: search.toCadence[index],
    final: index === search.last,
  };
}

/** What a chord costs where it stands; away from home a little for every note (the piece starts and ends at home). */
function placeAt(search: Search, index: number, candidate: Candidate): number {
  const { events, last, toCadence } = search;
  const event = events[index];
  return placeCost(candidate, event.level, event.strong, toCadence[index], index === 0, event.cadence, index === last, index === last - 1 && events.length > 2, event.stop)
    + (sameKey(candidate.key, tonality(event.key, search.mode)) ? 0 : index === last || index === 0 ? 20 : candidate.key.key === event.key ? search.awayFor[index] : 0.6)
    + againstTheTune(search, index, candidate);
}

/**
 * The tune's own sixth and seventh, raised or not: in minor (and wherever a chord raises a note),
 * a lower voice singing the other form of a note the melody has just sung, or is coming to within two
 * notes, sounds out of key: D sharp under a tune coming down to D natural, as in a modal carol.
 * Rising away from D natural to a cadence, D sharp is right again.
 */
function againstTheTune(search: Search, index: number, candidate: Candidate): number {
  const { events } = search;
  const key = candidate.key;
  const near = new Set<number>();
  for (let at = Math.max(0, index - 1); at <= Math.min(events.length - 1, index + 2); at++) {
    if (at !== index && !events[at].rest && events[at].key === events[index].key) near.add(mod(events[at].midi, 12));
  }
  // The minor dominant belongs where the tune itself sings the plain seventh, here or a note or two away.
  const plainSeventh = mod(key.tonic + 10, 12);
  let cost = candidate.kind.name === 'v' && !near.has(plainSeventh) && mod(events[index].midi, 12) !== plainSeventh ? 1.5 : 0;
  if (!near.size) return cost;
  for (let voice = 1; voice < 4; voice++) {
    const tone = candidate.tones[voice];
    if (!tone) continue;
    const pc = mod(candidate.voicing[voice], 12);
    // Its other form: the plain note of a raised one, or in minor the raised sixth and seventh of the plain ones.
    const other = tone.alter ? pc - tone.alter : key.mode === 'minor' && (tone.degree === 5 || tone.degree === 6) ? pc + 1 : null;
    if (other !== null && near.has(mod(other, 12)) && !near.has(pc)) cost = Math.max(cost, 3);
  }
  return cost;
}

/** How usual the chord, in its inversion, is under this note of the scale. */
function habitCost(candidate: Candidate): number {
  if (candidate.kind.final) return 0;
  const row = HABITS[candidate.key.mode].under[mod(candidate.voicing[0] - candidate.key.tonic, 12)];
  return row ? HABIT_UNDER * (row[candidate.kind.name + candidate.inversion] ?? UNHEARD) : 0;
}

/** Below this (F2) a choir's bass is weak: sparingly. */
const LOW_BASS = 41;

/** What a chord of its own costs under a note, before what leads into it. */
function ownAt(search: Search, index: number, candidate: Candidate): number {
  const { variation } = search;
  const wobbled = variation ? wobble(variation, index, `${candidate.kind.name}${candidate.inversion}${candidate.key.key}${candidate.key.mode}`) * 2.5 : 0;
  return candidate.cost * (1 - HABIT_UNDER) + habitCost(candidate) + (candidate.voicing[3] < LOW_BASS ? 0.8 : 0) + placeAt(search, index, candidate) + wobbled;
}

/** One note of the search: every path so far, extended by a chord of its own or by carrying its chord on. */
function extend(search: Search, index: number, layer: Step[], beam: number, tried: number): Step[] {
  const event = search.events[index];
  const moment = momentAt(search, index);
  const fresh = event.melisma ? [] : search.keysFor[index].flatMap(key => search.chordsFor(event.midi, key));
  const next: Step[] = [];
  // Only the likelier chords are tried against every path so far: far dearer ones would not win.
  const owned = fresh.map(candidate => ({ candidate, own: ownAt(search, index, candidate) })).sort((a, b) => a.own - b.own);
  const cheapest = owned[0]?.own ?? 0;
  for (const { candidate, own } of owned.slice(0, tried).filter(entry => entry.own <= cheapest + 6)) {
    let score = layer.length ? Infinity : 0;
    let back = -1;
    for (let at = 0; at < layer.length; at++) {
      // The paths so far are in order of cost, and no move earns back more than BEST_MOVE: the rest cannot win.
      if (layer[at].score + BEST_MOVE >= score) break;
      const total = layer[at].score + transitionCost(layer[at].state, candidate, moment) + historyCost(layer[at], candidate, moment, false);
      if (total < score) {
        score = total;
        back = at;
      }
    }
    next.push({ state: candidate, score: score + own, back, trail: back < 0 ? START : nextTrail(layer[back], candidate, moment, false) });
  }
  for (let at = 0; at < layer.length; at++) {
    for (const state of carried(layer[at].state, event.midi, moment, event.melisma)) {
      next.push({ state, score: layer[at].score + state.cost + placeAt(search, index, state) + historyCost(layer[at], state, moment, event.melisma), back: at, trail: nextTrail(layer[at], state, moment, event.melisma) });
    }
  }
  return next.sort((a, b) => a.score - b.score).slice(0, beam);
}

/** The path ending at a step of the last layer, back through the layers. */
function backtrack(history: Step[][], end: number): Candidate[] {
  const path: Candidate[] = [];
  for (let index = history.length - 1, at = end; index >= 0 && at >= 0; index--) {
    path.unshift(history[index][at].state);
    at = history[index][at].back;
  }
  return path;
}

/**
 * What a whole path costs, exactly as the search counts it, and the whole-piece judgement
 * on top. Infinity when a carried-on chord no longer follows from the chord before it.
 */
function pathCost(search: Search, path: Candidate[]): number {
  let total = 0;
  let trail = START;
  for (let index = 0; index < path.length; index++) {
    const state = path[index];
    const event = search.events[index];
    const moment = momentAt(search, index);
    if (index === 0) {
      total += ownAt(search, 0, state);
      continue;
    }
    const before: Step = { state: path[index - 1], score: 0, back: -1, trail };
    if (state.carried) {
      const again = carried(path[index - 1], event.midi, moment, event.melisma).find(other => other.voicing.every((pitch, voice) => pitch === state.voicing[voice]));
      if (!again) return Infinity;
      total += again.cost + placeAt(search, index, again) + historyCost(before, again, moment, event.melisma);
    } else {
      total += ownAt(search, index, state) + transitionCost(path[index - 1], state, moment) + historyCost(before, state, moment, false);
    }
    trail = nextTrail(before, state, moment, event.melisma);
  }
  return total + wholeCost(path, search.events);
}

/** The trail a path has gathered by a note. */
function trailAt(search: Search, path: Candidate[], index: number): Trail {
  let trail = START;
  for (let at = 1; at <= index; at++) {
    trail = nextTrail({ state: path[at - 1], score: 0, back: -1, trail }, path[at], momentAt(search, at), search.events[at].melisma);
  }
  return trail;
}

function choose(events: MelodyEvent[], mode: HarmonyMode, variation: number): Candidate[] | string {
  const search = prepare(events, mode, variation);
  const history: Step[][] = [];
  let layer: Step[] = [];
  for (let index = 0; index < events.length; index++) {
    layer = extend(search, index, layer, BEAM, FRESH);
    if (!layer.length) return `the melody note in bar ${events[index].measure + 1} is too low to put three voices under it`;
    history.push(layer);
  }
  if (!history.length) return 'the melody has no notes';
  // The best few finished paths, judged again as whole pieces.
  let best: Candidate[] = [];
  let bestScore = Infinity;
  for (let end = 0; end < Math.min(FINISHED, layer.length); end++) {
    const path = backtrack(history, end);
    const score = layer[end].score + wholeCost(path, events);
    if (score < bestScore) {
      bestScore = score;
      best = path;
    }
  }
  return repair(search, best);
}

/** How long a stretch the repair searches again, and how far it moves on each time. */
const WINDOW = 6;
const WINDOW_STEP = 3;

/**
 * Going back over the finished piece, as an arranger revises: every short stretch is searched
 * again with what comes before and after it fixed, and a new version of it is kept when the
 * whole piece, judged as a whole, comes out better. Two passes at most.
 */
function repair(search: Search, path: Candidate[]): Candidate[] {
  let best = path;
  let bestCost = pathCost(search, best);
  for (let pass = 0; pass < 2; pass++) {
    let improved = false;
    for (let start = 1; start < best.length; start += WINDOW_STEP) {
      const end = Math.min(best.length - 1, start + WINDOW - 1);
      let layer: Step[] = [{ state: best[start - 1], score: 0, back: -1, trail: trailAt(search, best, start - 1) }];
      const history: Step[][] = [];
      for (let index = start; index <= end && layer.length; index++) {
        layer = extend(search, index, layer, 24, 30);
        history.push(layer);
      }
      if (history.length !== end - start + 1) continue;
      for (let at = 0; at < Math.min(12, layer.length); at++) {
        const stretch = backtrack(history, at);
        const next = [...best.slice(0, start), ...stretch, ...best.slice(end + 1)];
        const cost = pathCost(search, next);
        if (cost < bestCost - 1e-9) {
          best = next;
          bestCost = cost;
          improved = true;
        }
      }
    }
    if (!improved) break;
  }
  return best;
}

/** How many finished paths are judged again as whole pieces. */
const FINISHED = 40;

/**
 * What only shows in the whole piece: phrases with too few different chords, the same
 * cadence ending two phrases running, more than one full close before the last phrase,
 * a bass that keeps returning to its top note, too few or too many inversions.
 */
function wholeCost(path: Candidate[], events: MelodyEvent[]): number {
  let cost = 0;
  const ends: number[] = [];
  let changes: string[] = [];
  path.forEach((state, index) => {
    const name = `${state.kind.name}${state.inversion}`;
    if (!index || name !== changes[changes.length - 1]) changes.push(name);
    if (events[index].cadence || index === path.length - 1) {
      const kinds = new Set(changes.map(change => change.replace(/\d$/, '')));
      if (changes.length >= 4 && kinds.size <= 2) cost += 2;
      else if (changes.length >= 6 && kinds.size === 3) cost += 0.8;
      ends.push(index);
      changes = [];
    }
  });
  const closes = (index: number) => {
    const state = path[index];
    const before = path.slice(0, index).reverse().find(other => other.kind.name !== state.kind.name);
    return state.kind.name === 'I' && state.inversion === 0 && !!before?.kind.dominant && before.inversion === 0;
  };
  const inner = ends.slice(0, -1);
  cost += Math.max(0, inner.filter(closes).length - 1) * 1.5;
  for (let at = 1; at < inner.length; at++) {
    if (path[inner[at]].kind.name === path[inner[at - 1]].kind.name) cost += 1;
  }
  const bass = path.map(state => state.voicing[3]);
  const top = Math.max(...bass);
  const peaks = bass.filter((pitch, index) => pitch === top && bass[index - 1] !== top).length;
  cost += Math.max(0, peaks - 1) * 0.5;
  const chords = path.filter((state, index) => !index || state.kind !== path[index - 1].kind || state.inversion !== path[index - 1].inversion);
  const inverted = chords.filter(state => state.inversion > 0).length / Math.max(1, chords.length);
  cost += Math.max(0, 0.25 - inverted, inverted - 0.4) * 6;
  return cost;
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
          ...(note.slurStart ? { slurStart: true } : {}),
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

function voiceNote(event: MelodyEvent, pitch: Pick<Note, 'noteName' | 'accidental' | 'octave'> | null, beats?: number): Note {
  const { note } = event;
  const length = beats === undefined ? { duration: note.duration, dotted: note.dotted } : writtenAs(beats)!;
  return {
    id: genId(),
    noteName: pitch?.noteName ?? 'B',
    accidental: pitch?.accidental ?? '',
    octave: pitch?.octave ?? 4,
    duration: length.duration,
    dotted: length.dotted,
    isRest: !pitch,
    ...(note.triplet ? { triplet: true } : {}),
    ...(event.sung && note.dynamic ? { dynamic: note.dynamic } : {}),
    ...(note.marks?.includes('fermata') ? { marks: ['fermata'] } : {}),
  };
}

// ─────────────────────────────────────────────────────────── ornaments

/** A lower voice's note split in two: a suspension resolving, a passing note, a passing seventh. */
interface Ornament {
  first: number;
  second: number;
  /** The first half is tied over from the note before (a suspension). */
  tieIn: boolean;
  /** The two halves, in quarter beats. */
  lengths: [number, number];
}

/** A note split into two written halves, the second no shorter than an eighth: halves, or 2 + 1 in compound time. */
function halves(beats: number): [number, number] | null {
  if (Math.abs(beats - 1.5) < BEAT_EPS) return [1, 0.5];
  if (Math.abs(beats - 3) < BEAT_EPS) return [2, 1];
  const half = beats / 2;
  return half >= 0.5 - BEAT_EPS && writtenAs(half) ? [half, half] : null;
}

const isPerfect = (interval: number) => interval === 0 || interval === 7;

/**
 * The ornaments of the ornamented style, as a hymn book might print them: a 4–3 suspension
 * in the alto or tenor at a cadence (else a passing seventh on its dominant), and passing
 * notes in the bass, tenor or alto between notes a third apart. Each on the second half of
 * a note, checked for parallels and crossings, and sparing: at most two in a bar, never on
 * two notes running. Keyed by event index and voice (0 alto, 1 tenor, 2 bass).
 */
function ornaments(events: MelodyEvent[], states: Array<Candidate | null>): Map<string, Ornament> {
  const out = new Map<string, Ornament>();
  const used = new Set<number>();
  const perBar = new Map<number, number>();
  const pitch = (index: number, voice: number) => states[index]!.voicing[voice];
  // Plain notes only: sung, followed straight by another sung one, long enough to split.
  const plain = (index: number) => {
    const event = events[index];
    const next = events[index + 1];
    return event.sung && !event.note.triplet && states[index] && next?.sung && states[index + 1] && halves(noteDurationBeats(event.note));
  };
  const free = (index: number) => !used.has(index) && !used.has(index - 1) && !used.has(index + 1) && (perBar.get(events[index].measure) ?? 0) < 2;
  // The voice at its new note, against every other voice, into the next chord: no parallels, no crossing.
  const clean = (index: number, voice: number, middle: number) => {
    const now = [...states[index]!.voicing] as Voicing;
    now[voice] = middle;
    if (!(now[0] > now[1] && now[1] > now[2] && now[2] > now[3])) return false;
    for (let other = 0; other < 4; other++) {
      if (other === voice) continue;
      // Measured from the lower voice up.
      const sign = other < voice ? -1 : 1;
      const before = mod(sign * (middle - now[other]), 12);
      const after = mod(sign * (pitch(index + 1, voice) - pitch(index + 1, other)), 12);
      const moves = pitch(index + 1, other) !== now[other];
      if (moves && isPerfect(before) && before === after) return false;
    }
    return true;
  };
  const add = (index: number, voice: number, ornament: Omit<Ornament, 'lengths'>) => {
    out.set(`${index} ${voice - 1}`, { ...ornament, lengths: halves(noteDurationBeats(events[index].note))! });
    used.add(index);
    perBar.set(events[index].measure, (perBar.get(events[index].measure) ?? 0) + 1);
  };

  // At cadences: the dominant before the tonic (or ending a phrase on it).
  for (let index = 1; index < events.length; index++) {
    const state = states[index];
    if (!state || !plain(index) || !free(index) || !state.kind.dominant || state.kind.name === 'vii' || state.inversion !== 0) continue;
    const next = states[index + 1]!;
    const cadential = events[index].cadence || (events[index + 1].cadence && state.kind.resolves?.includes(next.kind.name));
    if (!cadential) continue;
    const before = states[index - 1];
    const tonic = mod(state.key.tonic, 12);
    let done = false;
    // 4–3: the voice held the tonic in the chord before, and falls to the leading tone a step below.
    if (before && events[index - 1].sung) {
      for (const voice of [1, 2]) {
        const held = pitch(index - 1, voice);
        const leading = pitch(index, voice);
        if (!sameTone(state.tones[voice], state.kind.leading) || mod(held, 12) !== tonic || !(held - leading === 1 || held - leading === 2)) continue;
        if (state.voicing.some((other, at) => at !== voice && mod(other, 12) === tonic)) continue;
        if (!clean(index, voice, held)) continue;
        add(index, voice, { first: held, second: leading, tieIn: true });
        done = true;
        break;
      }
    }
    // 8–7: the voice on the root of V passes through the seventh into the third of I.
    if (!done && state.kind.name === 'V' && next.kind.name === 'I') {
      for (const voice of [1, 2]) {
        const root = pitch(index, voice);
        const seventh = stepBy(root, -1, state.key);
        if (!sameTone(state.tones[voice], state.kind.tones[0]) || !(root - pitch(index + 1, voice) === 3 || root - pitch(index + 1, voice) === 4)) continue;
        if (state.voicing.some(other => mod(other, 12) === mod(seventh, 12))) continue;
        if (!clean(index, voice, seventh)) continue;
        add(index, voice, { first: root, second: seventh, tieIn: false });
        break;
      }
    }
  }

  // Passing notes between notes a third apart, on a beat, the bass first.
  for (let index = 0; index < events.length; index++) {
    const state = states[index];
    if (!state || !plain(index) || !free(index) || events[index].level === 'off' || events[index].cadence) continue;
    for (const voice of [3, 2, 1]) {
      const from = pitch(index, voice);
      const to = pitch(index + 1, voice);
      const below = stepsOf(from, state.key);
      const above = stepsOf(to, state.key);
      if (below === null || above === null || Math.abs(above - below) !== 2 || ![3, 4].includes(Math.abs(to - from))) continue;
      const middle = stepBy(from, Math.sign(above - below), state.key);
      if (!clean(index, voice, middle)) continue;
      add(index, voice, { first: from, second: middle, tieIn: false });
      break;
    }
  }
  return out;
}

/** The chords in order, a chord held on named once, a move to another key marked with its name ("G: V7"). */
function chordNames(path: Candidate[], home: Tonality): string[] {
  const names: string[] = [];
  path.forEach((candidate, index) => {
    const moved = !sameKey(index > 0 ? path[index - 1].key : home, candidate.key);
    const name = `${moved ? `${keyName(candidate.key)}: ` : ''}${chordLabel(candidate.kind, candidate.inversion, candidate.key.mode)}`;
    if (moved || name !== names[names.length - 1]) names.push(name);
  });
  return names;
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

  // The chord in force under every melody note.
  const states: Array<Candidate | null> = [];
  for (let sungIndex = -1, current: Candidate | null = null, index = 0; index < events.length; index++) {
    const event = events[index];
    if (event.rest) current = null;
    else if (event.sung || event.melisma) current = chosen[++sungIndex];
    states.push(current);
  }
  const ornamented = options.ornamented ? ornaments(events, states) : new Map<string, Ornament>();

  const bars = sheet.staves[part.staffIndex].measures.length;
  const notes: Note[][][] = [0, 1, 2].map(() => Array.from({ length: bars }, () => []));
  events.forEach((event, index) => {
    const current = states[index];
    if (event.rest) {
      for (const voice of notes) voice[event.measure].push(voiceNote(event, null));
      return;
    }
    if (!current) return;
    const before = states[index - 1];
    for (let voice = 0; voice < 3; voice++) {
      const bar = notes[voice][event.measure];
      const last = bar[bar.length - 1] ?? notes[voice][event.measure - 1]?.at(-1);
      const written = (midi: number) => spell(midi, toneIn(current, midi), current.key, event.key);
      const ornament = ornamented.get(`${index} ${voice}`);
      if (ornament) {
        if (ornament.tieIn && last && !last.isRest) last.tie = true;
        // Slurred in two halves: the dynamic on the first, a fermata on the second.
        const first: Note = { ...voiceNote(event, written(ornament.first), ornament.lengths[0]), slurStart: true };
        const second: Note = { ...voiceNote(event, written(ornament.second), ornament.lengths[1]), slurStop: true };
        delete first.marks;
        delete second.dynamic;
        bar.push(first, second);
        continue;
      }
      // Held over a tie or a melisma, unless the voice moves with the soprano.
      const held = !event.sung && before?.voicing[voice + 1] === current.voicing[voice + 1];
      if (held && last && !last.isRest) last.tie = true;
      bar.push(voiceNote(event, spell(current.voicing[voice + 1], current.tones[voice + 1], current.key, event.key)));
    }
  });
  const [alto, tenor, bass] = notes.map(voice => voice.map(bar => ({ id: genId(), notes: joinHeld(bar) })));
  return {
    ok: true,
    harmony: { alto, tenor, bass, mode, chords: chordNames(chosen, tonality(sung[0].key, mode)) },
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
