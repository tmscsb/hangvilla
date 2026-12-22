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
  midiToNoteInKey,
  nearestPitchForLetter,
  clefDefaultMidi,
  type Accidental,
  type ChoirVoice,
  type Duration,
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
  lastGroupBefore,
  locateNote,
  measureCount,
  midiOf,
  neighborGroup,
  removeGroup,
  removeNote,
  setGroupRest,
  setGroupRhythm,
  setPitch,
  setTie,
  splitMeasure,
  transposePitch,
  voiceNotes,
  type Pitch,
  type Voice,
} from './editor';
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
}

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
  | { kind: 'delete' }
  | { kind: 'backspace' }
  | { kind: 'select'; noteId: string | null; toggle?: boolean }
  | { kind: 'clearSelection' }
  | { kind: 'placeCursor'; staffId: string; measureIndex: number; selectMeasure?: boolean; voice?: Voice }
  | { kind: 'voice'; voice: Voice }
  | { kind: 'move'; direction: 1 | -1 }
  | { kind: 'staffFocus'; direction: 1 | -1 };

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
  if (focus && !focus.note.isRest) return midiOf(focus.note, sheet.keySignature);
  const staff = sheet.staves.find(candidate => candidate.id === cursor.staffId);
  if (!staff) return 60;
  const previous = lastGroupBefore(staff, cursor.voice, cursor.measureIndex)?.find(note => !note.isRest);
  if (previous) return midiOf(previous, sheet.keySignature);
  const role = partRole(staff, cursor.voice);
  return role ? ROLE_CENTER_MIDI[role] : clefDefaultMidi(homeClef(staff, cursor.voice));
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
  const next = draft.result();
  let audition: number[] = [];
  if (AUDITIONED.has(command.kind)) {
    if (command.kind === 'place' && command.midi !== null) audition = [command.midi];
    else if (command.kind === 'midi') audition = [command.midi];
    else if (command.kind === 'select' && !next.cursor.selectedNoteId) audition = [];
    else {
      const focus = locateNote(next.sheet, focusNoteId(next));
      if (focus && !focus.note.isRest) audition = [midiOf(focus.note, next.sheet.keySignature)];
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
    });
    this.syncPaletteFromSelection();
  }

  clearSelection(): void {
    const location = locateNote(this.sheet, this.cursor.selectedNoteId);
    if (location) {
      this.cursor.measureIndex = location.measureIndex;
      this.cursor.lastInputNoteId = location.note.id;
    }
    this.cursor.selectedNoteId = null;
    this.cursor.measureSelected = false;
  }

  placeCursor(staffId: string, measureIndex: number, options: { selectMeasure?: boolean; voice?: Voice } = {}): void {
    Object.assign(this.cursor, {
      staffId,
      measureIndex: Math.max(0, Math.min(measureIndex, measureCount(this.sheet))),
      selectedNoteId: null,
      lastInputNoteId: null,
      measureSelected: !!options.selectMeasure,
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

  /** Insert a new chord group at the insertion point (or in front of `beforeNoteId`). */
  insert(content: { isRest: boolean; pitches: Pitch[] }, beforeNoteId?: string): string | null {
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
        template: {
          duration: this.palette.duration,
          dotted: this.palette.dotted,
          triplet: this.palette.triplet,
          isRest: content.isRest,
          pitches: content.pitches,
        },
      });
      if (!inserted) return null;
      result = { measureIndex: inserted.measureIndex, noteIds: inserted.noteIds };
      return inserted.sheet;
    });
    if (!ok || !result) {
      this.warn('That note is longer than a measure');
      return null;
    }
    const { measureIndex, noteIds } = result as { measureIndex: number; noteIds: string[] };
    this.cursor.staffId = point.staffId;
    this.cursor.measureIndex = measureIndex;
    this.cursor.measureSelected = false;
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
    const ok = this.edit(sheet => setGroupRhythm(sheet, target, patch));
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
    this.insert({
      isRest: false,
      pitches: group.map(note => ({ name: note.noteName, accidental: note.accidental, octave: note.octave })),
    });
  }

  /**
   * End the bar after the selected or last entered note. Notes of this part that follow in
   * the bar go into a new one, with those of the other parts; otherwise entry goes on in the
   * next bar, made when there is none.
   */
  endBar(): void {
    const { staff, sheet } = this;
    if (!staff || sheet.timeSignature) return;
    const focus = locateNote(sheet, this.focusNoteId());
    const voice = focus?.voice ?? this.cursor.voice;
    const measureIndex = focus?.measureIndex ?? this.cursor.measureIndex;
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

  deleteSelection(): void {
    const selected = locateNote(this.sheet, this.cursor.selectedNoteId);
    if (this.cursor.selectedNoteId) {
      if (!selected) return;
      const previous = neighborGroup(this.sheet, groupRootId(this.sheet, selected.note.id), -1);
      this.edit(sheet => removeNote(sheet, selected.note.id));
      this.cursor.selectedNoteId = null;
      this.cursor.lastInputNoteId = previous?.noteId ?? null;
      this.cursor.measureIndex = selected.measureIndex;
      return;
    }
    if (this.cursor.measureSelected && this.cursor.staffId) {
      const staffId = this.cursor.staffId;
      const index = this.cursor.measureIndex;
      this.edit(sheet => clearMeasure(sheet, staffId, index));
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
  const key = d.sheet.keySignature;
  switch (command.kind) {
    case 'letter': {
      const pitch = nearestPitchForLetter(command.name, referenceMidi(d), key);
      d.enterPitch({ name: pitch.name, accidental: pitch.accidental, octave: pitch.octave }, !!command.chord);
      return;
    }
    case 'midi':
      d.enterPitch(pitchForMidi(command.midi, key), !!command.chord);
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
      });
      // Tapping another measure starts a new run there.
      if (locateNote(d.sheet, d.cursor.lastInputNoteId)?.measureIndex !== command.measureIndex) d.cursor.lastInputNoteId = null;
      d.insert(command.midi === null ? { isRest: true, pitches: [] } : { isRest: false, pitches: [pitchForMidi(command.midi, key)] });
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
      const target = d.focusNoteId();
      const location = locateNote(d.sheet, target);
      if (!target || !location || location.note.isRest) return;
      const accidental = location.note.accidental === command.accidental ? '' : command.accidental;
      d.edit(sheet => setPitch(sheet, target, { name: location.note.noteName, accidental, octave: location.note.octave }));
      return;
    }
    case 'transpose': {
      const target = d.focusNoteId();
      const location = locateNote(d.sheet, target);
      if (!target || !location || location.note.isRest) return;
      const pitch = transposePitch({ name: location.note.noteName, accidental: location.note.accidental, octave: location.note.octave }, command.semitones, key);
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
      d.deleteSelection();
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
      Object.assign(d.cursor, { voice: command.voice, selectedNoteId: null, lastInputNoteId: null });
      return;
    case 'move':
      d.move(command.direction);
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
