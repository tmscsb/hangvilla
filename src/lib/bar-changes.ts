/**
 * Changes of key, time signature and tempo inside a score.
 *
 * A change is stored on the bar it starts in, the same in every staff (`BarChanges` in
 * music.ts), and holds until the next one; bar 1 has none, it is what the score opens
 * with. `keyAt`, `timeAt` and `tempoAt` answer what holds in a bar. This module makes and
 * removes them. A new time signature divides the bars it reaches again (`rebar`), all
 * parts together, so they never drift apart.
 */
import { changeTimeSignature, chordGroups, groupBeats, midiOf, tieLandsOn, voiceBeats, voiceNotes, withBarChanges, withoutPickup, type Voice } from './editor';
import {
  BEAT_EPS,
  barChanges,
  barSigns,
  createEmptyMeasure,
  genId,
  getMeasureCapacity,
  keyAt,
  MARKS,
  noteInKey,
  normalizeChordFlags,
  sameTime,
  tempoAt,
  timeAt,
  type BarChanges,
  type Mark,
  type Measure,
  type Note,
  type Sheet,
  type TimeSignature,
} from './music';
import { splitRest } from './notation';

/** What can change at a bar, and the values it takes. */
export interface ChangeValues {
  key: number;
  time: TimeSignature;
  tempo: number;
}
export type ChangeKind = keyof ChangeValues;

const FIELDS = { key: 'keyChange', time: 'timeChange', tempo: 'tempoChange' } as const;
const OPENING = { key: 'keySignature', time: 'timeSignature', tempo: 'tempo' } as const;

function valueAt<K extends ChangeKind>(sheet: Sheet, kind: K, index: number): ChangeValues[K] {
  return (kind === 'key' ? keyAt(sheet, index) : kind === 'time' ? timeAt(sheet, index) : tempoAt(sheet, index)) as ChangeValues[K];
}

function same<K extends ChangeKind>(kind: K, a: ChangeValues[K], b: ChangeValues[K]): boolean {
  return kind === 'time' ? sameTime(a as TimeSignature, b as TimeSignature) : a === b;
}

function stored<K extends ChangeKind>(sheet: Sheet, kind: K, index: number): ChangeValues[K] | undefined {
  return sheet.staves[0]?.measures[index]?.[FIELDS[kind]] as ChangeValues[K] | undefined;
}

function store<K extends ChangeKind>(sheet: Sheet, kind: K, index: number, value: ChangeValues[K] | undefined): Sheet {
  return withBarChanges(sheet, index, { ...barChanges(sheet.staves[0]?.measures[index]), [FIELDS[kind]]: value });
}

/** Whether something is printed at bar `index`: another value than in the bar before. */
export function changesAt(sheet: Sheet, kind: ChangeKind, index: number): boolean {
  return index > 0 && !same(kind, valueAt(sheet, kind, index), valueAt(sheet, kind, index - 1));
}

/** Whether anything changes in the course of the score. */
export function hasBarChanges(sheet: Pick<Sheet, 'staves'>): boolean {
  return !!sheet.staves[0]?.measures.some(measure => Object.keys(barChanges(measure)).length);
}

/**
 * Another key, time signature or tempo from bar `from` on, up to the next change of that
 * kind; `undefined` takes the change away. With `to`, only bars `from`…`to` get it and the
 * bar after them goes back to what it had. Notes keep their written signs under a new key,
 * and are divided into new bars under a new time signature: null when a triplet would be
 * cut in two by that.
 */
export function setBarChange<K extends ChangeKind>(sheet: Sheet, kind: K, from: number, value: ChangeValues[K] | undefined, to?: number): Sheet | null {
  const count = sheet.staves[0]?.measures.length ?? 0;
  if (from < 0 || from >= count || (from === 0 && value === undefined)) return sheet;
  if (kind === 'time' && from === 0 && to === undefined && !hasBarChanges(sheet)) return changeTimeSignature(sheet, value as TimeSignature);

  const before = from > 0 ? valueAt(sheet, kind, from - 1) : undefined;
  const target = (value === undefined ? before : value) as ChangeValues[K];
  const removing = from > 0 && same(kind, target, before as ChangeValues[K]);

  let end = to ?? count - 1;
  if (to === undefined) for (let index = from + 1; index < count; index++) if (stored(sheet, kind, index) !== undefined) { end = index - 1; break; }
  const after = end + 1 < count ? valueAt(sheet, kind, end + 1) : undefined;

  let next = sheet;
  if (kind === 'time') {
    const alreadyThere = Array.from({ length: end - from + 1 }, (_, index) => timeAt(sheet, from + index)).every(time => sameTime(time, target as TimeSignature));
    if (from === 0 && !(alreadyThere && target)) next = withoutPickup(next);
    if (!alreadyThere && target) {
      const divided = rebar(next, from, end, getMeasureCapacity(target as TimeSignature));
      if (!divided) return null;
      ({ sheet: next, end } = divided);
    }
  }
  for (let index = Math.max(1, from); index <= end; index++) if (stored(next, kind, index) !== undefined) next = store(next, kind, index, undefined);
  if (from === 0) next = { ...next, [OPENING[kind]]: target };
  else if (!removing) next = store(next, kind, from, target);

  // The bar after: it keeps what it had when only some bars change, and says nothing that holds already.
  if (after !== undefined) {
    const own = stored(next, kind, end + 1) !== undefined;
    if (to !== undefined && !own) next = store(next, kind, end + 1, after);
    if ((removing || to !== undefined) && same(kind, after, target)) next = store(next, kind, end + 1, undefined);
  }
  return next;
}

// ─────────────────────────────────────────────── new bars for a new time signature

/**
 * Divide bars `from`…`end` of every staff into bars of `capacity`. Repeats, endings, double
 * bars and other changes stay with the music they stand at: a bar line is kept there.
 */
function rebar(sheet: Sheet, from: number, end: number, capacity: number): { sheet: Sheet; end: number } | null {
  const lead = sheet.staves[0].measures;
  const begins = (index: number) => {
    const [bar, previous] = [lead[index], lead[index - 1]];
    return index === from || !!bar.repeatStart || bar.keyChange !== undefined || bar.tempoChange !== undefined
      || bar.ending !== previous.ending || !!previous.repeatEnd || !!previous.doubleBar;
  };
  const rows: Measure[][] = sheet.staves.map(() => []);
  for (let start = from; start <= end;) {
    let stop = start;
    while (stop < end && !begins(stop + 1)) stop++;
    const old = sheet.staves.map(staff => staff.measures.slice(start, stop + 1));
    const divided = divideBars(old, () => capacity, keyAt(sheet, start));
    if (!divided) return null;
    const last = divided[0].length - 1;
    const { repeatStart, ending } = barSigns(lead[start]);
    const { repeatEnd, doubleBar } = barSigns(lead[stop]);
    divided.forEach((bars, row) => rows[row].push(...bars.map((notes, index) => ({
      id: old[row][index]?.id ?? genId(),
      notes,
      ...(ending ? { ending } : {}),
      ...(index === 0 ? { ...(repeatStart ? { repeatStart } : {}), ...barChanges({ ...lead[start], timeChange: undefined }) } : {}),
      ...(index === last ? { ...(repeatEnd ? { repeatEnd } : {}), ...(doubleBar ? { doubleBar } : {}) } : {}),
    }))));
    start = stop + 1;
  }
  return {
    sheet: { ...sheet, staves: sheet.staves.map((staff, row) => ({ ...staff, measures: [...staff.measures.slice(0, from), ...rows[row], ...staff.measures.slice(end + 1)] })) },
    end: from + rows[0].length - 1,
  };
}

/** A chord group (or rest) at its moment, before it is put into new bars. */
interface Piece {
  group: Note[];
  at: number;
  beats: number;
  /** Joined from tied notes, so its written length has to be found again. */
  joined: boolean;
}

/**
 * The notes of some bars (one row per staff) divided into bars of other lengths: per row
 * and new bar. A bar counts as long as its longest voice; the others are filled up with
 * rests, so the parts stay together. A note over a new bar line becomes two tied ones, and
 * tied notes that an old bar line divided become one again. An empty bar stays one empty
 * bar. Null when a bar line would fall inside a triplet note.
 */
export function divideBars(rows: Measure[][], capacityAt: (bar: number) => number, key: number): Note[][][] | null {
  const out: Note[][][] = rows.map(() => []);
  const count = Math.max(...rows.map(row => row.length));
  const lengths = Array.from({ length: count }, (_, index) => Math.max(0, ...rows.flatMap(row => [voiceBeats(row[index], 1), voiceBeats(row[index], 2)])));
  for (let first = 0; first < count;) {
    if (lengths[first] < BEAT_EPS) {
      for (const row of out) row.push([]);
      first++;
      continue;
    }
    let last = first;
    while (last + 1 < count && lengths[last + 1] > BEAT_EPS) last++;
    const total = lengths.slice(first, last + 1).reduce((sum, beats) => sum + beats, 0);
    // Where the new bars start.
    const starts = [0];
    for (let at = capacityAt(out[0].length); at < total - BEAT_EPS; at += capacityAt(out[0].length + starts.length - 1)) starts.push(at);
    for (const [index, row] of rows.entries()) {
      const bars: Note[][] = starts.map(() => []);
      for (const voice of [1, 2] as Voice[]) {
        const divided = placePieces(piecesOf(row.slice(first, last + 1), voice, lengths.slice(first, last + 1), key), starts, voice);
        if (!divided) return null;
        divided.forEach((notes, bar) => bars[bar].push(...notes));
      }
      out[index].push(...bars.map(normalizeChordFlags));
    }
    first = last + 1;
  }
  return out;
}

/** One voice of some bars as pieces in time; tied notes with an old bar line between them are one piece. */
function piecesOf(bars: Measure[], voice: Voice, lengths: number[], key: number): Piece[] {
  const pieces: Piece[] = [];
  let barStart = 0;
  bars.forEach((bar, index) => {
    let at = barStart;
    for (const group of chordGroups(voiceNotes(bar, voice))) {
      const beats = groupBeats(group);
      const previous = pieces[pieces.length - 1];
      if (index > 0 && at === barStart && previous && Math.abs(previous.at + previous.beats - at) < BEAT_EPS && isTiedOn(previous.group, group, key)) {
        pieces[pieces.length - 1] = { group: joinTied(previous.group, group, key), at: previous.at, beats: previous.beats + beats, joined: true };
      } else {
        pieces.push({ group, at, beats, joined: false });
      }
      at += beats;
    }
    barStart += lengths[index];
  });
  return pieces;
}

/** Whether `next` only holds on what `group` began: every note tied to one of it, with nothing new written there. */
function isTiedOn(group: Note[], next: Note[], key: number): boolean {
  const [root] = next;
  if (group.length !== next.length || group[0].triplet || root.triplet || root.isRest) return false;
  if (root.lyric || root.verses?.length || root.dynamic || root.text || root.hairpinStart || root.slurStart || root.marks?.some(mark => !ENDS.has(mark))) return false;
  return group.every(note => tieLandsOn(note, next, key).length > 0);
}

function joinTied(group: Note[], next: Note[], key: number): Note[] {
  const [end] = next;
  return group.map((note, index) => {
    const { tie: _tie, ...rest } = note;
    const goesOn = next.find(other => midiOf(other, key) === midiOf(note, key))?.tie;
    return {
      ...rest,
      ...(goesOn ? { tie: true } : {}),
      ...(index === 0 ? definedOnly({ hairpinStop: note.hairpinStop || end.hairpinStop, slurStop: note.slurStop || end.slurStop, marks: joinMarks(note.marks, end.marks) }) : {}),
    };
  });
}

/** Marks that belong to where a note ends; the others are at its beginning. */
const ENDS = new Set<Mark>(['fermata', 'breath']);

function joinMarks(...lists: Array<Mark[] | undefined>): Mark[] | undefined {
  const all = lists.flatMap(list => list ?? []);
  return all.length ? MARKS.filter(mark => all.includes(mark)) : undefined;
}

function definedOnly<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined && entry !== false)) as Partial<T>;
}

/** Put the pieces of a voice into bars that start at `starts`. */
function placePieces(pieces: Piece[], starts: number[], voice: Voice): Note[][] | null {
  const bars: Note[][] = starts.map(() => []);
  const barAt = (at: number) => starts.filter(start => start <= at + BEAT_EPS).length - 1;
  let used = 0;
  for (const { group, at, beats, joined } of pieces) {
    // Rests up to here; an empty rest of a bar before this one needs none.
    const gap = at - Math.max(used, starts[barAt(at)]);
    if (gap > BEAT_EPS) {
      const rests = values(gap);
      if (!rests) return null;
      bars[barAt(at)].push(...rests.map(value => rest(value, voice)));
    }
    used = at + beats;
    const cuts = [at, ...starts.filter(start => start > at + BEAT_EPS && start < used - BEAT_EPS), used];
    if (cuts.length === 2 && !joined) {
      bars[barAt(at)].push(...group);
      continue;
    }
    if (group[0].triplet) return null;
    const parts: Array<{ bar: number; value: Value }> = [];
    for (let index = 0; index + 1 < cuts.length; index++) {
      const lengths = values(cuts[index + 1] - cuts[index]);
      if (!lengths) return null;
      parts.push(...lengths.map(value => ({ bar: barAt(cuts[index]), value })));
    }
    parts.forEach(({ bar, value }, index) => bars[bar].push(...group.map(note => partOf(note, value, index === 0, index === parts.length - 1))));
  }
  return bars;
}

type Value = Pick<Note, 'duration' | 'dotted'>;

/** `beats` as written note values, or null when these cannot add up to it. */
function values(beats: number): Value[] | null {
  const parts = splitRest(beats);
  const sum = parts.reduce((total, part) => total + groupBeats([part as Note]), 0);
  return Math.abs(sum - beats) < 1e-3 ? parts : null;
}

function rest(value: Value, voice: Voice): Note {
  return { id: genId(), noteName: 'B', accidental: '', octave: 4, ...value, isRest: true, ...(voice === 2 ? { voice } : {}) };
}

/** The first, a middle or the last of the tied notes that a note is divided into. */
function partOf(note: Note, value: Value, first: boolean, last: boolean): Note {
  const { tie, marks, lyric, verses, dynamic, text, hairpinStart, hairpinStop, slurStart, slurStop, ...bare } = note;
  return {
    ...bare,
    ...value,
    id: first ? note.id : genId(),
    ...definedOnly({
      tie: note.isRest ? undefined : last ? tie : true,
      marks: joinMarks(marks?.filter(mark => ENDS.has(mark) ? last : first)),
      ...(first ? { lyric, verses, dynamic, text, hairpinStart, slurStart } : {}),
      ...(last ? { hairpinStop, slurStop } : {}),
    }),
  };
}

// ─────────────────────────────────────────────── pasting

/**
 * Copied bars (one row per staff, with the key of each bar) as they go in from bar `index`
 * on: as they are when they fit there, otherwise divided into the bars that are there.
 */
export function fitBars(sheet: Sheet, index: number, rows: Measure[][], keys: number[] | undefined, capacityAt: (bar: number) => number): { rows: Measure[][]; keys: number[] | undefined } | null {
  const fits = rows.every(row => row.every((bar, at) => ([1, 2] as Voice[]).every(voice => voiceBeats(bar, voice) <= capacityAt(index + at) + BEAT_EPS)));
  if (fits) return { rows, keys };
  // One key for all of it, so that notes can move from bar to bar.
  const key = keys?.[0] ?? keyAt(sheet, index);
  const alike = rows.map(row => row.map((bar, at) => ({ ...bar, notes: bar.notes.map(note => noteInKey(note, keys?.[at] ?? key, key)) })));
  const divided = divideBars(alike, bar => capacityAt(index + bar), key);
  if (!divided) return null;
  return {
    rows: divided.map(bars => bars.map(notes => ({ ...createEmptyMeasure(), notes }))),
    keys: divided[0].map(() => key),
  };
}
