/**
 * Row text: the notes of one traced row written as plain text, so they can be
 * typed (by a person, or by an AI assistant reading the picture) instead of
 * tapped onto the staff one by one. The text round-trips: formatRowText shows a
 * row's marks in the same notation that rowMarksFromText reads.
 *
 *   G4:q A4:e B4 | C5:h. r:q | Bb4+D5:h F#4:h
 *
 * - A note is its letter, an accidental only if one is printed before it
 *   (# b n), and the octave (C4 = middle C). Notes are written as printed: the
 *   key signature is applied by the app, and in the tenor 8-clef the app sounds
 *   them an octave lower.
 * - `:w :h :q :e :s` (or :1 :2 :4 :8 :16) is the length; `.` after it adds a
 *   dot. Without a length a note takes the length of the one before it.
 * - `r` is a rest, `|` a barline, `C4+E4+G4` a chord.
 */
import {
  genId as defaultGenId,
  staffStepOf,
  staffStepToNote,
  type Accidental,
  type Clef,
  type Duration,
  type NoteName,
} from '$lib/music';
import {
  CHORD_X_TOLERANCE,
  MAX_STAFF_STEP,
  MIDDLE_LINE_STEP,
  MIN_STAFF_STEP,
  rowStepY,
  type TraceMark,
  type TraceRow,
} from '$lib/trace-project';

export const ROW_TEXT_HELP =
  'Notes as printed: letter, accidental only if printed (# b n), octave (C4 = middle C). ' +
  'Length :w :h :q :e :s, add . for dotted; a note without a length repeats the previous one. ' +
  'r = rest, | = barline, C4+E4 = chord. Example: G4:q A4:e B4 | C5:h. r:q';

interface TextPitch {
  name: NoteName;
  accidental: Accidental;
  octave: number;
}

export type TextItem =
  | { kind: 'note'; pitches: TextPitch[]; duration: Duration; dotted: boolean; tie?: boolean }
  | { kind: 'rest'; duration: Duration; dotted: boolean }
  | { kind: 'bar' };

export type RowTextResult =
  | { ok: true; marks: TraceMark[]; notes: number }
  | { ok: false; error: string };

const LENGTHS: Record<string, Duration> = {
  w: '1', h: '2', q: '4', e: '8', s: '16',
  '1': '1', '2': '2', '4': '4', '8': '8', '16': '16',
};
const LENGTH_LETTER: Record<Duration, string> = { '1': 'w', '2': 'h', '4': 'q', '8': 'e', '16': 's' };
const ACCIDENTALS: Record<string, Accidental> = { '#': '#', '♯': '#', b: 'b', '♭': 'b', n: 'n', '♮': 'n' };
const PITCH = /^([a-g])([#♯b♭n♮]?)(-?\d)$/i;
const LENGTH = /^(16|[1248whqes])(\.?)$/i;

/** Written pitches are read in the printed clef; the tenor 8-clef prints like a treble clef. */
function printedClef(clef: Clef): Clef {
  return clef === 'treble8' ? 'treble' : clef;
}

/** Parse note text (see ROW_TEXT_HELP) into notes, rests and barlines. */
export function parseNoteText(text: string): { ok: true; items: TextItem[] } | { ok: false; error: string } {
  const items: TextItem[] = [];
  let duration: Duration = '4';
  let dotted = false;
  const tokens = text.replace(/\|/g, ' | ').split(/[\s,;]+/).filter(Boolean);

  for (const token of tokens) {
    if (token === '|') {
      items.push({ kind: 'bar' });
      continue;
    }
    // "~" at the end ties the note to the next one.
    const tie = token.endsWith('~');
    const [body, length, ...extra] = (tie ? token.slice(0, -1) : token).split(/[:/]/);
    if (extra.length) return { ok: false, error: `"${token}": use one ":" before the length, e.g. C4:q` };
    if (length !== undefined) {
      const match = LENGTH.exec(length);
      if (!match) return { ok: false, error: `"${token}": unknown length "${length}" (use w h q e s, or 1 2 4 8 16, with . for dotted)` };
      duration = LENGTHS[match[1].toLowerCase()];
      dotted = match[2] === '.';
    }
    if (/^r$/i.test(body)) {
      items.push({ kind: 'rest', duration, dotted });
      continue;
    }
    const pitches: TextPitch[] = [];
    for (const part of body.split('+')) {
      const match = PITCH.exec(part);
      if (!match) {
        const where = part === token ? `"${token}"` : `"${part}" in "${token}"`;
        return { ok: false, error: `${where} is not a note (write e.g. C4, F#4, Bb3)` };
      }
      pitches.push({
        name: match[1].toUpperCase() as NoteName,
        accidental: ACCIDENTALS[match[2]] ?? '',
        octave: Number(match[3]),
      });
    }
    items.push(tie ? { kind: 'note', pitches, duration, dotted, tie } : { kind: 'note', pitches, duration, dotted });
  }
  return { ok: true, items };
}

/** Where each item goes along the row: reuse the x of the notes already there when the count matches. */
function slotXs(row: TraceRow, items: TextItem[], existing: TraceMark[]): number[] {
  const onsets = existing
    .filter(mark => !mark.barline && !(mark.chord && !mark.isRest))
    .map(mark => mark.x)
    .sort((a, b) => a - b);
  const onsetCount = items.filter(item => item.kind !== 'bar').length;

  if (onsetCount > 0 && onsets.length === onsetCount) {
    const xs: number[] = [];
    let next = 0;
    items.forEach((item, index) => {
      if (item.kind !== 'bar') {
        xs[index] = onsets[next++];
        return;
      }
      const before = next > 0 ? onsets[next - 1] : row.x;
      const after = next < onsets.length ? onsets[next] : row.x + row.width;
      xs[index] = (before + after) / 2;
    });
    return xs;
  }

  // Spread evenly, leaving room for the clef and key signature at the start.
  const start = row.x + row.width * 0.12;
  const end = row.x + row.width * 0.98;
  const step = (end - start) / Math.max(1, items.length);
  return items.map((_, index) => start + step * (index + 0.5));
}

/**
 * The marks for a row typed as text, replacing the row's current marks. Fails
 * with a message naming the token at fault (wrong syntax, or a note too far
 * from the staff for the row's clef, which usually means the clef is wrong).
 */
export function rowMarksFromText(
  row: TraceRow,
  text: string,
  existing: TraceMark[],
  genId: () => string = defaultGenId,
): RowTextResult {
  const parsed = parseNoteText(text);
  if (!parsed.ok) return parsed;
  const rowMarks = existing.filter(mark => mark.rowId === row.id);
  const xs = slotXs(row, parsed.items, rowMarks);
  const clef = printedClef(row.clef);
  const marks: TraceMark[] = [];
  let notes = 0;

  const mark = (x: number, staffStep: number, patch: Partial<TraceMark>): TraceMark => ({
    id: genId(),
    rowId: row.id,
    x,
    y: rowStepY(row, x, staffStep),
    staffStep,
    duration: '4',
    dotted: false,
    isRest: false,
    accidental: '',
    chord: false,
    ...patch,
  });

  for (const [index, item] of parsed.items.entries()) {
    const x = xs[index];
    if (item.kind === 'bar') {
      marks.push(mark(x, MIDDLE_LINE_STEP, { barline: true }));
      continue;
    }
    notes += 1;
    if (item.kind === 'rest') {
      marks.push(mark(x, MIDDLE_LINE_STEP, { duration: item.duration, dotted: item.dotted, isRest: true }));
      continue;
    }
    const sorted = [...item.pitches].sort((a, b) => staffStepOf(a.name, a.octave, clef) - staffStepOf(b.name, b.octave, clef));
    for (const [position, pitch] of sorted.entries()) {
      const staffStep = staffStepOf(pitch.name, pitch.octave, clef);
      if (staffStep < MIN_STAFF_STEP || staffStep > MAX_STAFF_STEP) {
        return {
          ok: false,
          error: `${pitch.name}${pitch.accidental}${pitch.octave} is too far above or below this row's ${row.clef} clef staff (is the row's clef right?)`,
        };
      }
      marks.push(mark(x, staffStep, {
        duration: item.duration,
        dotted: item.dotted,
        accidental: pitch.accidental,
        chord: position > 0,
      }));
    }
  }
  return { ok: true, marks, notes };
}

function lengthText(duration: Duration, dotted: boolean): string {
  return `:${LENGTH_LETTER[duration]}${dotted ? '.' : ''}`;
}

/** A row's marks as text (every length written out, so it reads unambiguously). */
export function formatRowText(row: TraceRow, marks: TraceMark[]): string {
  const clef = printedClef(row.clef);
  const sorted = marks
    .filter(mark => mark.rowId === row.id)
    .sort((a, b) => a.x - b.x || a.staffStep - b.staffStep);
  const tokens: Array<{ pitches: string[]; length: string; x: number; rest: boolean } | '|'> = [];

  for (const mark of sorted) {
    if (mark.barline) {
      tokens.push('|');
      continue;
    }
    if (mark.isRest) {
      tokens.push({ pitches: ['r'], length: lengthText(mark.duration, mark.dotted), x: mark.x, rest: true });
      continue;
    }
    const pitch = staffStepToNote(mark.staffStep, clef);
    const name = `${pitch.name}${mark.accidental}${pitch.octave}`;
    const previous = [...tokens].reverse().find(token => token !== '|');
    if (mark.chord && previous && !previous.rest && Math.abs(previous.x - mark.x) <= CHORD_X_TOLERANCE) {
      previous.pitches.push(name);
      continue;
    }
    tokens.push({ pitches: [name], length: lengthText(mark.duration, mark.dotted), x: mark.x, rest: false });
  }

  return tokens.map(token => token === '|' ? '|' : `${token.pitches.join('+')}${token.length}`).join(' ');
}

/** Instructions to paste into an AI assistant that operates the tracer (computer use or a browser agent). */
export const AI_TRACING_GUIDE = `You are helping me type in a choir score in Hangvilla's picture tracer. The photo of the score is on screen; I want every staff traced onto it.

For each staff line (one row per staff per system, top to bottom):
1. Pick the voice in the left panel (Soprano, Alto, Tenor, Bass), choose the "Row" tool, and drag from the LEFT end of the TOP staff line to the RIGHT end of the BOTTOM staff line of that staff. Zoom in first if the staff is small.
2. Check the row's clef buttons (Treble / Bass / 8vb) match the printed clef. Set the key signature and time signature once under "Key & time" (what the piece opens with). If the key or time changes later in the piece, set that in the editor before tracing: select the bar it changes at and open Marks. Each row is then read with the key and time of the bars it lands on.
3. With the row selected, press "Type notes" (or the T key). Type that staff's notes and press Apply (Ctrl+Enter).
   Notation: ${ROW_TEXT_HELP}
   Write what is printed: only accidentals printed in front of a note (the key signature is added by the app). If two voices share a staff, draw two rows on it (one per voice) and type each voice's notes.
4. Read the preview under the picture and press "Play row" to check. To fix, press "Type notes" again: it shows the row's current notes as text.
5. When all rows are done, press "Apply to score".

If the page is curved, add bend points ("+ Bend point") and drag them onto the staff line.
Browser agents can also use window.hangvillaTracer (call window.hangvillaTracer.help()).`;
