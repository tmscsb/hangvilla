/**
 * Harmonise: write alto, tenor and bass under a soprano melody, by the rules of
 * four-part (chorale) writing, on the device and at once.
 *
 * 1. The melody is read note by note. A note on a beat, or one a beat long or longer,
 *    gets a chord (a **slot**). A short note off the beat, and a tied continuation, is
 *    sung over the chord before it: the lower voices hold.
 * 2. Every slot gets candidate chords of the key that contain the melody note (I, ii,
 *    iii, IV, V, V7, vi, vii°, and V/V; in minor i, ii°, III, iv, V, V7, VI, VII, vii°),
 *    each in root position or first inversion, each in every voicing that keeps the
 *    voices in range, in order and close enough.
 * 3. A shortest-path search (Viterbi) picks one voicing per slot. What it costs:
 *    weak progressions, missing chord tones, bad doublings, parallel fifths and octaves,
 *    leaps, an unresolved leading tone or seventh, and anything but a cadence where a
 *    phrase ends (a fermata, a rest after, a double bar, the end).
 *
 * `variation` adds a seeded wobble to the chord choices, so "another version" gives
 * another good harmony, and the same number always gives the same one.
 */
import { chordGroups, equalizeMeasureCounts, insertStaff, replaceStaffVoices, voiceNotes } from './editor';
import {
  BEAT_EPS, CHOIR_VOICES, choirVoiceClef, countedBeatLength, createEmptyStaff, genId, keyAt, keySignatureAccidentalFor, midiToNoteInKey, pickupBeats, noteDurationBeats, noteToMidiInKey,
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
  /** The chord of every slot, in order ("I", "V7", "ii6" …). */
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
const MIDDLE = { alto: 64, tenor: 57, bass: 49 } as const;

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
  { name: 'V7', tones: [t(4), t(6), t(1), t(3)], inversions: [0, 1], cost: 0.6, leading: t(6), dominant: true },
  { name: 'vi', tones: [t(5), t(0), t(2)], inversions: [0], cost: 0.6 },
  { name: 'vii', tones: [t(6), t(1), t(3)], inversions: [1], cost: 1.4, leading: t(6), dominant: true },
  { name: 'V/V', tones: [t(1), t(3, 1), t(5)], inversions: [0, 1], cost: 1.2, leading: t(3, 1) },
];

const MINOR_CHORDS: ChordKind[] = [
  { name: 'I', tones: [t(0), t(2), t(4)], inversions: [0, 1], cost: 0 },
  { name: 'ii', tones: [t(1), t(3), t(5)], inversions: [1], cost: 0.8 },
  { name: 'iii', tones: [t(2), t(4), t(6)], inversions: [0, 1], cost: 0.9 },
  { name: 'IV', tones: [t(3), t(5), t(0)], inversions: [0, 1], cost: 0.2 },
  { name: 'V', tones: [t(4), t(6, 1), t(1)], inversions: [0, 1], cost: 0.1, leading: t(6, 1), dominant: true },
  { name: 'V7', tones: [t(4), t(6, 1), t(1), t(3)], inversions: [0, 1], cost: 0.6, leading: t(6, 1), dominant: true },
  { name: 'vi', tones: [t(5), t(0), t(2)], inversions: [0], cost: 0.5 },
  { name: 'VII', tones: [t(6), t(1), t(3)], inversions: [0], cost: 1.2 },
  { name: 'vii', tones: [t(6, 1), t(1), t(3)], inversions: [1], cost: 1.4, leading: t(6, 1), dominant: true },
];

/** How the chord is printed for the user, in the mode's case (ii, iv, V7, vii°6 …). */
function chordLabel(kind: ChordKind, inversion: number, mode: HarmonyMode): string {
  const minorNames: Record<string, string> = { I: 'i', ii: 'ii°', iii: 'III', IV: 'iv', vi: 'VI', vii: 'vii°' };
  const majorNames: Record<string, string> = { vii: 'vii°' };
  const name = (mode === 'minor' ? minorNames : majorNames)[kind.name] ?? kind.name;
  if (!inversion) return name;
  return name.endsWith('7') ? `${name.slice(0, -1)}65` : `${name}6`;
}

/** How well chord `to` follows chord `from` (0 best). Unlisted: 3. */
const PROGRESSION: Record<string, Record<string, number>> = {
  I: { I: 2, ii: 1, iii: 2.5, IV: 0.5, V: 0.5, V7: 1, vi: 1, vii: 1.5, VII: 2, 'V/V': 1.5 },
  ii: { V: 0, V7: 0, vii: 0.5, IV: 2, ii: 1.5, I: 3, 'V/V': 2 },
  iii: { vi: 0, IV: 0.5, ii: 1.5, I: 2, V: 2.5 },
  IV: { V: 0.3, V7: 0.3, I: 0.8, ii: 1, vii: 1, IV: 1.5, vi: 2.5, 'V/V': 1.5 },
  V: { I: 0, vi: 1, V7: 0.5, V: 1.5, IV: 4, ii: 5, iii: 3, vii: 3 },
  V7: { I: 0, vi: 1.2, V: 5 },
  vi: { ii: 0.3, IV: 0.3, V: 1, V7: 1.2, iii: 2, I: 2, vi: 2, 'V/V': 1.5 },
  vii: { I: 0, iii: 2.5, vi: 3 },
  VII: { iii: 0.5, I: 1.5, vi: 2, V: 3 },
  'V/V': { V: 0, V7: 0, I: 4 },
};

function progressionCost(from: string, to: string): number {
  const row = PROGRESSION[from];
  if (!row) return 3;
  return row[to] ?? (from === 'V7' || from === 'V/V' || from === 'vii' ? 6 : 3);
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

interface MelodyEvent {
  measure: number;
  note: Note;
  rest: boolean;
  midi: number;
  key: number;
  /** Gets a chord of its own; otherwise the lower voices hold the chord before it. */
  slot: boolean;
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
      events.push({ measure: index, note, rest, midi, key, tiedOver, slot: !rest && !tiedOver && (onBeat || beats >= beat - BEAT_EPS || afterRest), cadence: false });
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
      // The chord of a held note's phrase end is the slot it was struck in.
      let slot = index;
      while (slot > 0 && !events[slot].slot) slot--;
      events[slot].cadence = true;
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
            if (cost < Infinity) own.push({ kind, inversion, voicing, tones, cost: cost + kind.cost + (inversion ? 0.8 : 0), key });
          }
        }
      }
      found.push(...own.sort((a, b) => a.cost - b.cost).slice(0, 14));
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
  if (!count(fifth)) cost += seventh ? 0.3 : 1.5;
  if (kind.leading && count(kind.leading) > 1) cost += 10;
  if (seventh && count(seventh) > 1) cost += 10;
  if (!seventh) {
    const doubled = kind.tones.find(tone => count(tone) > 1);
    if (kind.name === 'vii' || kind.name === 'ii') cost += doubled && sameTone(doubled, third) ? 0 : 0.6;
    else if (doubled && sameTone(doubled, third)) cost += inversion ? 1.2 : 1.5;
    else if (doubled && sameTone(doubled, fifth)) cost += 0.8;
    if (count(root) > 2) cost += 1;
  }
  if (alto === tenor) cost += 1.5;
  if (alto === soprano) cost += 2;
  // Each voice pulled towards the middle of its range, hard beyond the comfortable part.
  cost += Math.abs(alto - MIDDLE.alto) * 0.12 + Math.abs(tenor - MIDDLE.tenor) * 0.12 + Math.abs(bass - MIDDLE.bass) * 0.06;
  if (alto < 55 || alto > 74) cost += 2;
  if (tenor < 48 || tenor > 67) cost += 2;
  if (bass < 40 || bass > 62) cost += 2;
  if (soprano - alto > 9) cost += 0.6;
  if (tenor - bass > 19) cost += 1;
  return cost;
}

// ─────────────────────────────────────────────────────────── motion

function transitionCost(from: Candidate, to: Candidate): number {
  const a = from.voicing;
  const b = to.voicing;
  let cost = progressionCost(from.kind.name, to.kind.name);
  if (from.kind === to.kind && from.inversion === to.inversion && a.every((pitch, index) => pitch === b[index])) cost += 0.5;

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
  if ((outer === 0 || outer === 7) && Math.sign(sopranoMove) === Math.sign(bassMove) && sopranoMove && Math.abs(sopranoMove) > 2) cost += 6;

  // Overlaps: a voice moving past where its neighbour just was.
  if (b[1] > a[0] || b[1] < a[2] || b[2] > a[1] || b[2] < a[3] || b[3] > a[2]) cost += 4;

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
  if (bassLeap > 12) cost += 5;
  if (bassLeap === 6) cost += 2;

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
function placeCost(candidate: Candidate, first: boolean, cadence: boolean, last: boolean, beforeLast: boolean): number {
  const name = candidate.kind.name;
  const tonicInBass = name === 'I' && candidate.inversion === 0;
  let cost = 0;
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

// ─────────────────────────────────────────────────────────── the search

function choose(slots: MelodyEvent[], mode: HarmonyMode, variation: number): Candidate[] | string {
  const layers: Candidate[][] = [];
  for (const [index, slot] of slots.entries()) {
    const key = tonality(slot.key, mode);
    let layer = candidates(slot.midi, key, true);
    if (!layer.length) layer = candidates(slot.midi, key, false);
    if (!layer.length) return `the melody note in bar ${slot.measure + 1} is too low to put three voices under it`;
    layers.push(layer.map(candidate => ({
      ...candidate,
      cost: candidate.cost
        + placeCost(candidate, index === 0, slot.cadence, index === slots.length - 1, index === slots.length - 2 && slots.length > 2)
        + (variation ? wobble(variation, index, `${candidate.kind.name}${candidate.inversion}`) * 2.5 : 0),
    })));
  }
  if (!layers.length) return 'the melody has no notes';

  let best = layers[0].map(candidate => candidate.cost);
  const back: number[][] = [layers[0].map(() => -1)];
  for (let index = 1; index < layers.length; index++) {
    const previous = layers[index - 1];
    const layer = layers[index];
    const scores: number[] = [];
    const from: number[] = [];
    for (const candidate of layer) {
      let score = Infinity;
      let at = -1;
      for (let earlier = 0; earlier < previous.length; earlier++) {
        const total = best[earlier] + transitionCost(previous[earlier], candidate);
        if (total < score) {
          score = total;
          at = earlier;
        }
      }
      scores.push(score + candidate.cost);
      from.push(at);
    }
    best = scores;
    back.push(from);
  }
  let at = best.indexOf(Math.min(...best));
  const path: Candidate[] = [];
  for (let index = layers.length - 1; index >= 0; index--) {
    path.unshift(layers[index][at]);
    at = back[index][at];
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
    ...(event.slot && note.dynamic ? { dynamic: note.dynamic } : {}),
    ...(note.marks?.includes('fermata') ? { marks: ['fermata'] } : {}),
  };
}

/** Alto, tenor and bass for the score's soprano (or top part). */
export function harmonize(sheet: Sheet, options: HarmonizeOptions = {}): HarmonizeResult {
  const part = melodyPart(sheet);
  if (!part) return { ok: false, error: 'The score has no melody to harmonise' };
  const events = melodyEvents(sheet, part);
  const slots = events.filter(event => event.slot);
  if (!slots.length) return { ok: false, error: 'Write the soprano first: there are no notes to put chords under' };
  const mode = options.mode ?? guessMode(sheet);
  const chosen = choose(slots, mode, Math.trunc(options.variation ?? 0));
  if (typeof chosen === 'string') return { ok: false, error: `Could not harmonise: ${chosen}` };

  const bars = sheet.staves[part.staffIndex].measures.length;
  const notes: Note[][][] = [0, 1, 2].map(() => Array.from({ length: bars }, () => []));
  let slotIndex = -1;
  let current: Candidate | null = null;
  for (const event of events) {
    if (event.rest) {
      current = null;
      for (const voice of notes) voice[event.measure].push(voiceNote(event, null));
      continue;
    }
    if (event.slot) current = chosen[++slotIndex];
    if (!current) continue;
    const held = !event.slot;
    for (let voice = 0; voice < 3; voice++) {
      const bar = notes[voice][event.measure];
      const last = bar[bar.length - 1] ?? notes[voice][event.measure - 1]?.at(-1);
      if (held && last && !last.isRest) last.tie = true;
      bar.push(voiceNote(event, spell(current.voicing[voice + 1], current.tones[voice + 1], current.key)));
    }
  }
  const [alto, tenor, bass] = notes.map(voice => voice.map(bar => ({ id: genId(), notes: joinHeld(bar) })));
  return {
    ok: true,
    harmony: { alto, tenor, bass, mode, chords: chosen.map(candidate => chordLabel(candidate.kind, candidate.inversion, mode)) },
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
