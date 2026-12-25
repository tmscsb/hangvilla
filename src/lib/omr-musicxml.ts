/**
 * MusicXML from an OMR program (homr) as page text: the two staffs of a hymn (S+A over
 * T+B) or one staff per voice, split into four choir voices, systems kept, and where
 * each bar sits on the picture (homr writes `<!-- imgpos: x, y -->` on every note).
 *
 * A small string reader, not a full MusicXML parser: it reads what OMR programs write
 * (parts, measures, notes, chords, two voices with backup/forward, rests, dots,
 * new-system marks). It runs anywhere (no DOM), so the command line can use it.
 */
import { CHOIR_VOICES, getMeasureCapacity, type ChoirVoice, type TimeSignature } from './music';
import type { DetectLayout } from './page-detect';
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
const STEP_ORDER = 'CDEFGAB';
const SHARP_ORDER = 'FCGDAEB';

function tag(xml: string, name: string): string | undefined {
  return new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1];
}

function parseParts(xml: string): { parts: PartMeasure[][]; keySignature: number; timeSignature: [number, number]; title?: string } {
  const keySignature = Number(tag(xml, 'fifths') ?? 0);
  const timeSignature: [number, number] = [Number(tag(xml, 'beats') ?? 4), Number(tag(xml, 'beat-type') ?? 4)];
  const title = tag(xml, 'work-title') ?? tag(xml, 'movement-title');
  const parts: PartMeasure[][] = [];
  let divisions = 1;
  const partXmls = xml.split(/<part\s/).slice(1);
  for (const part of partXmls) {
    const measures: PartMeasure[] = [];
    // Hymns print the clef only at the start: a different clef later is the OMR program's
    // guess for a system without one. Keep the first and move those notes onto it.
    let firstClef: number | undefined;
    let shift = 0;
    for (const measureXml of part.split(/<measure\b/).slice(1)) {
      divisions = Number(tag(measureXml, 'divisions') ?? divisions);
      const clef = clefBottom(measureXml);
      // Only with a part per staff: a single part may hold both staffs as alternating lines.
      if (clef !== undefined && partXmls.length > 1) {
        firstClef ??= clef;
        shift = firstClef - clef;
      }
      const events: OmrEvent[] = [];
      let time = 0;
      let lastStart = 0;
      const tokens = measureXml.match(/<note>[\s\S]*?<\/note>(?:\s*<!--[^>]*-->)?|<backup>[\s\S]*?<\/backup>|<forward>[\s\S]*?<\/forward>/g) ?? [];
      for (const token of tokens) {
        const duration = Number(tag(token, 'duration') ?? 0);
        if (token.startsWith('<backup')) { time -= duration; continue; }
        if (token.startsWith('<forward')) { time += duration; continue; }
        const chord = token.includes('<chord');
        const position = /imgpos:\s*([\d.]+),\s*([\d.]+)/.exec(token);
        const tie = /<tied[^>]*type="start"/.test(token) || /<tie[^>]*type="start"/.test(token);
        let pitch: OmrEvent['pitches'][number] | null = token.includes('<pitch>')
          ? { step: tag(token, 'step') ?? 'C', alter: Number(tag(token, 'alter') ?? 0), octave: Number(tag(token, 'octave') ?? 4), ...(tie ? { tie } : {}) }
          : null;
        if (pitch && shift) {
          const at = pitch.octave * 7 + STEP_ORDER.indexOf(pitch.step) + shift;
          const step = STEP_ORDER[((at % 7) + 7) % 7];
          pitch = { step, octave: Math.floor(at / 7), alter: token.includes('<accidental') ? pitch.alter : keyAlter(step, keySignature), ...(tie ? { tie } : {}) };
        }
        if (chord && events.length) {
          const previous = events[events.length - 1];
          if (pitch) previous.pitches.push(pitch);
          if (/<slur[^>]*type="start"/.test(token)) previous.slur = true;
          continue;
        }
        const event: OmrEvent = {
          voice: Number(tag(token, 'voice') ?? 1),
          at: time,
          length: duration,
          type: tag(token, 'type') ?? 'quarter',
          dotted: token.includes('<dot'),
          rest: token.includes('<rest'),
          pitches: pitch ? [pitch] : [],
          ...(/<slur[^>]*type="start"/.test(token) ? { slur: true } : {}),
          ...(position ? { x: Number(position[1]), y: Number(position[2]) } : {}),
        };
        events.push(event);
        lastStart = time;
        time += duration;
      }
      void lastStart;
      for (const event of events) event.pitches.sort((a, b) => midiOf(a) - midiOf(b));
      measures.push({ events, newSystem: /<print[^>]*new-system="yes"/.test(measureXml), divisions });
    }
    parts.push(measures);
  }
  return { parts, keySignature, timeSignature, title };
}

/** The diatonic step (octave·7 + C=0…B=6) of a measure's clef's bottom line, if it sets one. */
function clefBottom(measureXml: string): number | undefined {
  const clef = /<clef[^>]*>([\s\S]*?)<\/clef>/.exec(measureXml)?.[1];
  if (!clef) return undefined;
  const sign = tag(clef, 'sign');
  const line = Number(tag(clef, 'line') ?? 2);
  const base = sign === 'F' ? 3 * 7 + 3 : sign === 'C' ? 4 * 7 : 4 * 7 + 4;
  return base - 2 * (line - 1) + 7 * Number(tag(clef, 'clef-octave-change') ?? 0);
}

function midiOf(pitch: { step: string; alter: number; octave: number }): number {
  return 12 * (pitch.octave + 1) + [0, 2, 4, 5, 7, 9, 11][STEP_ORDER.indexOf(pitch.step)] + pitch.alter;
}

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

/**
 * One voice of a staff that holds two (upper or lower): voice 1 gives the upper voice's
 * notes (top of a chord); the lower voice takes voice 2 where there is one and the
 * bottom of voice 1's chords elsewhere.
 */
function voiceBar(measure: PartMeasure | undefined, which: 'upper' | 'lower' | 'only', keySignature: number): string {
  if (!measure) return '';
  const one = measure.events.filter(event => event.voice === 1);
  const two = measure.events.filter(event => event.voice !== 1);
  const take = (event: OmrEvent, top: boolean) => {
    if (event.rest || !event.pitches.length) return `r${length(event)}`;
    const pitch = top ? event.pitches[event.pitches.length - 1] : event.pitches[0];
    return `${pitchText(pitch, keySignature)}${length(event)}${tieMark([pitch])}`;
  };
  if (which === 'only') return one.map(event => event.rest ? `r${length(event)}` : `${event.pitches.map(p => pitchText(p, keySignature)).join('+')}${length(event)}${tieMark(event.pitches)}`).join(' ');
  if (which === 'upper' || !two.length) return one.map(event => take(event, which === 'upper')).join(' ');
  // Lower voice: voice 2 where it sounds, voice 1's bottom notes in the gaps.
  const merged: OmrEvent[] = [...two];
  for (const event of one) {
    const covered = two.some(other => other.at < event.at + event.length && other.at + other.length > event.at);
    if (!covered) merged.push(event);
  }
  return merged.sort((a, b) => a.at - b.at).map(event => take(event, false)).join(' ');
}

export interface OmrReading {
  page: PageText;
  boxes: BarBox[];
  /** Where the OMR program saw a slur: one syllable held over notes, "_" in the lyrics. */
  slurs: BarProblem[];
}

/** Read OMR MusicXML (homr) into page text. `layout` as in Auto-detect; `single`: whose melody a one-voice page is. */
export function readOmrMusicXml(xml: string, options: { layout?: DetectLayout; single?: ChoirVoice; title?: string; height?: number } = {}): OmrReading {
  return partsToReading(parseParts(xml), options);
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
  const voices: Array<{ voice: ChoirVoice; part: number; which: 'upper' | 'lower' | 'only' }> = layout === 'satb-2'
    ? [
      { voice: 'soprano', part: 0, which: 'upper' },
      { voice: 'alto', part: 0, which: 'lower' },
      { voice: 'tenor', part: 1, which: 'upper' },
      { voice: 'bass', part: 1, which: 'lower' },
    ]
    : (layout === 'melody' ? [options.single ?? 'soprano'] : CHOIR_VOICES.slice(0, parts.length)).map((voice, part) => ({ voice, part, which: 'only' as const }));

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
      const staff = layout === 'satb-2' ? (partIndex === 0 ? 'upper staff (S/A)' : 'lower staff (T/B)') : VOICE_LETTERS[voices[partIndex]?.voice ?? 'soprano'];
      slurs.push({
        bar: page.pickup ? index : index + 1,
        system: systemIndex + 1,
        position: position + 1,
        message: `slur from note ${at + 1} in the ${staff}: if it joins notes of one voice, that syllable is held ("_" in the lyrics)`,
      });
    });
  })));
  return { page, boxes, slurs };
}
