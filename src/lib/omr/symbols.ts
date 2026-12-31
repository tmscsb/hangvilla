/**
 * From the symbols the staff reader wrote (tromr.ts) to measures: which notes start
 * together, when each starts in its bar, and which voice of the staff sings it.
 *
 * The reader says which notes start together (it joins them with "chord") but not when:
 * a group starts when the earliest note still sounding ends, and never before the notes
 * of its own voices have ended (the rule homr uses, as its training data is grouped).
 */
import { keyAlter, type OmrEvent, type PartMeasure } from '../omr-musicxml';
import type { StaffSymbol } from './tromr';

/** Divisions per quarter note: fine enough for dotted sixteenths and triplets. */
export const DIVISIONS = 48;
const WHOLE = DIVISIONS * 4;

export interface StaffReading {
  measures: PartMeasure[];
  /** Diatonic step (octave·7 + C=0…B=6) of the clef's bottom line, when the staff shows a clef. */
  clefBottom?: number;
  clef?: 'treble' | 'treble8' | 'bass';
  keySignature?: number;
  /** The lower number of the time signature, when the staff shows one. */
  beatUnit?: number;
  /** Notes read as triplets or shorter than a sixteenth: page text has neither. */
  approximated: number[];
}

interface Timed {
  symbol: StaffSymbol;
  length: number;
  type: string;
  dotted: boolean;
  /** Not a plain note value (triplet, 32nd…): written as the nearest plain one. */
  rough: boolean;
}

const TYPES: Record<number, string> = { 1: 'whole', 2: 'half', 4: 'quarter', 8: 'eighth', 16: '16th' };

function timed(symbol: StaffSymbol): Timed | null {
  const match = /^(note|rest)_(\d+)(G?)(\.*)$/.exec(symbol.rhythm);
  if (!match) return null;
  if (match[3]) return null; // grace notes take no time and are not sung in a hymn
  const base = Number(match[2]);
  const dots = match[4].length;
  if (base === 0) return { symbol, length: WHOLE, type: 'whole', dotted: false, rough: false }; // a whole-bar rest
  // A number that is no power of two is a tuplet of the next smaller note value.
  const plain = 2 ** Math.floor(Math.log2(base));
  let length = WHOLE / base;
  if (dots >= 1) length *= 1.5;
  if (dots >= 2) length *= 7 / 6;
  const value = Math.min(16, plain);
  return { symbol, length, type: TYPES[value], dotted: dots > 0, rough: plain !== base || plain > 16 };
}

const STEPS = 'CDEFGAB';
const isBarline = (rhythm: string) => rhythm.includes('barline') || rhythm.startsWith('repeat');

function clefBottomOf(rhythm: string): number | undefined {
  const match = /^clef_([GFC])(\d)(?:_8v([ab]))?$/.exec(rhythm);
  if (!match) return undefined;
  const base = match[1] === 'F' ? 3 * 7 + 3 : match[1] === 'C' ? 4 * 7 : 4 * 7 + 4;
  return base - 2 * (Number(match[2]) - 1) + (match[3] === 'b' ? -7 : match[3] === 'a' ? 7 : 0);
}

/** Octaves between how a clef's notes look and how they sound: −1 for the tenor's treble clef with a small 8. */
const octaveOf = (rhythm: string): number => (rhythm.endsWith('_8vb') ? -1 : rhythm.endsWith('_8va') ? 1 : 0);

/**
 * A slur onto the same pitch is a tie. Over all the bars of a staff's part, in order: the next
 * note may stand in the next bar, or at the start of the next line.
 */
export function slursToTies(measures: PartMeasure[]): void {
  for (const voice of [1, 2]) {
    const line = measures.flatMap((measure, bar) => measure.events.filter(event => event.voice === voice).map(event => ({ event, bar })));
    line.forEach(({ event, bar }, index) => {
      const next = line[index + 1];
      if (!event.slur || !next || next.bar > bar + 1 || event.pitches.length !== 1 || next.event.pitches.length !== 1) return;
      const [a, b] = [event.pitches[0], next.event.pitches[0]];
      if (a.step === b.step && a.octave === b.octave) {
        a.tie = true;
        b.alter = a.alter;
        delete event.slur;
      }
    });
  }
}

/** The measures of one staff, from its symbols. `toPage` maps the reader's rough positions onto the page. */
export function readStaffSymbols(
  symbols: StaffSymbol[],
  keySignature: number,
  toPage: (x: number, y: number) => { x: number; y: number },
): StaffReading {
  const reading: StaffReading = { measures: [], approximated: [] };

  // Symbols that start together.
  const groups: StaffSymbol[][] = [];
  let joining = false;
  for (const symbol of symbols) {
    if (symbol.rhythm === 'chord') { joining = true; continue; }
    if (joining && groups.length) groups[groups.length - 1].push(symbol);
    else groups.push([symbol]);
    joining = false;
  }

  let events: OmrEvent[] = [];
  let time = 0;
  let sounding: number[] = [];
  let voiceFree = new Map<string, number>();
  let sawNote = false;
  // The reader writes pitches as they look on the staff; from here on they are as they sound.
  let octave = 0;
  const close = () => {
    reading.measures.push({ events, newSystem: false, divisions: DIVISIONS });
    events = [];
    time = 0;
    sounding = [];
    voiceFree = new Map();
  };

  for (const group of groups) {
    const notes = group.map(timed).filter((entry): entry is Timed => entry !== null);
    if (!notes.length) {
      for (const symbol of group) {
        if (isBarline(symbol.rhythm)) {
          // A barline before the first note is the line at the staff's start, not the end of a bar.
          if (sawNote && events.length) close();
        } else if (!sawNote && symbol.rhythm.startsWith('clef') && reading.clefBottom === undefined) {
          reading.clefBottom = clefBottomOf(symbol.rhythm);
          octave = octaveOf(symbol.rhythm);
          reading.clef = symbol.rhythm.startsWith('clef_F') ? 'bass' : symbol.rhythm.endsWith('_8vb') ? 'treble8' : 'treble';
        } else if (!sawNote && symbol.rhythm.startsWith('keySignature') && reading.keySignature === undefined) {
          reading.keySignature = Number(symbol.rhythm.split('_')[1]);
        } else if (symbol.rhythm.startsWith('timeSignature') && reading.beatUnit === undefined) {
          reading.beatUnit = Number(symbol.rhythm.split('/')[1]) || undefined;
        }
      }
      continue;
    }
    sawNote = true;
    time = Math.max(time, ...notes.map(note => voiceFree.get(note.symbol.position) ?? 0));
    const start = time;

    // One event per voice of the staff: its notes here are a chord.
    const byVoice = new Map<string, Timed[]>();
    for (const note of notes) byVoice.set(note.symbol.position, [...(byVoice.get(note.symbol.position) ?? []), note]);
    for (const [position, members] of byVoice) {
      // Notes of different lengths in one voice: the shortest frees it (and is what is written).
      const lead = members.reduce((a, b) => (b.length < a.length ? b : a));
      const where = toPage(lead.symbol.x, lead.symbol.y);
      const pitched = members.filter(member => member.symbol.rhythm.startsWith('note') && /^[A-G]\d$/.test(member.symbol.pitch));
      const event: OmrEvent = {
        voice: position.endsWith('2') ? 2 : 1,
        at: start,
        length: lead.length,
        type: lead.type,
        dotted: lead.dotted,
        rest: !pitched.length,
        pitches: pitched.map(member => {
          const step = member.symbol.pitch[0];
          const lift = member.symbol.lift;
          const alter = lift === '#' ? 1 : lift === 'b' ? -1 : lift === '##' ? 2 : lift === 'bb' ? -2 : lift === 'N' ? 0 : keyAlter(step, keySignature);
          return { step, alter, octave: Number(member.symbol.pitch[1]) + octave };
        }).sort((a, b) => (a.octave * 7 + STEPS.indexOf(a.step)) - (b.octave * 7 + STEPS.indexOf(b.step))),
        ...(members.some(member => /slurStart/.test(member.symbol.slur)) ? { slur: true } : {}),
        x: where.x,
        y: where.y,
      };
      if (members.some(member => member.rough)) reading.approximated.push(reading.measures.length);
      events.push(event);
      voiceFree.set(position, start + lead.length);
      sounding.push(start + lead.length);
    }
    time = Math.min(...sounding.filter(end => end > start));
    sounding = sounding.filter(end => end > time);
  }
  if (events.length) close();

  slursToTies(reading.measures);
  return reading;
}

/** Move every pitch of a staff by diatonic steps (its clef was read wrongly), accidentals from the key. */
export function shiftStaff(measures: PartMeasure[], steps: number, keySignature: number): void {
  if (!steps) return;
  for (const measure of measures) {
    for (const event of measure.events) {
      for (const pitch of event.pitches) {
        const at = pitch.octave * 7 + STEPS.indexOf(pitch.step) + steps;
        const printed = pitch.alter !== keyAlter(pitch.step, keySignature);
        pitch.step = STEPS[((at % 7) + 7) % 7];
        pitch.octave = Math.floor(at / 7);
        if (!printed) pitch.alter = keyAlter(pitch.step, keySignature);
      }
    }
  }
}
