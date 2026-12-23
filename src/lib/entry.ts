/**
 * Note entry: the MuseScore-style editing session.
 *
 * Owns the input cursor, the selection, the input palette and every entry
 * command (typing letters, the piano, tap-to-place, rests, ties, re-pitching,
 * deleting, navigating). `applyEntry(state, command)` is pure: it returns the
 * next state plus the side effects the caller should perform (audition a
 * pitch, show a notice). The insertion rule lives in `insertionPoint`, which
 * both the commands and the drawn caret use.
 *
 * Score edits themselves come from `editor.ts`; this module decides which edit
 * to make and where the cursor goes next.
 */
import {
  accidentalInKey,
  expressionOf,
  keyAt,
  midiToNoteInKey,
  getMeasureCapacity,
  nearestPitchForLetter,
  clefDefaultMidi,
  noteDurationBeats,
  noteInKey,
  timeAt,
  type Accidental,
  type ChoirVoice,
  type Duration,
  type Dynamic,
  type Hairpin,
  type Mark,
  type Note,
  type NoteName,
  type Sheet,
} from './music';
import {
  addChordTone,
  chordGroups,
  clearMeasure,
  equalizeMeasureCounts,
  groupBeats,
  groupOf,
  insertGroup,
  landingMeasure,
  lastGroupBefore,
  locateNote,
  measureCount,
  midiOf,
  neighborGroup,
  patchNotes,
  removeGroup,
  removeNote,
  respellPitch,
  setGroupRest,
  setGroupRhythm,
  setPitch,
  setTie,
  splitMeasure,
  transposePitch,
  voiceNotes,
  type GroupTemplate,
  type Pitch,
  type Voice,
} from './editor';
import { setText, tidySpans, toggleDynamic, toggleMark, toggleSpan } from './expression';
import { selectedBars, selectedParts, selectedRun } from './selection';
import { homeClef, noteVoice, partRole } from './parts';

export interface Palette {
  duration: Duration;
  dotted: boolean;
  triplet: boolean;
  /** New pitches stack on the focus note instead of starting a new chord. */
  chordMode: boolean;
}

export interface Cursor {
  /** Staff the cursor is on (always one of the sheet's staves after `normalizeCursor`). */
  staffId: string | null;
  measureIndex: number;
  voice: Voice;
  /** The selected note, if any (commands then act on it). */
  selectedNoteId: string | null;
  /** The note just entered; the next note goes right after it. */
  lastInputNoteId: string | null;
  /** The whole measure under the cursor is selected (Delete clears it). */
  measureSelected: boolean;
  /** The other end of a run of notes that starts at `selectedNoteId` (same part). */
  rangeEndNoteId: string | null;
  /** The opposite corner of a block of bars that starts at the selected measure. */
  barRangeEnd: { staffId: string; measureIndex: number } | null;
}

/** What `selection.ts` reads as "nothing beyond the one note or bar". */
const NO_RANGE = { rangeEndNoteId: null, barRangeEnd: null };

export interface EntryState {
  sheet: Sheet;
  cursor: Cursor;
  palette: Palette;
}

export interface Notice {
  text: string;
  tone: 'info' | 'warn';
}

export interface EntryResult {
  state: EntryState;
  /** Pitches to sound so the user hears what they entered or selected. */
  audition: number[];
  notice: Notice | null;
}

export type EntryCommand =
  | { kind: 'letter'; name: NoteName; chord?: boolean }
  | { kind: 'midi'; midi: number; chord?: boolean }
  | { kind: 'pitch'; pitch: Pitch; chord?: boolean }
  | { kind: 'rest' }
  /** Tap-to-place: a note (or rest when midi is null) in a given measure. */
  | { kind: 'place'; staffId: string; measureIndex: number; midi: number | null; voice: Voice }
  /** Insert in front of the selection (Ctrl+Shift+letter / Insert). */
  | { kind: 'insertBefore'; pitch: Pitch | null }
  | { kind: 'duration'; duration: Duration }
  | { kind: 'dot' }
  | { kind: 'triplet' }
  | { kind: 'chordMode'; on?: boolean }
  | { kind: 'accidental'; accidental: Accidental }
  | { kind: 'transpose'; semitones: number }
  /** Drag a note head to a staff position. */
  | { kind: 'repitch'; noteId: string; pitch: Pitch }
  | { kind: 'tie' }
  /** End the bar here, in music without a time signature (elsewhere bars end by counting). */
  | { kind: 'barline' }
  /** `whole`: all of a chord, not just the selected note of it. */
  | { kind: 'delete'; whole?: boolean }
  | { kind: 'backspace' }
  | { kind: 'select'; noteId: string | null; toggle?: boolean }
  | { kind: 'clearSelection' }
  | { kind: 'placeCursor'; staffId: string; measureIndex: number; selectMeasure?: boolean; voice?: Voice }
  | { kind: 'voice'; voice: Voice }
  | { kind: 'move'; direction: 1 | -1 }
  | { kind: 'staffFocus'; direction: 1 | -1 }
  /** Stretch the selection to a note or a bar (Shift+click, "Select more"). */
  | { kind: 'extendTo'; noteId: string }
  | { kind: 'extendTo'; staffId: string; measureIndex: number }
  | { kind: 'extend'; direction: 1 | -1 }
  /** Bars: one staff more, or one less, below. */
  | { kind: 'extendStaff'; direction: 1 | -1 }
  | { kind: 'selectAll' }
  /** Signs on the selection; each takes itself off again. */
  | { kind: 'mark'; mark: Mark }
  | { kind: 'dynamic'; dynamic: Dynamic }
  | { kind: 'hairpin'; hairpin: Hairpin }
  | { kind: 'slur' }
  | { kind: 'text'; text: string }
  /** The same sound with another letter (F♯ ↔ G♭). */
  | { kind: 'respell' }
  /** Insert copied notes (chord groups in order) at the insertion point. `key`: the one they are written in (absent: as it is there). */
  | { kind: 'pasteNotes'; notes: Note[]; key?: number };

/** Middle of each choir range: where letter entry starts in an empty part. */
const ROLE_CENTER_MIDI: Record<ChoirVoice, number> = {
  soprano: 71, // B4
  alto: 64, // E4
  tenor: 57, // A3
  bass: 50, // D3
};

export const DEFAULT_PALETTE: Palette = { duration: '4', dotted: false, triplet: false, chordMode: false };

export function initialCursor(sheet: Sheet): Cursor {
  return {
    staffId: sheet.staves[0]?.id ?? null,
    measureIndex: 0,
    voice: 1,
    selectedNoteId: null,
    lastInputNoteId: null,
    measureSelected: false,
    ...NO_RANGE,
  };
}

/** Repair a cursor after the score changed underneath it (staff removed, notes deleted, …). */
export function normalizeCursor(sheet: Sheet, cursor: Cursor): Cursor {
  const next = { ...cursor };
  if (!sheet.staves.some(staff => staff.id === next.staffId)) {
    next.staffId = sheet.staves[0]?.id ?? null;
    next.selectedNoteId = null;
    next.lastInputNoteId = null;
    next.measureSelected = false;
  }
  if (next.selectedNoteId && !locateNote(sheet, next.selectedNoteId)) next.selectedNoteId = null;
  if (next.lastInputNoteId && !locateNote(sheet, next.lastInputNoteId)) next.lastInputNoteId = null;
  next.measureIndex = Math.max(0, Math.min(next.measureIndex, measureCount(sheet) - 1));
  // A range needs both its ends: a run its notes, a block its bars.
  if (next.rangeEndNoteId && (!next.selectedNoteId || !locateNote(sheet, next.rangeEndNoteId))) next.rangeEndNoteId = null;
  if (next.barRangeEnd) {
    const { staffId, measureIndex } = next.barRangeEnd;
    if (!next.measureSelected || !sheet.staves.some(staff => staff.id === staffId)) next.barRangeEnd = null;
    else if (measureIndex >= measureCount(sheet)) next.barRangeEnd = { staffId, measureIndex: measureCount(sheet) - 1 };
  }
  return next;
}

/** The note palette changes apply to: the selection, or the note just entered. */
export function focusNoteId(state: Pick<EntryState, 'sheet' | 'cursor'>): string | null {
  const { sheet, cursor } = state;
  if (cursor.selectedNoteId && locateNote(sheet, cursor.selectedNoteId)) return cursor.selectedNoteId;
  if (cursor.lastInputNoteId && locateNote(sheet, cursor.lastInputNoteId)) return cursor.lastInputNoteId;
  return null;
}

export interface InsertionPoint {
  staffId: string;
  staffIndex: number;
  voice: Voice;
  measureIndex: number;
  /** Insert in front of this note (same measure); null appends to the measure's voice. */
  beforeNoteId: string | null;
  /** The chord group the new note follows (for drawing the caret). */
  afterNoteIds: string[];
}

/**
 * Where the next note goes. Sequential entry: right after the last entered
 * note, in front of anything that already follows it in that measure;
 * otherwise at the end of the cursor's measure.
 */
export function insertionPoint(state: Pick<EntryState, 'sheet' | 'cursor'>): InsertionPoint | null {
  const { sheet, cursor } = state;
  const staffIndex = sheet.staves.findIndex(staff => staff.id === cursor.staffId);
  const staff = sheet.staves[staffIndex];
  if (!staff) return null;
  const last = cursor.lastInputNoteId ? locateNote(sheet, cursor.lastInputNoteId) : null;
  if (last && last.staff.id === staff.id && last.voice === cursor.voice) {
    const next = neighborGroup(sheet, last.note.id, 1);
    return {
      staffId: staff.id,
      staffIndex,
      voice: cursor.voice,
      measureIndex: last.measureIndex,
      beforeNoteId: next && next.measureIndex === last.measureIndex ? next.noteId : null,
      afterNoteIds: groupOf(last.measure, last.note.id).map(note => note.id),
    };
  }
  const groups = chordGroups(voiceNotes(staff.measures[cursor.measureIndex], cursor.voice));
  return {
    staffId: staff.id,
    staffIndex,
    voice: cursor.voice,
    measureIndex: cursor.measureIndex,
    beforeNoteId: null,
    afterNoteIds: (groups[groups.length - 1] ?? []).map(note => note.id),
  };
}

/** The pitch a letter name means here: the octave nearest the previous note or the part's range. */
export function referenceMidi(state: Pick<EntryState, 'sheet' | 'cursor'>): number {
  const { sheet, cursor } = state;
  const focus = locateNote(sheet, focusNoteId(state));
  if (focus && !focus.note.isRest) return midiOf(focus.note, keyAt(sheet, focus.measureIndex));
  const staff = sheet.staves.find(candidate => candidate.id === cursor.staffId);
  if (!staff) return 60;
  const previous = lastGroupBefore(staff, cursor.voice, cursor.measureIndex)?.find(note => !note.isRest);
  if (previous) return midiOf(previous, keyOfNote(sheet, previous.id));
  const role = partRole(staff, cursor.voice);
  return role ? ROLE_CENTER_MIDI[role] : clefDefaultMidi(homeClef(staff, cursor.voice));
}

/** The key that holds where a note is. */
export function keyOfNote(sheet: Sheet, noteId: string | null | undefined): number {
  return keyAt(sheet, locateNote(sheet, noteId)?.measureIndex ?? 0);
}

/**
 * The key the next pitch is written in: that of the note it changes or stacks on, otherwise
 * that of the bar a note of `beats` (the palette's length) will go into.
 */
export function entryKey(state: EntryState, options: { chord?: boolean; beats?: number } = {}): number {
  const { sheet, cursor, palette } = state;
  const onto = options.chord || palette.chordMode ? focusNoteId(state) : cursor.selectedNoteId;
  if (onto && locateNote(sheet, onto)) return keyOfNote(sheet, onto);
  const point = insertionPoint(state);
  if (!point) return keyAt(sheet, cursor.measureIndex);
  if (point.beforeNoteId) return keyAt(sheet, point.measureIndex);
  return keyAt(sheet, landingMeasure(sheet, sheet.staves[point.staffIndex], point.voice, point.measureIndex, options.beats ?? noteDurationBeats(palette)));
}

export function pitchForMidi(midi: number, keySignature: number): Pitch {
  const note = midiToNoteInKey(midi, keySignature);
  return { name: note.name, accidental: note.accidental, octave: note.octave };
}

// ─────────────────────────────────────────────── commands

/** Commands after which the focus note is sounded. */
const AUDITIONED = new Set<EntryCommand['kind']>(['letter', 'midi', 'pitch', 'place', 'accidental', 'transpose', 'repitch', 'move', 'select']);

export function applyEntry(state: EntryState, command: EntryCommand): EntryResult {
  const draft = new Draft(state);
  run(draft, command);
  if (draft.sheet !== state.sheet) draft.sheet = tidySpans(draft.sheet);
  const next = draft.result();
  let audition: number[] = [];
  if (AUDITIONED.has(command.kind)) {
    if (command.kind === 'place' && command.midi !== null) audition = [command.midi];
    else if (command.kind === 'midi') audition = [command.midi];
    else if (command.kind === 'select' && !next.cursor.selectedNoteId) audition = [];
    else {
      const focus = locateNote(next.sheet, focusNoteId(next));
      if (focus && !focus.note.isRest) audition = [midiOf(focus.note, keyAt(next.sheet, focus.measureIndex))];
    }
  }
  return { state: next, audition, notice: draft.notice };
}

/** Mutable working copy used while one command runs; the sheet itself is only replaced, never mutated. */
class Draft {
  sheet: Sheet;
  cursor: Cursor;
  palette: Palette;
  notice: Notice | null = null;

  constructor(state: EntryState) {
    this.sheet = state.sheet;
    this.cursor = { ...state.cursor };
    this.palette = { ...state.palette };
  }

  result(): EntryState {
    return { sheet: this.sheet, cursor: normalizeCursor(this.sheet, this.cursor), palette: this.palette };
  }

  /** Apply a score edit; `null` from the edit means it was rejected. */
  edit(fn: (sheet: Sheet) => Sheet | null): boolean {
    const next = fn(this.sheet);
    if (!next) return false;
    this.sheet = next === this.sheet ? next : equalizeMeasureCounts(next);
    return true;
  }

  warn(text: string): void {
    this.notice = { text, tone: 'warn' };
  }

  get staff() {
    return this.sheet.staves.find(staff => staff.id === this.cursor.staffId) ?? this.sheet.staves[0] ?? null;
  }

  focusNoteId(): string | null {
    return focusNoteId(this);
  }

  /** Copy palette settings from the selected note (so the next entry matches it). */
  syncPaletteFromSelection(): void {
    const note = locateNote(this.sheet, this.cursor.selectedNoteId)?.note;
    if (!note) return;
    this.palette.duration = note.duration;
    this.palette.dotted = note.dotted;
    this.palette.triplet = !!note.triplet;
    this.cursor.voice = noteVoice(note);
  }

  select(noteId: string | null, toggle = false): void {
    if (!noteId || (toggle && this.cursor.selectedNoteId === noteId)) {
      this.clearSelection();
      return;
    }
    const location = locateNote(this.sheet, noteId);
    if (!location) return;
    Object.assign(this.cursor, {
      staffId: location.staff.id,
      selectedNoteId: noteId,
      measureIndex: location.measureIndex,
      measureSelected: false,
      lastInputNoteId: null,
      ...NO_RANGE,
    });
    this.syncPaletteFromSelection();
  }

  clearSelection(): void {
    const location = locateNote(this.sheet, this.cursor.selectedNoteId);
    if (location) {
      this.cursor.measureIndex = location.measureIndex;
      this.cursor.lastInputNoteId = location.note.id;
    }
    Object.assign(this.cursor, { selectedNoteId: null, measureSelected: false, ...NO_RANGE });
  }

  /** Stretch the selection: along a part to a note, or over bars and staves to a bar. */
  extendTo(target: { noteId: string } | { staffId: string; measureIndex: number }): void {
    const note = 'noteId' in target ? locateNote(this.sheet, target.noteId) : null;
    if ('noteId' in target && !note) return;
    const anchor = locateNote(this.sheet, this.cursor.selectedNoteId);
    if (note && !anchor && !this.cursor.measureSelected) {
      this.select(note.note.id);
      return;
    }
    if (note && anchor && note.staff.id === anchor.staff.id && note.voice === anchor.voice) {
      this.cursor.rangeEndNoteId = note.note.id === anchor.note.id ? null : note.note.id;
      return;
    }
    // Another part, or a bar: whole bars, from the bar where the selection began.
    const corner = note ? { staffId: note.staff.id, measureIndex: note.measureIndex } : target as { staffId: string; measureIndex: number };
    if (anchor || this.cursor.measureSelected) {
      this.placeCursor(anchor?.staff.id ?? this.cursor.staffId!, anchor?.measureIndex ?? this.cursor.measureIndex, { selectMeasure: true });
      const same = corner.staffId === this.cursor.staffId && corner.measureIndex === this.cursor.measureIndex;
      this.cursor.barRangeEnd = same ? null : corner;
    } else {
      this.placeCursor(corner.staffId, corner.measureIndex, { selectMeasure: true });
    }
  }

  /** One note, or one bar, more or less at the far end of the selection. */
  extend(direction: 1 | -1): void {
    if (this.cursor.measureSelected) {
      const end = this.cursor.barRangeEnd ?? { staffId: this.cursor.staffId!, measureIndex: this.cursor.measureIndex };
      this.extendTo({ ...end, measureIndex: Math.max(0, Math.min(measureCount(this.sheet) - 1, end.measureIndex + direction)) });
      return;
    }
    if (!this.cursor.selectedNoteId) {
      const start = this.cursor.lastInputNoteId;
      if (start) this.select(groupRootId(this.sheet, start));
      return;
    }
    const neighbor = neighborGroup(this.sheet, this.cursor.rangeEndNoteId ?? this.cursor.selectedNoteId, direction);
    if (neighbor) this.extendTo({ noteId: neighbor.noteId });
  }

  extendStaff(direction: 1 | -1): void {
    const anchor = locateNote(this.sheet, this.cursor.selectedNoteId);
    const end = this.cursor.barRangeEnd ?? { staffId: this.cursor.staffId!, measureIndex: locateNote(this.sheet, this.cursor.rangeEndNoteId)?.measureIndex ?? anchor?.measureIndex ?? this.cursor.measureIndex };
    const staves = this.sheet.staves;
    const target = staves[staves.findIndex(staff => staff.id === end.staffId) + direction];
    if (target) this.extendTo({ staffId: target.id, measureIndex: end.measureIndex });
  }

  /** Change every sung note of a selection of several; false when there is just one note, or none. */
  patchRange(patch: (pitch: Pitch, key: number) => Pitch): boolean {
    if (!selectedRun(this) && !selectedBars(this)) return false;
    const ids = selectedParts(this).flatMap(part => part.groups.flat()).filter(note => !note.isRest).map(note => note.id);
    const keys = new Map(this.sheet.staves.flatMap(staff => staff.measures.flatMap((measure, index) => {
      const key = keyAt(this.sheet, index);
      return measure.notes.map(note => [note.id, key] as const);
    })));
    this.edit(sheet => patchNotes(sheet, ids, note => {
      const next = patch({ name: note.noteName, accidental: note.accidental, octave: note.octave }, keys.get(note.id) ?? 0);
      return { ...note, noteName: next.name, accidental: next.accidental, octave: next.octave };
    }));
    return true;
  }

  /** Copied notes, after the selection or at the caret; what follows moves on. */
  pasteNotes(notes: Note[], key?: number): void {
    const run = selectedRun(this)?.groups;
    const after = run ? run[run.length - 1][0].id : this.cursor.selectedNoteId;
    if (after) {
      const location = locateNote(this.sheet, after)!;
      Object.assign(this.cursor, { selectedNoteId: null, lastInputNoteId: groupRootId(this.sheet, after), measureIndex: location.measureIndex, voice: location.voice, staffId: location.staff.id, ...NO_RANGE });
    }
    const before = { sheet: this.sheet, cursor: { ...this.cursor } };
    for (const copied of chordGroups(notes)) {
      const beats = groupBeats(copied);
      const group = key === undefined ? copied : copied.map(note => noteInKey(note, key, entryKey({ ...this.result(), palette: { ...this.palette, chordMode: false } }, { beats })));
      const root = group[0];
      const id = this.insertTemplate({
        duration: root.duration,
        dotted: root.dotted,
        triplet: root.triplet,
        isRest: root.isRest,
        pitches: group.map(note => ({ name: note.noteName, accidental: note.accidental, octave: note.octave })),
      });
      if (!id) { // one that is too long for these bars: paste nothing rather than a part
        Object.assign(this, before);
        return;
      }
      const inserted = groupOf(locateNote(this.sheet, id)!.measure, id).map(note => note.id);
      this.edit(sheet => patchNotes(sheet, inserted, note => {
        const source = group[inserted.indexOf(note.id)] ?? root;
        return {
          ...note,
          ...(source.tie ? { tie: true } : {}),
          ...(note.id === id ? { ...expressionOf(root), ...(root.lyric ? { lyric: root.lyric } : {}), ...(root.verses ? { verses: root.verses } : {}) } : {}),
        };
      }));
    }
  }

  placeCursor(staffId: string, measureIndex: number, options: { selectMeasure?: boolean; voice?: Voice } = {}): void {
    Object.assign(this.cursor, {
      staffId,
      measureIndex: Math.max(0, Math.min(measureIndex, measureCount(this.sheet))),
      selectedNoteId: null,
      lastInputNoteId: null,
      measureSelected: !!options.selectMeasure,
      ...NO_RANGE,
    });
    if (options.voice) this.cursor.voice = options.voice;
  }

  /** After overwriting a group: select the next one, or park the cursor after it. */
  advanceFrom(rootId: string, measureIndex: number): void {
    const next = neighborGroup(this.sheet, rootId, 1);
    if (next) {
      this.select(next.noteId);
    } else {
      this.cursor.selectedNoteId = null;
      this.cursor.lastInputNoteId = rootId;
      this.cursor.measureIndex = measureIndex;
    }
  }

  /** Insert a new chord group in the palette's rhythm. */
  insert(content: { isRest: boolean; pitches: Pitch[] }, beforeNoteId?: string): string | null {
    const { duration, dotted, triplet } = this.palette;
    return this.insertTemplate({ duration, dotted, triplet, ...content }, beforeNoteId);
  }

  /** Insert a new chord group at the insertion point (or in front of `beforeNoteId`). */
  insertTemplate(template: GroupTemplate, beforeNoteId?: string): string | null {
    const sequential = !beforeNoteId;
    const point = insertionPoint(this);
    if (!point) return null;
    let result: { measureIndex: number; noteIds: string[] } | null = null;
    const ok = this.edit(sheet => {
      const inserted = insertGroup(sheet, {
        staffId: point.staffId,
        voice: point.voice,
        measureIndex: sequential ? point.measureIndex : this.cursor.measureIndex,
        beforeNoteId: sequential ? point.beforeNoteId ?? undefined : beforeNoteId,
        template,
      });
      if (!inserted) return null;
      result = { measureIndex: inserted.measureIndex, noteIds: inserted.noteIds };
      return inserted.sheet;
    });
    if (!ok || !result) {
      const bar = getMeasureCapacity(timeAt(this.sheet, point.measureIndex));
      this.warn(groupBeats([template as unknown as Note]) > bar ? 'That note is longer than a measure' : 'No room: a note after it is longer than the measure it would move to');
      return null;
    }
    const { measureIndex, noteIds } = result as { measureIndex: number; noteIds: string[] };
    this.cursor.staffId = point.staffId;
    this.cursor.measureIndex = measureIndex;
    Object.assign(this.cursor, { measureSelected: false, ...NO_RANGE });
    if (sequential) {
      this.cursor.selectedNoteId = null;
      this.cursor.lastInputNoteId = noteIds[0] ?? null;
    }
    return noteIds[0] ?? null;
  }

  enterPitch(pitch: Pitch, chord: boolean): void {
    if (!this.staff) return;
    if (chord || this.palette.chordMode) {
      const target = this.focusNoteId();
      if (target) {
        let added: string | null = null;
        this.edit(sheet => {
          const result = addChordTone(sheet, target, pitch);
          if (!result) return null;
          added = result.noteId;
          return result.sheet;
        });
        if (added) {
          if (this.cursor.selectedNoteId) this.cursor.selectedNoteId = added;
          else this.cursor.lastInputNoteId = added;
        }
        return;
      }
    }
    const selected = locateNote(this.sheet, this.cursor.selectedNoteId);
    if (selected) {
      const rootId = groupRootId(this.sheet, selected.note.id);
      this.edit(sheet => setGroupRest(sheet, rootId, false, pitch));
      this.advanceFrom(rootId, selected.measureIndex);
      return;
    }
    this.insert({ isRest: false, pitches: [pitch] });
  }

  enterRest(): void {
    const run = selectedRun(this);
    if (run) {
      for (const group of run.groups) this.edit(sheet => setGroupRest(sheet, group[0].id, true));
      this.select(run.groups[0][0].id);
      return;
    }
    const selected = locateNote(this.sheet, this.cursor.selectedNoteId);
    if (this.cursor.selectedNoteId) {
      if (!selected) return;
      const rootId = groupRootId(this.sheet, selected.note.id);
      this.edit(sheet => setGroupRest(sheet, rootId, true));
      this.advanceFrom(rootId, selected.measureIndex);
      return;
    }
    this.insert({ isRest: true, pitches: [] });
  }

  applyRhythm(): void {
    const target = this.cursor.selectedNoteId;
    if (!target || !locateNote(this.sheet, target)) return;
    const patch = { duration: this.palette.duration, dotted: this.palette.dotted, triplet: this.palette.triplet };
    const roots = selectedRun(this)?.groups.map(group => group[0].id) ?? [target];
    // All of the notes or none of them.
    const ok = this.edit(sheet => roots.reduce<Sheet | null>((current, id) => current && setGroupRhythm(current, id, patch), sheet));
    const location = locateNote(this.sheet, target);
    const note = location?.note;
    if (!ok && note && (note.duration !== patch.duration || note.dotted !== patch.dotted || !!note.triplet !== patch.triplet)) {
      this.warn('That duration does not fit in a measure');
    }
    this.syncPaletteFromSelection();
    if (location) this.cursor.measureIndex = location.measureIndex;
  }

  toggleTie(): void {
    const target = this.focusNoteId();
    const location = locateNote(this.sheet, target);
    if (!target || !location || location.note.isRest) return;
    const group = groupOf(location.measure, target);
    const tied = group.some(note => note.tie);
    const next = neighborGroup(this.sheet, group[0].id, 1);
    if (tied || next) {
      this.edit(sheet => setTie(sheet, target, !tied));
      return;
    }
    // MuseScore behaviour: a tie from the last entered note adds a tied copy.
    this.edit(sheet => setTie(sheet, target, true));
    Object.assign(this.cursor, {
      staffId: location.staff.id,
      voice: location.voice,
      measureIndex: location.measureIndex,
      selectedNoteId: null,
      lastInputNoteId: location.note.id,
    });
    const key = keyAt(this.sheet, location.measureIndex);
    const landing = entryKey(this);
    this.insert({
      isRest: false,
      pitches: group.map(note => ({ name: note.noteName, accidental: accidentalInKey(note.noteName, note.accidental, key, landing), octave: note.octave })),
    });
  }

  /**
   * End the bar after the selected or last entered note. Notes of this part that follow in
   * the bar go into a new one, with those of the other parts; otherwise entry goes on in the
   * next bar, made when there is none.
   */
  endBar(): void {
    const { staff, sheet } = this;
    if (!staff) return;
    const focus = locateNote(sheet, this.focusNoteId());
    const voice = focus?.voice ?? this.cursor.voice;
    const measureIndex = focus?.measureIndex ?? this.cursor.measureIndex;
    if (timeAt(sheet, measureIndex)) return;
    if (focus) {
      const groups = chordGroups(voiceNotes(focus.measure, voice));
      const at = groups.findIndex(group => group.some(note => note.id === focus.note.id));
      if (at < groups.length - 1) {
        const beat = groups.slice(0, at + 1).reduce((sum, group) => sum + groupBeats(group), 0);
        if (!this.edit(current => splitMeasure(current, measureIndex, beat))) {
          this.warn('Another part holds a note over this point');
          return;
        }
      }
    }
    this.edit(current => equalizeMeasureCounts(current, measureIndex + 2));
    this.placeCursor(focus?.staff.id ?? staff.id, measureIndex + 1, { voice });
  }

  deleteSelection(whole = false): void {
    const run = selectedRun(this);
    if (run) {
      const first = run.groups[0][0].id;
      const measureIndex = locateNote(this.sheet, first)!.measureIndex;
      const previous = neighborGroup(this.sheet, first, -1);
      this.edit(sheet => run.groups.reduce((current, group) => removeGroup(current, group[0].id), sheet));
      this.placeCursor(run.staffId, measureIndex, { voice: run.voice });
      // Entry goes on where the notes were, not at the end of the bar.
      this.cursor.lastInputNoteId = previous?.noteId ?? null;
      return;
    }
    const bars = selectedBars(this);
    if (bars) {
      this.edit(sheet => {
        let next = sheet;
        for (const staff of sheet.staves.slice(bars.topStaff, bars.bottomStaff + 1)) {
          for (let index = bars.from; index <= bars.to; index++) next = clearMeasure(next, staff.id, index);
        }
        return next;
      });
      return;
    }
    const selected = locateNote(this.sheet, this.cursor.selectedNoteId);
    if (this.cursor.selectedNoteId) {
      if (!selected) return;
      const previous = neighborGroup(this.sheet, groupRootId(this.sheet, selected.note.id), -1);
      this.edit(sheet => (whole ? removeGroup : removeNote)(sheet, selected.note.id));
      this.cursor.selectedNoteId = null;
      this.cursor.lastInputNoteId = previous?.noteId ?? null;
      this.cursor.measureIndex = selected.measureIndex;
      return;
    }
    this.backspace();
  }

  /** Remove the chord group before the cursor (falls back to the previous measure). */
  backspace(): void {
    if (this.cursor.selectedNoteId) {
      this.deleteSelection();
      return;
    }
    const staff = this.staff;
    if (!staff) return;
    const point = insertionPoint(this);
    let measureIndex = point?.measureIndex ?? this.cursor.measureIndex;
    let target = point?.afterNoteIds[0];
    if (!target) {
      const groups = chordGroups(voiceNotes(staff.measures[measureIndex], this.cursor.voice));
      if (!groups.length && measureIndex > 0) {
        measureIndex -= 1;
        target = chordGroups(voiceNotes(staff.measures[measureIndex], this.cursor.voice)).at(-1)?.[0]?.id;
      }
    }
    if (!target) return;
    const previous = neighborGroup(this.sheet, target, -1);
    this.edit(sheet => removeGroup(sheet, target));
    this.cursor.measureIndex = measureIndex;
    this.cursor.lastInputNoteId = previous && locateNote(this.sheet, previous.noteId)?.staff.id === staff.id ? previous.noteId : null;
  }

  move(direction: 1 | -1): void {
    const run = selectedRun(this);
    if (run) { // step out of the run at the side one moves to
      this.select(run.groups[direction === 1 ? run.groups.length - 1 : 0][0].id);
      return;
    }
    if (this.cursor.selectedNoteId) {
      const neighbor = neighborGroup(this.sheet, this.cursor.selectedNoteId, direction);
      if (neighbor) this.select(neighbor.noteId);
      else if (direction === 1) {
        const location = locateNote(this.sheet, this.cursor.selectedNoteId);
        this.cursor.selectedNoteId = null;
        if (location) {
          this.cursor.measureIndex = location.measureIndex;
          this.cursor.lastInputNoteId = groupRootId(this.sheet, location.note.id);
        }
      }
      return;
    }
    const staff = this.staff;
    if (!staff) return;
    if (direction === -1) {
      const previous = locateNote(this.sheet, this.cursor.lastInputNoteId)?.note.id
        ?? lastGroupBefore(staff, this.cursor.voice, this.cursor.measureIndex)?.[0]?.id;
      if (previous) this.select(groupRootId(this.sheet, previous));
      return;
    }
    if (this.cursor.measureIndex < measureCount(this.sheet) - 1) this.placeCursor(staff.id, this.cursor.measureIndex + 1);
  }
}

function run(d: Draft, command: EntryCommand): void {
  switch (command.kind) {
    case 'letter': {
      const pitch = nearestPitchForLetter(command.name, referenceMidi(d), entryKey(d, { chord: command.chord }));
      d.enterPitch({ name: pitch.name, accidental: pitch.accidental, octave: pitch.octave }, !!command.chord);
      return;
    }
    case 'midi':
      d.enterPitch(pitchForMidi(command.midi, entryKey(d, { chord: command.chord })), !!command.chord);
      return;
    case 'pitch':
      d.enterPitch(command.pitch, !!command.chord);
      return;
    case 'rest':
      d.enterRest();
      return;
    case 'place':
      Object.assign(d.cursor, {
        staffId: command.staffId,
        measureIndex: command.measureIndex,
        voice: command.voice,
        selectedNoteId: null,
        measureSelected: false,
        ...NO_RANGE,
      });
      // Tapping another measure starts a new run there.
      if (locateNote(d.sheet, d.cursor.lastInputNoteId)?.measureIndex !== command.measureIndex) d.cursor.lastInputNoteId = null;
      d.insert(command.midi === null ? { isRest: true, pitches: [] } : { isRest: false, pitches: [pitchForMidi(command.midi, entryKey({ ...d.result(), palette: { ...d.palette, chordMode: false } }))] });
      return;
    case 'insertBefore': {
      const selected = d.cursor.selectedNoteId;
      const location = locateNote(d.sheet, selected);
      if (!selected || !location) {
        if (command.pitch) d.enterPitch(command.pitch, false);
        else d.enterRest();
        return;
      }
      Object.assign(d.cursor, { staffId: location.staff.id, voice: location.voice, measureIndex: location.measureIndex });
      d.insert(command.pitch ? { isRest: false, pitches: [command.pitch] } : { isRest: true, pitches: [] }, selected);
      const after = locateNote(d.sheet, selected);
      if (after) d.cursor.measureIndex = after.measureIndex;
      return;
    }
    case 'duration':
      d.palette.duration = command.duration;
      d.applyRhythm();
      return;
    case 'dot':
      d.palette.dotted = !d.palette.dotted;
      d.applyRhythm();
      return;
    case 'triplet':
      d.palette.triplet = !d.palette.triplet;
      d.applyRhythm();
      return;
    case 'chordMode':
      d.palette.chordMode = command.on ?? !d.palette.chordMode;
      return;
    case 'accidental': {
      const run = selectedRun(d);
      if (run) {
        const notes = run.groups.flat().filter(note => !note.isRest);
        const off = notes.every(note => note.accidental === command.accidental);
        d.patchRange(pitch => ({ ...pitch, accidental: off ? '' : command.accidental }));
        return;
      }
      const target = d.focusNoteId();
      const location = locateNote(d.sheet, target);
      if (!target || !location || location.note.isRest) return;
      const accidental = location.note.accidental === command.accidental ? '' : command.accidental;
      d.edit(sheet => setPitch(sheet, target, { name: location.note.noteName, accidental, octave: location.note.octave }));
      return;
    }
    case 'transpose': {
      if (d.patchRange((pitch, key) => transposePitch(pitch, command.semitones, key))) return;
      const target = d.focusNoteId();
      const location = locateNote(d.sheet, target);
      if (!target || !location || location.note.isRest) return;
      const pitch = transposePitch({ name: location.note.noteName, accidental: location.note.accidental, octave: location.note.octave }, command.semitones, keyAt(d.sheet, location.measureIndex));
      d.edit(sheet => setPitch(sheet, target, pitch));
      return;
    }
    case 'repitch':
      if (d.cursor.selectedNoteId !== command.noteId) d.select(command.noteId);
      d.edit(sheet => setPitch(sheet, command.noteId, command.pitch));
      return;
    case 'tie':
      d.toggleTie();
      return;
    case 'barline':
      d.endBar();
      return;
    case 'delete':
      d.deleteSelection(command.whole);
      return;
    case 'backspace':
      d.backspace();
      return;
    case 'select':
      d.select(command.noteId, command.toggle);
      return;
    case 'clearSelection':
      d.clearSelection();
      return;
    case 'placeCursor':
      d.placeCursor(command.staffId, command.measureIndex, { selectMeasure: command.selectMeasure, voice: command.voice });
      return;
    case 'voice':
      if (d.cursor.voice === command.voice) return;
      Object.assign(d.cursor, { voice: command.voice, selectedNoteId: null, lastInputNoteId: null, ...NO_RANGE });
      return;
    case 'move':
      d.move(command.direction);
      return;
    case 'extendTo':
      d.extendTo('noteId' in command ? { noteId: command.noteId } : { staffId: command.staffId, measureIndex: command.measureIndex });
      return;
    case 'extend':
      d.extend(command.direction);
      return;
    case 'extendStaff':
      d.extendStaff(command.direction);
      return;
    case 'selectAll': {
      const staves = d.sheet.staves;
      if (!staves.length) return;
      d.placeCursor(staves[0].id, 0, { selectMeasure: true });
      d.cursor.barRangeEnd = { staffId: staves[staves.length - 1].id, measureIndex: measureCount(d.sheet) - 1 };
      return;
    }
    case 'mark':
      d.edit(sheet => toggleMark(sheet, selectedParts(d), command.mark));
      return;
    case 'dynamic':
      d.edit(sheet => toggleDynamic(sheet, selectedParts(d), command.dynamic));
      return;
    case 'hairpin':
    case 'slur': {
      const before = d.sheet;
      d.edit(sheet => toggleSpan(sheet, selectedParts(d), command.kind, command.kind === 'hairpin' ? command.hairpin : undefined));
      if (d.sheet === before) d.warn('It needs a note to end on: enter the next note first');
      return;
    }
    case 'text':
      d.edit(sheet => setText(sheet, selectedParts(d), command.text));
      return;
    case 'respell': {
      if (d.patchRange((pitch, key) => respellPitch(pitch, key))) return;
      const location = locateNote(d.sheet, d.focusNoteId());
      if (!location || location.note.isRest) return;
      const { noteName: name, accidental, octave } = location.note;
      const pitch = respellPitch({ name, accidental, octave }, keyAt(d.sheet, location.measureIndex));
      if (pitch.name === name) d.warn('This note has no other spelling');
      d.edit(sheet => setPitch(sheet, location.note.id, pitch));
      return;
    }
    case 'pasteNotes':
      d.pasteNotes(command.notes, command.key);
      return;
    case 'staffFocus': {
      const staves = d.sheet.staves;
      const index = staves.findIndex(staff => staff.id === d.cursor.staffId);
      const target = staves[Math.max(0, Math.min(staves.length - 1, (index < 0 ? 0 : index) + command.direction))];
      if (!target) return;
      const measureIndex = locateNote(d.sheet, d.cursor.selectedNoteId)?.measureIndex ?? d.cursor.measureIndex;
      d.placeCursor(target.id, measureIndex);
      return;
    }
  }
}

function groupRootId(sheet: Sheet, noteId: string): string {
  const location = locateNote(sheet, noteId);
  if (!location) return noteId;
  return groupOf(location.measure, noteId)[0]?.id ?? noteId;
}
