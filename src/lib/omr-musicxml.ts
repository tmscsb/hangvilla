/**
 * What a note reader found on a page as page text: the two staffs of a hymn (S+A over
 * T+B) or one staff per voice, split into the choir voices, systems kept, and where
 * each bar sits on the picture.
 */
import { getMeasureCapacity, type ChoirVoice, type TimeSignature } from './music';
import { layoutVoices, type DetectLayout } from './page-detect';
import type { BarBox } from './page-read';
import { VOICE_LETTERS, type BarProblem, type PageText, type PageTextVoiceLine } from './score-text';

export interface OmrEvent {
  voice: number;
  /** Start within the measure, in divisions. */
  at: number;
  length: number;
  type: string;
  dotted: boolean;
  rest: boolean;
  /** Written pitches, lowest first; `tie`: tied to the next note. */
  pitches: Array<{ step: string; alter: number; octave: number; tie?: boolean }>;
  /** A slur starts on this note (one syllable sung over several notes). */
  slur?: boolean;
  x?: number;
  y?: number;
}

export interface PartMeasure {
  events: OmrEvent[];
  newSystem: boolean;
  divisions: number;
}

const TYPE_LETTER: Record<string, string> = { whole: 'w', half: 'h', quarter: 'q', eighth: 'e', '16th': 's' };
const SHARP_ORDER = 'FCGDAEB';

/** How the key signature alters a step: −1, 0 or +1. */
export function keyAlter(step: string, keySignature: number): number {
  if (keySignature > 0) return SHARP_ORDER.slice(0, keySignature).includes(step) ? 1 : 0;
  if (keySignature < 0) return [...SHARP_ORDER].reverse().join('').slice(0, -keySignature).includes(step) ? -1 : 0;
  return 0;
}

function pitchText(pitch: { step: string; alter: number; octave: number }, keySignature: number): string {
  const printed = pitch.alter === keyAlter(pitch.step, keySignature) ? '' : pitch.alter > 0 ? '#' : pitch.alter < 0 ? 'b' : 'n';
  return `${pitch.step}${printed}${pitch.octave}`;
}

function length(event: Pick<OmrEvent, 'type' | 'dotted'>): string {
  return `:${TYPE_LETTER[event.type] ?? 'q'}${event.dotted ? '.' : ''}`;
}

/** "~" when the note (one pitch, or any pitch of a chord) is tied to the next. */
function tieMark(pitches: Array<{ tie?: boolean }>): string {
  return pitches.some(pitch => pitch.tie) ? '~' : '';
}

export type StaffVoice = 'upper' | 'lower' | 'only';

/**
 * The notes and rests one voice sings in a bar, in order. On a staff that holds two voices,
 * voice 1 gives the upper voice; the lower voice takes voice 2 where there is one and sings
 * along with voice 1 elsewhere.
 */
export function voiceEvents(measure: PartMeasure | undefined, which: StaffVoice): OmrEvent[] {
  if (!measure) return [];
  const one = measure.events.filter(event => event.voice === 1);
  const two = measure.events.filter(event => event.voice !== 1);
  if (which !== 'lower' || !two.length) return one;
  // Lower voice: voice 2 where it sounds, voice 1's bottom notes in the gaps.
  const merged: OmrEvent[] = [...two];
  for (const event of one) {
    const covered = two.some(other => other.at < event.at + event.length && other.at + other.length > event.at);
    if (!covered) merged.push(event);
  }
  return merged.sort((a, b) => a.at - b.at);
}

/** One voice's bar as note text: of a chord, the upper voice sings the top note and the lower one the bottom note. */
function voiceBar(measure: PartMeasure | undefined, which: StaffVoice, keySignature: number): string {
  return voiceEvents(measure, which).map(event => {
    if (event.rest || !event.pitches.length) return `r${length(event)}`;
    const pitches = which === 'only' ? event.pitches : [which === 'upper' ? event.pitches[event.pitches.length - 1] : event.pitches[0]];
    return `${pitches.map(pitch => pitchText(pitch, keySignature)).join('+')}${length(event)}${tieMark(pitches)}`;
  }).join(' ');
}

export interface OmrReading {
  page: PageText;
  boxes: BarBox[];
  /** Where the OMR program saw a slur: one syllable held over notes, "_" in the lyrics. */
  slurs: BarProblem[];
}

/**
 * Page text from what an OMR reader found: for each staff of the score (`parts`: two for a
 * hymn, S+A over T+B, or one per voice) its measures, all parts the same length, a
 * measure's `newSystem` marking where the page starts a new line.
 */
export function partsToReading(
  read: { parts: PartMeasure[][]; keySignature: number; timeSignature: TimeSignature; title?: string },
  options: { layout?: DetectLayout; single?: ChoirVoice; title?: string; height?: number } = {},
): OmrReading {
  const { parts, keySignature, timeSignature, title } = read;
  const layout = options.layout ?? (parts.length === 2 ? 'satb-2' : 'one-per-staff');
  const voices: Array<{ voice: ChoirVoice; part: number; which: StaffVoice }> = layoutVoices(layout, options.single).slice(0, parts.length)
    .flatMap((names, part) => names.map((voice, index) => ({ voice, part, which: names.length === 1 ? 'only' as const : index === 0 ? 'upper' as const : 'lower' as const })));

  const first = parts[0] ?? [];
  const systems: number[][] = [];
  first.forEach((measure, index) => {
    if (!systems.length || (measure.newSystem && index > 0)) systems.push([]);
    systems[systems.length - 1].push(index);
  });

  const page: PageText = {
    title: options.title ?? title ?? 'Read page',
    keySignature,
    timeSignature,
    clefs: layout === 'satb-2' ? { soprano: 'treble', alto: 'treble', tenor: 'bass', bass: 'bass' } : {},
    systems: systems.map(indexes => voices.map(({ voice, part, which }): PageTextVoiceLine => ({
      voice,
      bars: indexes.map(index => voiceBar(parts[part]?.[index], which, keySignature)),
    }))),
    lyrics: {},
  };

  // A short first bar: a pickup.
  const firstLength = Math.max(0, ...parts.map(part => Math.max(0, ...(part[0]?.events ?? []).filter(event => event.voice === 1).map(event => event.at + event.length)) / (part[0]?.divisions || 1)));
  if (timeSignature && firstLength > 0 && firstLength < getMeasureCapacity(timeSignature)) page.pickup = firstLength;

  const boxes: BarBox[] = [];
  systems.forEach((indexes, systemIndex) => {
    const ys = indexes.flatMap(index => parts.flatMap(part => part[index]?.events ?? [])).map(event => event.y).filter((y): y is number => y !== undefined);
    const top = Math.max(0, Math.min(...ys) - 80);
    const bottom = Math.min(options.height ?? Infinity, Math.max(...ys) + 80);
    indexes.forEach((index, position) => {
      const xs = parts.flatMap(part => part[index]?.events ?? []).map(event => event.x).filter((x): x is number => x !== undefined);
      if (!xs.length || !ys.length) return;
      boxes.push({
        bar: page.pickup ? index : index + 1,
        system: systemIndex + 1,
        position: position + 1,
        left: Math.max(0, Math.min(...xs) - 45),
        right: Math.max(...xs) + 45,
        top,
        bottom,
      });
    });
  });
  const slurs: BarProblem[] = [];
  systems.forEach((indexes, systemIndex) => indexes.forEach((index, position) => parts.forEach((part, partIndex) => {
    const sounding = (part[index]?.events ?? []).filter(event => !event.rest).sort((a, b) => a.at - b.at || a.voice - b.voice);
    sounding.forEach((event, at) => {
      if (!event.slur) return;
      const staff = voices.filter(entry => entry.part === partIndex).map(entry => VOICE_LETTERS[entry.voice]).join('/');
      slurs.push({
        bar: page.pickup ? index : index + 1,
        system: systemIndex + 1,
        position: position + 1,
        message: `slur from note ${at + 1} in the ${staff} staff: if it joins notes of one voice, that syllable is held ("_" in the lyrics)`,
      });
    });
  })));
  return { page, boxes, slurs };
}
