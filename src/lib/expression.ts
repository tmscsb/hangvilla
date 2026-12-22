/**
 * Expression: marks, dynamics, slurs, hairpins and words written at the notes. How they are
 * put on a selection, which start belongs to which stop, and how they change the sound.
 *
 * Everything sits on chord roots (see Expression in music.ts). A selection comes as parts:
 * for each staff voice its chord groups in order.
 */
import { chordGroups, patchNotes, voiceTimeline } from './editor';
import { MARKS, type Dynamic, type Expression, type Hairpin, type Mark, type Note, type Sheet, type Staff } from './music';
import type { Voice } from './parts';
import { cleanText } from './score';

export interface SelectedPart {
  staffId: string;
  voice: Voice;
  groups: Note[][];
}

export interface Span {
  start: Note;
  stop: Note;
}

// ─────────────────────────────────────────────── starts and stops

type SpanKind = 'slur' | 'hairpin';
const STARTS = { slur: 'slurStart', hairpin: 'hairpinStart' } as const;
const STOPS = { slur: 'slurStop', hairpin: 'hairpinStop' } as const;

/** The slurs or hairpins of one part, given its chord roots in order: each start with the next stop. */
export function spansOf(roots: Note[], kind: SpanKind): Span[] {
  const spans: Span[] = [];
  let open: Note | null = null;
  for (const root of roots) {
    if (root[STOPS[kind]] && open) {
      spans.push({ start: open, stop: root });
      open = null;
    }
    if (root[STARTS[kind]]) open = root;
  }
  return spans;
}

function rootsOf(staff: Staff, voice: Voice): Note[] {
  return voiceTimeline(staff, voice).map(entry => entry.group[0]);
}

function without(note: Note, ...keys: Array<keyof Expression>): Note {
  const next = { ...note };
  for (const key of keys) delete next[key];
  return next;
}

/** Take away starts without a stop and stops without a start (left when a note went), so they never pair up with something else. */
export function tidySpans(sheet: Sheet): Sheet {
  const loose = new Map<string, Array<keyof Expression>>();
  for (const staff of sheet.staves) for (const voice of [1, 2] as const) {
    const roots = rootsOf(staff, voice);
    for (const kind of ['slur', 'hairpin'] as const) {
      if (!roots.some(root => root[STARTS[kind]] || root[STOPS[kind]])) continue;
      const spans = spansOf(roots, kind);
      const starts = new Set(spans.map(span => span.start.id));
      const stops = new Set(spans.map(span => span.stop.id));
      for (const root of roots) {
        const keys = loose.get(root.id) ?? [];
        if (root[STARTS[kind]] && !starts.has(root.id)) keys.push(STARTS[kind]);
        if (root[STOPS[kind]] && !stops.has(root.id)) keys.push(STOPS[kind]);
        if (keys.length) loose.set(root.id, keys);
      }
    }
  }
  return loose.size ? patchNotes(sheet, loose.keys(), note => without(note, ...loose.get(note.id)!)) : sheet;
}

/** The same for notes on their own (one bar or a run copied out of a score), voice by voice. */
export function tidyNotes(notes: Note[]): Note[] {
  const kept = new Set<string>();
  for (const voice of [1, 2]) {
    const roots = chordGroups(notes.filter(note => (note.voice ?? 1) === voice)).map(group => group[0]);
    for (const kind of ['slur', 'hairpin'] as const) for (const span of spansOf(roots, kind)) {
      kept.add(`${span.start.id}:${STARTS[kind]}`);
      kept.add(`${span.stop.id}:${STOPS[kind]}`);
    }
  }
  return notes.map(note => without(note, ...(['slurStart', 'slurStop', 'hairpinStart', 'hairpinStop'] as const).filter(key => !kept.has(`${note.id}:${key}`))));
}

// ─────────────────────────────────────────────── on a selection

/** Signs that belong to the end of what is selected (a chord of the whole choir is held, a phrase ends with a breath). */
const AT_THE_END = new Set<Mark>(['fermata', 'breath']);

/** The chord roots a mark goes on: every sung note, or the last of each part for a fermata or a breath. */
export function markTargets(parts: SelectedPart[], mark: Mark): Note[] {
  return parts.flatMap(part => {
    const roots = part.groups.map(group => group[0]).filter(root => mark === 'fermata' || !root.isRest);
    return AT_THE_END.has(mark) ? roots.slice(-1) : roots;
  });
}

export function hasMark(parts: SelectedPart[], mark: Mark): boolean {
  const targets = markTargets(parts, mark);
  return targets.length > 0 && targets.every(note => note.marks?.includes(mark));
}

/** Put a mark on the selection, or take it off when it is there already. */
export function toggleMark(sheet: Sheet, parts: SelectedPart[], mark: Mark): Sheet {
  const on = !hasMark(parts, mark);
  return patchNotes(sheet, markTargets(parts, mark).map(note => note.id), note => {
    const marks = MARKS.filter(other => other === mark ? on : note.marks?.includes(other));
    return marks.length ? { ...note, marks } : without(note, 'marks');
  });
}

/** Where a dynamic goes: the first note of each part. */
function firstOf(parts: SelectedPart[]): Note[] {
  return parts.flatMap(part => part.groups.slice(0, 1).map(group => group[0]));
}

/** The dynamic at the start of the selection, when every part has the same. */
export function selectedDynamic(parts: SelectedPart[]): Dynamic | null {
  const [first, ...rest] = firstOf(parts).map(note => note.dynamic);
  return first && rest.every(other => other === first) ? first : null;
}

export function toggleDynamic(sheet: Sheet, parts: SelectedPart[], dynamic: Dynamic): Sheet {
  const off = selectedDynamic(parts) === dynamic;
  return patchNotes(sheet, firstOf(parts).map(note => note.id), note => off ? without(note, 'dynamic') : { ...note, dynamic });
}

/** The words above the first selected note of the top part. */
export function selectedText(parts: SelectedPart[]): string {
  return parts[0]?.groups[0]?.[0].text ?? '';
}

export function setText(sheet: Sheet, parts: SelectedPart[], text: string): Sheet {
  const target = parts[0]?.groups[0]?.[0];
  if (!target) return sheet;
  const value = cleanText(text);
  return patchNotes(sheet, [target.id], note => value ? { ...note, text: value } : without(note, 'text'));
}

/** From where to where a slur or hairpin over a part's selection goes; one note alone: to the next one. */
function endsOf(sheet: Sheet, part: SelectedPart, kind: SpanKind): { roots: Note[]; from: number; to: number } | null {
  const staff = sheet.staves.find(candidate => candidate.id === part.staffId);
  if (!staff) return null;
  const roots = rootsOf(staff, part.voice).filter(root => kind === 'hairpin' || !root.isRest);
  const ids = new Set(part.groups.map(group => group[0].id));
  const from = roots.findIndex(root => ids.has(root.id));
  if (from < 0) return null;
  let to = from;
  roots.forEach((root, index) => { if (ids.has(root.id)) to = index; });
  if (to === from) to += 1;
  return to < roots.length ? { roots, from, to } : null;
}

/** Whether every selected part has exactly this slur, or this hairpin. */
export function hasSpan(sheet: Sheet, parts: SelectedPart[], kind: SpanKind, hairpin?: Hairpin): boolean {
  const ends = parts.map(part => endsOf(sheet, part, kind)).filter(found => !!found);
  return ends.length > 0 && ends.every(({ roots, from, to }) => spansOf(roots, kind).some(span =>
    span.start.id === roots[from].id && span.stop.id === roots[to].id && (!hairpin || span.start.hairpinStart === hairpin)));
}

/** Draw a slur or hairpin over each selected part, or take it away when it is there. Others it would cross go. */
export function toggleSpan(sheet: Sheet, parts: SelectedPart[], kind: SpanKind, hairpin: Hairpin = 'cresc'): Sheet {
  const off = hasSpan(sheet, parts, kind, kind === 'hairpin' ? hairpin : undefined);
  let next = sheet;
  for (const part of parts) {
    const ends = endsOf(next, part, kind);
    if (!ends) continue;
    const { roots, from, to } = ends;
    const place = new Map(roots.map((root, index) => [root.id, index]));
    for (const span of spansOf(roots, kind)) {
      const [start, stop] = [place.get(span.start.id)!, place.get(span.stop.id)!];
      if (stop <= from || start >= to) continue;
      next = patchNotes(next, [span.start.id], note => without(note, STARTS[kind]));
      next = patchNotes(next, [span.stop.id], note => without(note, STOPS[kind]));
    }
    if (off) continue;
    next = patchNotes(next, [roots[from].id], note => kind === 'slur' ? { ...note, slurStart: true } : { ...note, hairpinStart: hairpin });
    next = patchNotes(next, [roots[to].id], note => ({ ...note, [STOPS[kind]]: true }));
  }
  return next;
}

// ─────────────────────────────────────────────── how it sounds

/** Loudness next to a note without any dynamic, which sounds as mf. */
const LOUDNESS: Record<Dynamic, number> = { ppp: 0.3, pp: 0.4, p: 0.55, mp: 0.8, mf: 1, f: 1.1, ff: 1.18, fff: 1.25 };
/** Where a hairpin leads when no dynamic is written at its end. */
const HAIRPIN_LEADS_TO: Record<Hairpin, number> = { cresc: 1.3, dim: 0.65 };

/** How a part's chords sound, by root id: loudness (1 = as without marks) and the share of the length that is held. */
export function soundOf(staff: Staff, voice: Voice): Map<string, { loudness: number; held: number }> {
  const roots = rootsOf(staff, voice);
  const out = new Map<string, { loudness: number; held: number }>();
  if (!roots.some(root => root.dynamic || root.marks || root.hairpinStart)) return out;
  const level: number[] = [];
  let current = 1;
  const place = new Map(roots.map((root, index) => [root.id, index]));
  const hairpins = new Map(spansOf(roots, 'hairpin').map(span => [span.start.id, span]));
  for (let index = 0; index < roots.length; index++) {
    const root = roots[index];
    if (root.dynamic) current = LOUDNESS[root.dynamic];
    level[index] ??= current;
    const hairpin = hairpins.get(root.id);
    if (!hairpin) {
      current = level[index];
      continue;
    }
    const last = place.get(hairpin.stop.id)!;
    const written = hairpin.stop.dynamic ?? roots[last + 1]?.dynamic;
    const goal = written ? LOUDNESS[written] : Math.max(0.3, Math.min(1.25, current * HAIRPIN_LEADS_TO[root.hairpinStart!]));
    for (let at = index; at <= last; at++) level[at] = current + (goal - current) * (at - index) / (last - index);
    // A dynamic written inside the hairpin wins from there on: it is met again in this loop.
    for (let at = index + 1; at < last; at++) if (roots[at].dynamic) level.length = Math.min(level.length, at);
  }
  roots.forEach((root, index) => out.set(root.id, {
    loudness: level[index] * (root.marks?.includes('accent') ? 1.2 : 1),
    held: root.marks?.includes('staccato') ? 0.5 : 1,
  }));
  return out;
}
