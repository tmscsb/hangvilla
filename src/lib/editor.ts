/**
 * Pure score-editing operations.
 *
 * The score is a set of simultaneous staves that always have the same number of
 * measures, so bar N of every staff lines up. Every edit is either local to one
 * measure or pushes overflowing notes forward until a measure with free space
 * absorbs them. Notes never move backwards across a barline, so one voice can
 * never drift out of alignment with the others.
 */
import {
  BEAT_EPS,
  barChanges,
  barSigns,
  createEmptyMeasure,
  expressionOf,
  genId,
  getMeasureCapacity,
  keyAt,
  measureCapacity,
  midiToNoteInKey,
  noteDurationBeats,
  noteInKey,
  noteToMidiInKey,
  keySignatureAccidentalFor,
  normalizeAccidentalForKey,
  normalizeChordFlags,
  packIntoMeasures,
  sameTime,
  tempoAt,
  timeAt,
  type Accidental,
  type BarChanges,
  type BarSigns,
  type Measure,
  type Note,
  type NoteName,
  type Sheet,
  type TimeSignature,
  type ChoirVoice,
  type Clef,
  type Staff,
  withVerseLyric,
} from '$lib/music';
import { homeClef, noteVoice, staffHasVoice2, type Voice } from '$lib/parts';
import { everyPartSingsTheSameWords } from '$lib/lyrics';
import { cleanName } from '$lib/score';

export { noteVoice, type Voice };

export interface NoteLocation {
  staffIndex: number;
  measureIndex: number;
  staff: Staff;
  measure: Measure;
  note: Note;
  voice: Voice;
}

export interface Pitch {
  name: NoteName;
  accidental: Accidental;
  octave: number;
}

export type GroupTemplate = Pick<Note, 'duration' | 'dotted' | 'isRest'> & {
  triplet?: boolean;
  pitches: Pitch[];
  tie?: boolean;
};

export function voiceNotes(measure: Measure | undefined, voice: Voice): Note[] {
  return (measure?.notes ?? []).filter(note => noteVoice(note) === voice);
}

/** Split one voice's notes into chord groups (root followed by its chord members). */
export function chordGroups(notes: Note[]): Note[][] {
  const groups: Note[][] = [];
  for (const note of notes) {
    if (note.chord && groups.length) groups[groups.length - 1].push(note);
    else groups.push([note]);
  }
  return groups;
}

export function groupBeats(group: Note[]): number {
  return group[0] ? noteDurationBeats(group[0]) : 0;
}

export function voiceBeats(measure: Measure | undefined, voice: Voice): number {
  return chordGroups(voiceNotes(measure, voice)).reduce((sum, group) => sum + groupBeats(group), 0);
}

/** Rebuild a measure with new notes for one voice, keeping the other voice untouched. */
export function withVoiceNotes(measure: Measure, voice: Voice, notes: Note[]): Measure {
  const voiceTagged = notes.map(note => voice === 2 ? { ...note, voice: 2 as const } : { ...note, voice: undefined });
  const v1 = voice === 1 ? voiceTagged : voiceNotes(measure, 1);
  const v2 = voice === 2 ? voiceTagged : voiceNotes(measure, 2);
  return { ...measure, notes: normalizeChordFlags([...v1, ...v2]) };
}

/** Length and key by bar index: what `pushReflow` needs to move notes between bars. */
function barsOf(sheet: Sheet): [capacityAt: (index: number) => number, keyOf: (index: number) => number] {
  return [index => measureCapacity(sheet, index), index => keyAt(sheet, index)];
}

export function measureCount(sheet: Sheet): number {
  return Math.max(1, ...sheet.staves.map(staff => staff.measures.length));
}

/** Pad every staff with empty measures so all staves have the same length. */
export function equalizeMeasureCounts(sheet: Sheet, minimum = 1): Sheet {
  const count = Math.max(minimum, measureCount(sheet));
  let changed = false;
  const staves = sheet.staves.map(staff => {
    if (staff.measures.length >= count) return staff;
    changed = true;
    const measures = [...staff.measures];
    while (measures.length < count) measures.push(createEmptyMeasure());
    return { ...staff, measures };
  });
  return changed ? { ...sheet, staves } : sheet;
}

export function insertMeasure(sheet: Sheet, index: number): Sheet {
  const at = Math.max(0, Math.min(measureCount(sheet), index));
  return equalizeMeasureCounts({
    ...sheet,
    staves: sheet.staves.map(staff => {
      const measures = [...staff.measures];
      // Inside the bracket of an ending the new bar belongs to it too.
      const [before, after] = [measures[at - 1], measures[at]];
      const ending = before?.ending && before.ending === after?.ending && !before.repeatEnd ? { ending: before.ending } : {};
      measures.splice(Math.min(at, measures.length), 0, { ...createEmptyMeasure(), ...ending });
      return { ...staff, measures };
    }),
  });
}

/** Remove `count` bars from every staff, from `index` on. The last bar of a score is only emptied. */
export function deleteMeasures(sheet: Sheet, index: number, count: number): Sheet {
  let next = sheet;
  for (let left = Math.min(count, measureCount(sheet) - index); left > 0; left--) next = deleteMeasure(next, index);
  return next;
}

export function deleteMeasure(sheet: Sheet, index: number): Sheet {
  if (measureCount(sheet) <= 1) {
    return {
      ...sheet,
      staves: sheet.staves.map(staff => ({ ...staff, measures: [{ ...(staff.measures[0] ?? createEmptyMeasure()), notes: [] }] })),
    };
  }
  // What changed in the bar holds for those after it, so it passes to the next one.
  const joined = passChangesOn(sheet, index);
  return equalizeMeasureCounts({
    ...joined,
    staves: joined.staves.map(staff => ({
      ...staff,
      measures: staff.measures.filter((_, measureIndex) => measureIndex !== index),
    })),
  });
}

/** Give the changes of bar `index` to the bar after it (unless that has its own), as `index` is about to go. */
function passChangesOn(sheet: Sheet, index: number): Sheet {
  const bars = sheet.staves[0]?.measures ?? [];
  if (index < 0 || index + 1 >= bars.length) return sheet;
  const next = barChanges(bars[index + 1]);
  if (index === 0) {
    // The bar after it becomes the first one: its changes are what the score opens with.
    if (!Object.keys(next).length) return sheet;
    return {
      ...withBarChanges(sheet, 1, {}),
      ...(next.keyChange !== undefined ? { keySignature: next.keyChange } : {}),
      ...(next.timeChange !== undefined ? { timeSignature: next.timeChange } : {}),
      ...(next.tempoChange !== undefined ? { tempo: next.tempoChange } : {}),
    };
  }
  const gone = barChanges(bars[index]);
  if (!Object.keys(gone).length) return sheet;
  const changes = { ...gone, ...next };
  // Back to what held before the bar: no change any more.
  if (changes.keyChange === keyAt(sheet, index - 1)) delete changes.keyChange;
  if (changes.timeChange !== undefined && sameTime(changes.timeChange, timeAt(sheet, index - 1))) delete changes.timeChange;
  if (changes.tempoChange === tempoAt(sheet, index - 1)) delete changes.tempoChange;
  return withBarChanges(sheet, index + 1, changes);
}

export function clearMeasure(sheet: Sheet, staffId: string, index: number): Sheet {
  return mapStaff(sheet, staffId, staff => ({
    ...staff,
    measures: staff.measures.map((measure, measureIndex) => measureIndex === index ? { ...measure, notes: [] } : measure),
  }));
}

export function locateNote(sheet: Sheet, noteId: string | null | undefined): NoteLocation | null {
  if (!noteId) return null;
  for (let staffIndex = 0; staffIndex < sheet.staves.length; staffIndex++) {
    const staff = sheet.staves[staffIndex];
    for (let measureIndex = 0; measureIndex < staff.measures.length; measureIndex++) {
      const measure = staff.measures[measureIndex];
      const note = measure.notes.find(candidate => candidate.id === noteId);
      if (note) return { staffIndex, measureIndex, staff, measure, note, voice: noteVoice(note) };
    }
  }
  return null;
}

/** The chord group (root first) that contains a note. */
export function groupOf(measure: Measure, noteId: string): Note[] {
  const note = measure.notes.find(candidate => candidate.id === noteId);
  if (!note) return [];
  return chordGroups(voiceNotes(measure, noteVoice(note))).find(group => group.some(member => member.id === noteId)) ?? [];
}

function mapStaff(sheet: Sheet, staffId: string, fn: (staff: Staff) => Staff): Sheet {
  return { ...sheet, staves: sheet.staves.map(staff => staff.id === staffId ? fn(staff) : staff) };
}

/**
 * Push overflowing notes of one voice forward, starting at `startIndex`.
 * Notes are never pulled backwards; the cascade stops at the first measure that
 * has room. Returns null if a single chord group is longer than a measure.
 * `capacity` is the bar length, or a function of the bar index when bars differ; `keyOf`
 * is the key by bar index, so that a note pushed into another key keeps its sound.
 */
export function pushReflow(
  measures: Measure[],
  startIndex: number,
  voice: Voice,
  capacity: number | ((index: number) => number),
  keyOf: (index: number) => number = () => 0,
): Measure[] | null {
  const capacityAt = typeof capacity === 'number' ? () => capacity : capacity;
  const next = [...measures];
  let carry: Note[][] = [];
  for (let index = startIndex; index < next.length || carry.length; index++) {
    if (index >= next.length) next.push(createEmptyMeasure());
    const groups = [...carry, ...chordGroups(voiceNotes(next[index], voice))];
    const room = capacityAt(index);
    // Too long for any bar: refuse. Too long for a short pickup only: it moves on to bar 1.
    if (groups.some(group => groupBeats(group) > Math.max(room, capacityAt(index + 1)) + BEAT_EPS)) return null;
    const keep: Note[][] = [];
    const overflow: Note[][] = [];
    let used = 0;
    for (const group of groups) {
      const beats = groupBeats(group);
      if (!overflow.length && used + beats <= room + BEAT_EPS) {
        keep.push(group);
        used += beats;
      } else {
        overflow.push(group);
      }
    }
    const changed = carry.length > 0 || overflow.length > 0;
    if (changed) next[index] = withVoiceNotes(next[index], voice, keep.flat());
    carry = overflow.map(group => group.map(note => noteInKey(note, keyOf(index), keyOf(index + 1))));
    if (!carry.length && index >= startIndex) break;
  }
  return next;
}

function buildGroup(template: GroupTemplate, voice: Voice): Note[] {
  const pitches = template.isRest || template.pitches.length === 0
    ? [{ name: 'B' as NoteName, accidental: '' as Accidental, octave: 4 }]
    : template.pitches;
  return (template.isRest ? pitches.slice(0, 1) : pitches).map((pitch, index) => ({
    id: genId(),
    noteName: pitch.name,
    accidental: template.isRest ? '' : pitch.accidental,
    octave: pitch.octave,
    duration: template.duration,
    dotted: template.dotted,
    isRest: template.isRest,
    ...(template.triplet ? { triplet: true } : {}),
    ...(template.tie && !template.isRest ? { tie: true } : {}),
    ...(index > 0 ? { chord: true } : {}),
    ...(voice === 2 ? { voice: 2 as const } : {}),
  }));
}

export interface InsertResult {
  sheet: Sheet;
  measureIndex: number;
  noteIds: string[];
}

/** The bar where a group of `beats` appended to bar `measureIndex` goes: that bar, or the next one when it has no room. */
export function landingMeasure(sheet: Sheet, staff: Staff, voice: Voice, measureIndex: number, beats: number): number {
  if (measureIndex >= staff.measures.length) return measureIndex;
  const free = measureCapacity(sheet, measureIndex) - voiceBeats(staff.measures[measureIndex], voice);
  return free + BEAT_EPS < beats ? measureIndex + 1 : measureIndex;
}

/**
 * Insert a chord group for a staff voice.
 * - `beforeNoteId`: insert in front of that note's chord group.
 * - otherwise: append after the last note of `measureIndex`; if that measure is
 *   full the group goes to the start of the next measure (created when needed).
 */
export function insertGroup(
  sheet: Sheet,
  options: { staffId: string; voice: Voice; measureIndex: number; beforeNoteId?: string | null; template: GroupTemplate },
): InsertResult | null {
  const group = buildGroup(options.template, options.voice);
  let base = equalizeMeasureCounts(sheet);
  const staff = base.staves.find(candidate => candidate.id === options.staffId);
  if (!staff) return null;

  let targetIndex = Math.max(0, Math.min(options.measureIndex, staff.measures.length));
  let insertAt: number | undefined;

  const beforeLocation = options.beforeNoteId ? locateNote(base, options.beforeNoteId) : null;
  if (beforeLocation && beforeLocation.staff.id === staff.id && beforeLocation.voice === options.voice) {
    targetIndex = beforeLocation.measureIndex;
    const notes = voiceNotes(beforeLocation.measure, options.voice);
    const groups = chordGroups(notes);
    const groupIndex = groups.findIndex(candidate => candidate.some(note => note.id === beforeLocation.note.id));
    insertAt = groups.slice(0, Math.max(0, groupIndex)).reduce((sum, candidate) => sum + candidate.length, 0);
  } else {
    const landing = landingMeasure(base, staff, options.voice, targetIndex, groupBeats(group));
    if (landing > targetIndex) insertAt = 0;
    targetIndex = landing;
    base = equalizeMeasureCounts(base, targetIndex + 1);
  }
  insertAt ??= voiceNotes(base.staves.find(candidate => candidate.id === staff.id)!.measures[targetIndex], options.voice).length;

  const currentStaff = base.staves.find(candidate => candidate.id === staff.id)!;
  const measures = [...currentStaff.measures];
  const notes = voiceNotes(measures[targetIndex], options.voice);
  notes.splice(insertAt, 0, ...group);
  measures[targetIndex] = withVoiceNotes(measures[targetIndex], options.voice, notes);
  const reflowed = pushReflow(measures, targetIndex, options.voice, ...barsOf(base));
  if (!reflowed) return null;

  const nextSheet = equalizeMeasureCounts(mapStaff(base, staff.id, value => ({ ...value, measures: reflowed })));
  const location = locateNote(nextSheet, group[0].id);
  return {
    sheet: nextSheet,
    measureIndex: location?.measureIndex ?? targetIndex,
    noteIds: group.map(note => note.id),
  };
}

/** Remove a note. Later notes of the same measure move up; other measures never move. */
export function removeNote(sheet: Sheet, noteId: string): Sheet {
  const location = locateNote(sheet, noteId);
  if (!location) return sheet;
  return mapStaff(sheet, location.staff.id, staff => ({
    ...staff,
    measures: staff.measures.map((measure, index) => {
      if (index !== location.measureIndex) return measure;
      const remaining = voiceNotes(measure, location.voice).filter(note => note.id !== noteId);
      const removedRoot = !location.note.chord;
      // When a chord root goes, its first member inherits the words and signs.
      if (removedRoot) {
        const groups = chordGroups(voiceNotes(measure, location.voice));
        const group = groups.find(candidate => candidate[0]?.id === noteId);
        const heir = group?.[1];
        if (heir) {
          const heirIndex = remaining.findIndex(note => note.id === heir.id);
          if (heirIndex >= 0) remaining[heirIndex] = { ...remaining[heirIndex], chord: undefined, lyric: location.note.lyric, verses: location.note.verses, ...expressionOf(location.note) };
        }
      }
      return withVoiceNotes(measure, location.voice, remaining);
    }),
  }));
}

/** Remove a whole chord group (used for Backspace at the input cursor). */
export function removeGroup(sheet: Sheet, noteId: string): Sheet {
  const location = locateNote(sheet, noteId);
  if (!location) return sheet;
  const ids = new Set(groupOf(location.measure, noteId).map(note => note.id));
  return mapStaff(sheet, location.staff.id, staff => ({
    ...staff,
    measures: staff.measures.map((measure, index) => index === location.measureIndex
      ? withVoiceNotes(measure, location.voice, voiceNotes(measure, location.voice).filter(note => !ids.has(note.id)))
      : measure),
  }));
}

export type RhythmPatch = Partial<Pick<Note, 'duration' | 'dotted' | 'triplet'>>;

/**
 * Change duration/dot/triplet of a note's whole chord group. Longer values push
 * following notes forward (never backwards). Returns null if it can't fit.
 */
export function setGroupRhythm(sheet: Sheet, noteId: string, patch: RhythmPatch): Sheet | null {
  const location = locateNote(sheet, noteId);
  if (!location) return null;
  const ids = new Set(groupOf(location.measure, noteId).map(note => note.id));
  const measures = location.staff.measures.map((measure, index) => {
    if (index !== location.measureIndex) return measure;
    const notes = voiceNotes(measure, location.voice).map(note => {
      if (!ids.has(note.id)) return note;
      const next = { ...note, ...patch };
      if (!next.triplet) delete next.triplet;
      return next;
    });
    return withVoiceNotes(measure, location.voice, notes);
  });
  const reflowed = pushReflow(measures, location.measureIndex, location.voice, ...barsOf(sheet));
  if (!reflowed) return null;
  return equalizeMeasureCounts(mapStaff(sheet, location.staff.id, staff => ({ ...staff, measures: reflowed })));
}

/** Patch non-rhythmic properties of notes (pitch, tie, lyric…). */
export function patchNotes(sheet: Sheet, noteIds: Iterable<string>, patch: (note: Note) => Note): Sheet {
  const ids = new Set(noteIds);
  if (!ids.size) return sheet;
  return {
    ...sheet,
    staves: sheet.staves.map(staff => ({
      ...staff,
      measures: staff.measures.map(measure => measure.notes.some(note => ids.has(note.id))
        ? { ...measure, notes: normalizeChordFlags(measure.notes.map(note => ids.has(note.id) ? patch(note) : note)) }
        : measure),
    })),
  };
}

export function setPitch(sheet: Sheet, noteId: string, pitch: Pitch): Sheet {
  return patchNotes(sheet, [noteId], note => note.isRest ? note : {
    ...note,
    noteName: pitch.name,
    accidental: pitch.accidental,
    octave: pitch.octave,
  });
}

/** Turn a note (and its chord) into a rest of the same length, or a rest into a pitched note. */
export function setGroupRest(sheet: Sheet, noteId: string, rest: boolean, pitch?: Pitch): Sheet {
  const location = locateNote(sheet, noteId);
  if (!location) return sheet;
  const group = groupOf(location.measure, noteId);
  const root = group[0];
  if (!root) return sheet;
  const ids = new Set(group.map(note => note.id));
  return mapStaff(sheet, location.staff.id, staff => ({
    ...staff,
    measures: staff.measures.map((measure, index) => {
      if (index !== location.measureIndex) return measure;
      const notes: Note[] = [];
      for (const note of voiceNotes(measure, location.voice)) {
        if (!ids.has(note.id)) {
          notes.push(note);
          continue;
        }
        if (note.id !== root.id) continue;
        const next: Note = {
          ...root,
          isRest: rest,
          chord: undefined,
          tie: undefined,
          lyric: rest ? undefined : root.lyric,
          verses: rest ? undefined : root.verses,
          ...(rest ? { marks: root.marks?.filter(mark => mark === 'fermata'), slurStart: undefined, slurStop: undefined } : {}),
          accidental: rest ? '' : (pitch?.accidental ?? root.accidental),
          noteName: pitch?.name ?? root.noteName,
          octave: pitch?.octave ?? root.octave,
        };
        notes.push(next);
      }
      return withVoiceNotes(measure, location.voice, notes);
    }),
  }));
}

/** Add a chord tone to the group that contains `noteId`. Returns the new note id. */
export function addChordTone(sheet: Sheet, noteId: string, pitch: Pitch): { sheet: Sheet; noteId: string } | null {
  const location = locateNote(sheet, noteId);
  if (!location) return null;
  const group = groupOf(location.measure, noteId);
  const root = group[0];
  if (!root || root.isRest) return null;
  const key = keyAt(sheet, location.measureIndex);
  const midi = noteToMidiInKey(pitch.name, pitch.accidental, pitch.octave, key);
  if (group.some(note => midiOf(note, key) === midi)) {
    return null;
  }
  const chordNote: Note = {
    id: genId(),
    noteName: pitch.name,
    accidental: pitch.accidental,
    octave: pitch.octave,
    duration: root.duration,
    dotted: root.dotted,
    isRest: false,
    chord: true,
    ...(root.triplet ? { triplet: true } : {}),
    ...(location.voice === 2 ? { voice: 2 as const } : {}),
  };
  const lastId = group[group.length - 1].id;
  const next = mapStaff(sheet, location.staff.id, staff => ({
    ...staff,
    measures: staff.measures.map((measure, index) => {
      if (index !== location.measureIndex) return measure;
      const notes = voiceNotes(measure, location.voice);
      const at = notes.findIndex(note => note.id === lastId);
      notes.splice(at + 1, 0, chordNote);
      return withVoiceNotes(measure, location.voice, notes);
    }),
  }));
  return { sheet: next, noteId: chordNote.id };
}

export function transposePitch(pitch: Pitch, semitones: number, keySignature: number): Pitch {
  const midi = noteToMidiInKey(pitch.name, pitch.accidental, pitch.octave, keySignature) + semitones;
  const clamped = Math.max(12, Math.min(115, midi));
  const next = midiToNoteInKey(clamped, keySignature);
  return { name: next.name, accidental: next.accidental, octave: next.octave };
}

/** The key (fifths) a score is in after moving by `semitones`: the spelling with the fewest signs. */
export function keyAfterTransposing(key: number, semitones: number): number {
  if (semitones % 12 === 0) return key;
  const nearest = ((((key + 7 * semitones) % 12) + 12) % 12);
  if (nearest === 6) return key < 0 ? -6 : 6;
  return nearest > 6 ? nearest - 12 : nearest;
}

/** How many semitones the keynote moves from one key to another: the shorter way, up or down. */
export function semitonesBetweenKeys(from: number, to: number): number {
  const up = ((((to - from) * 7) % 12) + 12) % 12;
  return up > 6 ? up - 12 : up;
}

/**
 * Move the whole score by `semitones` into `key`, its signature included, and every later
 * key with it. Every note keeps its place in the scale, so it is spelled as it was (a
 * raised fourth stays a raised fourth).
 */
export function transposeSheetToKey(sheet: Sheet, semitones: number, key = keyAfterTransposing(sheet.keySignature, semitones)): Sheet {
  if (!semitones && key === sheet.keySignature) return sheet;
  // Later keys move by the same step in the circle of fifths; one past seven signs is written the other way (D♯ as E♭).
  const moved = (from: number) => {
    const to = from + key - sheet.keySignature;
    return to > 7 ? to - 12 : to < -7 ? to + 12 : to;
  };
  return {
    ...sheet,
    keySignature: key,
    staves: sheet.staves.map(staff => ({
      ...staff,
      measures: staff.measures.map((measure, index) => {
        const from = keyAt(sheet, index);
        return {
          ...measure,
          ...(measure.keyChange !== undefined ? { keyChange: moved(measure.keyChange) } : {}),
          notes: measure.notes.map(note => transposeNote(note, semitones, from, moved(from))),
        };
      }),
    })),
  };
}

/** A note moved by `semitones` from key `from` to key `to`, on the same step of the scale. */
function transposeNote(note: Note, semitones: number, from: number, to: number): Note {
  if (note.isRest) return note;
  // Letters the keynote moves by: a fifth is four letters up.
  const within = ((((to - from) * 4) % 7) + 7) % 7;
  const letters = within + 7 * Math.round((semitones - within * 12 / 7) / 12);
  const midi = Math.max(12, Math.min(115, midiOf(note, from) + semitones));
  const step = note.octave * 7 + LETTERS.indexOf(note.noteName) + letters;
  const noteName = LETTERS[((step % 7) + 7) % 7];
  const octave = Math.floor(step / 7);
  const alter = midi - noteToMidiInKey(noteName, 'n', octave, to);
  if (Math.abs(alter) > 1) { // a double sharp or flat: write it another way
    const other = midiToNoteInKey(midi, to);
    return { ...note, noteName: other.name, accidental: other.accidental, octave: other.octave };
  }
  const accidental: Accidental = alter === 1 ? '#' : alter === -1 ? 'b' : keySignatureAccidentalFor(noteName, to) ? 'n' : '';
  return { ...note, noteName, accidental: normalizeAccidentalForKey(noteName, accidental, to), octave };
}

const LETTERS: NoteName[] = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];

/** The same sound written with another letter (F♯ ↔ G♭); unchanged when there is none. */
export function respellPitch(pitch: Pitch, keySignature: number): Pitch {
  const midi = noteToMidiInKey(pitch.name, pitch.accidental, pitch.octave, keySignature);
  const spellings: Pitch[] = [];
  for (let step = pitch.octave * 7 + LETTERS.indexOf(pitch.name) - 2; spellings.length < 5; step++) {
    const [name, octave] = [LETTERS[((step % 7) + 7) % 7], Math.floor(step / 7)];
    const alter = midi - noteToMidiInKey(name, 'n', octave, keySignature);
    const accidental: Accidental = alter === 1 ? '#' : alter === -1 ? 'b' : keySignatureAccidentalFor(name, keySignature) ? 'n' : '';
    spellings.push({ name, octave, accidental: Math.abs(alter) > 1 ? 'n' : normalizeAccidentalForKey(name, accidental, keySignature) });
  }
  return spellings.find(other => other.name !== pitch.name
    && noteToMidiInKey(other.name, other.accidental, other.octave, keySignature) === midi) ?? pitch;
}

export function transposeSheet(sheet: Sheet, semitones: number): Sheet {
  if (!semitones) return sheet;
  return {
    ...sheet,
    staves: sheet.staves.map(staff => ({
      ...staff,
      measures: staff.measures.map((measure, index) => ({
        ...measure,
        notes: measure.notes.map(note => {
          if (note.isRest) return note;
          const pitch = transposePitch({ name: note.noteName, accidental: note.accidental, octave: note.octave }, semitones, keyAt(sheet, index));
          return { ...note, noteName: pitch.name, accidental: pitch.accidental, octave: pitch.octave };
        }),
      })),
    })),
  };
}

/** Ordered chord-group roots of a staff voice, across measures. */
export function voiceTimeline(staff: Staff, voice: Voice): Array<{ measureIndex: number; group: Note[] }> {
  const timeline: Array<{ measureIndex: number; group: Note[] }> = [];
  staff.measures.forEach((measure, measureIndex) => {
    for (const group of chordGroups(voiceNotes(measure, voice))) timeline.push({ measureIndex, group });
  });
  return timeline;
}

/** The root id of the next/previous chord group in the same staff voice. */
export function neighborGroup(sheet: Sheet, noteId: string, direction: 1 | -1): { noteId: string; measureIndex: number } | null {
  const location = locateNote(sheet, noteId);
  if (!location) return null;
  const timeline = voiceTimeline(location.staff, location.voice);
  const index = timeline.findIndex(entry => entry.group.some(note => note.id === noteId));
  const target = timeline[index + direction];
  return target ? { noteId: target.group[0].id, measureIndex: target.measureIndex } : null;
}

/** The last chord group at or before a measure in a staff voice (the input cursor's "previous note"). */
export function lastGroupBefore(staff: Staff, voice: Voice, measureIndex: number): Note[] | null {
  for (let index = Math.min(measureIndex, staff.measures.length - 1); index >= 0; index--) {
    const groups = chordGroups(voiceNotes(staff.measures[index], voice));
    if (groups.length) return groups[groups.length - 1];
  }
  return null;
}

export function midiOf(note: Pick<Note, 'noteName' | 'accidental' | 'octave'>, keySignature: number): number {
  return noteToMidiInKey(note.noteName, note.accidental, note.octave, keySignature);
}

/** Notes that a tie from `note` lands on: same pitch in the next chord group of the voice. */
export function tieTargets(sheet: Sheet, noteId: string): Note[] {
  const location = locateNote(sheet, noteId);
  if (!location || location.note.isRest || !location.note.tie) return [];
  const timeline = voiceTimeline(location.staff, location.voice);
  const index = timeline.findIndex(entry => entry.group.some(note => note.id === noteId));
  const next = timeline[index + 1];
  if (!next) return [];
  return tieLandsOn(location.note, next.group, keyAt(sheet, location.measureIndex), keyAt(sheet, next.measureIndex));
}

/** The tie rule: a tied note continues into the same pitch in the next chord group of its voice (which may be in another key). */
export function tieLandsOn(note: Note, nextGroup: Note[], key: number, nextKey = key): Note[] {
  if (note.isRest || !note.tie) return [];
  const midi = midiOf(note, key);
  return nextGroup.filter(candidate => !candidate.isRest && midiOf(candidate, nextKey) === midi);
}

/** Apply a lyric of `verse` (1-based) to a chord group root (empty string clears it). */
export function setLyric(sheet: Sheet, noteId: string, lyric: string, verse = 1): Sheet {
  const location = locateNote(sheet, noteId);
  if (!location) return sheet;
  const root = groupOf(location.measure, noteId)[0];
  if (!root || root.isRest) return sheet;
  return patchNotes(sheet, [root.id], note => withVerseLyric(note, verse, lyric.trim()));
}

export function setTie(sheet: Sheet, noteId: string, tie: boolean): Sheet {
  const location = locateNote(sheet, noteId);
  if (!location) return sheet;
  const ids = groupOf(location.measure, noteId).filter(note => !note.isRest).map(note => note.id);
  return patchNotes(sheet, ids, note => {
    const next = { ...note };
    if (tie) next.tie = true;
    else delete next.tie;
    return next;
  });
}

/** Copy of a measure's content with fresh ids. */
export function cloneMeasureContent(measure: Measure): Measure {
  return { ...measure, id: genId(), notes: measure.notes.map(note => ({ ...note, id: genId() })) };
}

/**
 * Paste measure contents (one per measure) into a staff starting at measureIndex, overwriting
 * its notes. Repeats, endings and changes of key or time belong to the whole score and stay.
 * `keys`: the key each copied bar was written in, so that it sounds the same in another one.
 */
export function pasteMeasures(sheet: Sheet, staffId: string, measureIndex: number, content: Measure[], keys?: number[]): Sheet {
  if (!content.length) return sheet;
  const padded = equalizeMeasureCounts(sheet, measureIndex + content.length);
  return mapStaff(padded, staffId, staff => ({
    ...staff,
    measures: staff.measures.map((measure, index) => {
      const source = content[index - measureIndex];
      if (!source) return measure;
      const key = keyAt(padded, index);
      const from = keys?.[index - measureIndex] ?? key;
      return { ...measure, notes: normalizeChordFlags(source.notes.map(note => ({ ...noteInKey(note, from, key), id: genId() }))) };
    }),
  }));
}

/**
 * Merge two adjacent staves into one staff with two notation voices.
 * Measures stay index-aligned, so nothing shifts in time.
 */
export function mergeStavesAsVoices(sheet: Sheet, upperId: string, lowerId: string): Sheet {
  const upperIndex = sheet.staves.findIndex(staff => staff.id === upperId);
  const lowerIndex = sheet.staves.findIndex(staff => staff.id === lowerId);
  if (upperIndex < 0 || lowerIndex < 0 || upperIndex === lowerIndex) return sheet;
  const equal = equalizeMeasureCounts(sheet);
  const upper = equal.staves[upperIndex];
  const lower = equal.staves[lowerIndex];
  if (voiceNotes(upper.measures[0], 2).length || upper.measures.some(m => voiceNotes(m, 2).length) || lower.measures.some(m => voiceNotes(m, 2).length)) {
    return sheet;
  }
  const merged: Staff = {
    ...upper,
    voice2Clef: lower.clef,
    ...(lower.choirVoice ? { voice2ChoirVoice: lower.choirVoice } : {}),
    ...(lower.name ? { voice2Name: lower.name } : {}),
    measures: upper.measures.map((measure, index) => withVoiceNotes(
      { ...measure, repeatStart: measure.repeatStart ?? lower.measures[index]?.repeatStart, repeatEnd: measure.repeatEnd ?? lower.measures[index]?.repeatEnd },
      2,
      voiceNotes(lower.measures[index], 1),
    )),
  };
  return {
    ...equal,
    staves: equal.staves
      .map((staff, index) => index === upperIndex ? merged : staff)
      .filter((_, index) => index !== lowerIndex),
  };
}

export function splitStaffVoices(sheet: Sheet, staffId: string): { sheet: Sheet; newStaffId: string } | null {
  const index = sheet.staves.findIndex(staff => staff.id === staffId);
  const staff = sheet.staves[index];
  if (!staff) return null;
  if (!staffHasVoice2(staff)) return null;
  // Each part gets back the staff it had before the merge: its own clef, role and name.
  const { voice2Clef: _clef2, voice2ChoirVoice, voice2Name, voice1Clef, ...own } = staff;
  const upper: Staff = {
    ...own,
    clef: voice1Clef ?? staff.clef,
    measures: staff.measures.map(measure => ({ ...measure, notes: normalizeChordFlags(voiceNotes(measure, 1)) })),
  };
  const lower: Staff = {
    id: genId(),
    clef: homeClef(staff, 2),
    ...(voice2ChoirVoice ? { choirVoice: voice2ChoirVoice } : {}),
    ...(voice2Name ? { name: voice2Name } : {}),
    measures: staff.measures.map(measure => ({
      id: genId(),
      notes: normalizeChordFlags(voiceNotes(measure, 2).map(note => ({ ...note, voice: undefined }))),
      ...barSigns(measure),
      ...barChanges(measure),
    })),
  };
  const staves = [...sheet.staves];
  staves.splice(index, 1, upper, lower);
  // Words printed once for everyone only make sense on the merged layout: each staff shows its own again.
  const { sharedLyrics: _shared, ...rest } = sheet;
  return { sheet: { ...rest, staves }, newStaffId: lower.id };
}

/** Trailing measures that are empty in every staff (they can be trimmed for export/playback). */
export function contentMeasureCount(sheet: Sheet): number {
  let last = 0;
  for (const staff of sheet.staves) {
    staff.measures.forEach((measure, index) => {
      if (measure.notes.length || Object.keys(barSigns(measure)).length) last = Math.max(last, index + 1);
    });
  }
  return last;
}

export interface StaffVoiceUpdate {
  staffId: string;
  voice?: Voice;
  measures: Measure[];
}

/**
 * Replace whole parts (a staff voice) with new measures, e.g. from a traced picture.
 * On a staff that carries two parts only the replaced voice changes; the other
 * voice stays. Repeats, endings and changes of key or time belong to the whole score, so they
 * are never taken from the new measures. Returns the sheet and how many staves changed.
 */
export function replaceStaffVoices(sheet: Sheet, updates: StaffVoiceUpdate[]): { sheet: Sheet; staves: number } {
  let changed = 0;
  const staves = sheet.staves.map(staff => {
    const staffUpdates = updates.filter(update => update.staffId === staff.id);
    if (!staffUpdates.length) return staff;
    changed += 1;
    const replacing = new Set(staffUpdates.map(update => update.voice ?? 1));
    const keepOther = staffHasVoice2(staff) || replacing.has(2);
    const length = Math.max(staff.measures.length, ...staffUpdates.map(update => update.measures.length), 1);
    const measures: Measure[] = [];
    for (let index = 0; index < length; index++) {
      const existing = staff.measures[index];
      const kept = keepOther && existing ? existing.notes.filter(note => !replacing.has(noteVoice(note))) : [];
      const incoming = staffUpdates.flatMap(update => (update.measures[index]?.notes ?? []).map(note => {
        const next: Note = { ...note, id: note.id || genId() };
        if ((update.voice ?? 1) === 2) next.voice = 2;
        else delete next.voice;
        return next;
      }));
      const source = staffUpdates.find(update => update.measures[index])?.measures[index];
      measures.push({
        ...(existing ?? {}),
        id: existing?.id ?? source?.id ?? genId(),
        notes: normalizeChordFlags([...kept, ...incoming]),
      });
    }
    return { ...staff, measures };
  });
  return { sheet: changed ? equalizeMeasureCounts({ ...sheet, staves }) : sheet, staves: changed };
}

/**
 * Re-bar every voice of a staff for a new time signature: notes keep their
 * order and are packed greedily into measures of the new length.
 */
export function reflowMeasuresForTimeSignature(measures: Measure[], timeSignature: TimeSignature): Measure[] {
  const capacity = getMeasureCapacity(timeSignature);
  const pack = (voice: Voice) => packIntoMeasures(measures.flatMap(measure => chordGroups(voiceNotes(measure, voice))), groupBeats, capacity);
  const voice1 = pack(1);
  const voice2 = pack(2);
  const count = Math.max(voice1.length, voice2.length, 1);
  return Array.from({ length: count }, (_, index) => {
    const template = measures[index] ?? createEmptyMeasure();
    const entries = [
      ...onsets(voice1[index] ?? []).map(entry => ({ ...entry, voice: 1 })),
      ...onsets(voice2[index] ?? []).map(entry => ({ ...entry, voice: 2 })),
    ];
    const notes = entries
      .sort((a, b) => (a.onset - b.onset) || (a.voice - b.voice))
      .flatMap(entry => entry.group);
    return { ...template, notes: normalizeChordFlags(notes) };
  });
}

function onsets(groups: Note[][]): Array<{ onset: number; group: Note[] }> {
  let onset = 0;
  return groups.map(group => {
    const entry = { onset, group };
    onset += groupBeats(group);
    return entry;
  });
}


/**
 * Choir on two staves: Soprano + Alto on the top staff (treble clef), Tenor + Bass on
 * the bottom one (bass clef). Needs four one-voice staves with those parts, in that
 * order. When all four sing the same words, they are printed once, between the staves.
 * Returns null when the score is not laid out like that.
 */
export function choirOnTwoStaves(sheet: Sheet): Sheet | null {
  const roles = sheet.staves.map(staff => staffHasVoice2(staff) ? null : staff.choirVoice);
  if (roles.join() !== 'soprano,alto,tenor,bass') return null;
  const [soprano, alto, tenor, bass] = sheet.staves;
  let merged = mergeStavesAsVoices(sheet, soprano.id, alto.id);
  merged = mergeStavesAsVoices(merged, tenor.id, bass.id);
  if (merged.staves.length !== 2) return null;
  const sameWords = everyPartSingsTheSameWords(sheet.staves);
  return {
    ...merged,
    ...(sameWords ? { sharedLyrics: 'between' as const } : {}),
    staves: [drawnIn(merged.staves[0], 'treble'), drawnIn(merged.staves[1], 'bass')],
  };
}

/** The voices that share a staff on the page (`staffs`: the voices on each staff) put on one staff here too. */
export function voicesOnSharedStaves(sheet: Sheet, staffs: ReadonlyArray<readonly ChoirVoice[]>): Sheet {
  return staffs.reduce((merged, [upper, lower]) => {
    const [above, below] = [upper, lower].map(voice => merged.staves.find(staff => voice && staff.choirVoice === voice));
    return above && below ? mergeStavesAsVoices(merged, above.id, below.id) : merged;
  }, sheet);
}

/** A merged staff drawn in `clef`, remembering the upper part's own clef when it differs. */
function drawnIn(staff: Staff, clef: Clef): Staff {
  if (staff.clef === clef) return staff;
  return { ...staff, clef, voice1Clef: staff.voice1Clef ?? staff.clef };
}

// ─────────────────────────────────────────────── score-wide edits

/** The score without a pickup bar. */
export function withoutPickup(sheet: Sheet): Sheet {
  const { pickup: _pickup, ...rest } = sheet;
  return rest;
}

/** A copy of a score with fresh ids throughout, titled "… (copy)". */
export function copySheet(source: Sheet): Sheet {
  const copy: Sheet = JSON.parse(JSON.stringify(source));
  copy.id = genId();
  copy.title = `${source.title} (copy)`;
  for (const staff of copy.staves) {
    staff.id = genId();
    for (const measure of staff.measures) {
      measure.id = genId();
      for (const note of measure.notes) note.id = genId();
    }
  }
  return copy;
}

/**
 * A new time signature: the pickup goes, and every part is reflowed into the new bars.
 * Without one (null) the bars stay as they are: from then on each is as long as its notes.
 */
export function changeTimeSignature(sheet: Sheet, timeSignature: TimeSignature): Sheet {
  if (!timeSignature) return { ...withoutPickup(sheet), timeSignature };
  return {
    ...withoutPickup(sheet),
    timeSignature,
    staves: sheet.staves.map(staff => ({ ...staff, measures: reflowMeasuresForTimeSignature(staff.measures, timeSignature) })),
  };
}

/**
 * Make the first bar a pickup (upbeat) of `beats` quarter beats, or a full bar again
 * with 0. Notes that no longer fit the pickup move on into bar 1.
 */
export function changePickup(sheet: Sheet, beats: number): Sheet {
  const next: Sheet = beats > 0 ? { ...sheet, pickup: beats } : withoutPickup(sheet);
  return equalizeMeasureCounts({
    ...next,
    staves: next.staves.map(staff => {
      let measures = staff.measures;
      for (const voice of [1, 2] as const) measures = pushReflow(measures, 0, voice, ...barsOf(next)) ?? measures;
      return { ...staff, measures };
    }),
  });
}

/** Insert a staff after `afterIndex` (−1 or out of range: at the end). */
export function insertStaff(sheet: Sheet, staff: Staff, afterIndex: number): Sheet {
  const staves = [...sheet.staves];
  // Repeats, endings and changes of key or time are the same in every staff.
  const signs = staves[0]?.measures ?? [];
  staff = { ...staff, measures: Array.from({ length: Math.max(signs.length, staff.measures.length) }, (_, index) => ({ ...(staff.measures[index] ?? createEmptyMeasure()), ...barSigns(signs[index]), ...barChanges(signs[index]) })) };
  staves.splice(afterIndex >= 0 && afterIndex < staves.length ? afterIndex + 1 : staves.length, 0, staff);
  return { ...sheet, staves };
}

/**
 * A bar line through every staff, `beat` quarter beats into bar `index`: what comes after
 * it becomes a bar of its own. Null when a note is held across that point.
 */
export function splitMeasure(sheet: Sheet, index: number, beat: number): Sheet | null {
  const staves: Staff[] = [];
  for (const staff of sheet.staves) {
    const measure = staff.measures[index] ?? createEmptyMeasure();
    const { repeatStart, repeatEnd, doubleBar, ...rest } = measure;
    let before: Measure = { ...rest, notes: [], ...(repeatStart ? { repeatStart } : {}) };
    let after: Measure = { ...createEmptyMeasure(), ...barSigns({ ...measure, repeatStart: undefined }) };
    for (const voice of [1, 2] as const) {
      const entries = onsets(chordGroups(voiceNotes(measure, voice)));
      if (entries.some(({ onset, group }) => onset < beat - BEAT_EPS && onset + groupBeats(group) > beat + BEAT_EPS)) return null;
      before = withVoiceNotes(before, voice, entries.filter(({ onset }) => onset < beat - BEAT_EPS).flatMap(({ group }) => group));
      after = withVoiceNotes(after, voice, entries.filter(({ onset }) => onset >= beat - BEAT_EPS).flatMap(({ group }) => group));
    }
    staves.push({ ...staff, measures: [...staff.measures.slice(0, index), before, after, ...staff.measures.slice(index + 1)] });
  }
  return { ...sheet, staves };
}

/** Swap a staff with its neighbour above (−1) or below (+1). */
export function moveStaff(sheet: Sheet, staffId: string, direction: -1 | 1): Sheet {
  const index = sheet.staves.findIndex(staff => staff.id === staffId);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= sheet.staves.length) return sheet;
  const staves = [...sheet.staves];
  [staves[index], staves[target]] = [staves[target], staves[index]];
  return { ...sheet, staves };
}

export interface StaffPatch {
  choirVoice?: ChoirVoice | null;
  clef?: Clef;
  name?: string;
  voice2ChoirVoice?: ChoirVoice | null;
  voice2Clef?: Clef;
}

/** Change a staff's roles, clefs or name; null or '' removes a role or the name. */
export function patchStaff(sheet: Sheet, staffId: string, patch: StaffPatch): Sheet {
  return {
    ...sheet,
    staves: sheet.staves.map(staff => {
      if (staff.id !== staffId) return staff;
      const next = { ...staff };
      if (patch.choirVoice !== undefined) {
        if (patch.choirVoice) next.choirVoice = patch.choirVoice;
        else delete next.choirVoice;
      }
      if (patch.voice2ChoirVoice !== undefined) {
        if (patch.voice2ChoirVoice) next.voice2ChoirVoice = patch.voice2ChoirVoice;
        else delete next.voice2ChoirVoice;
      }
      if (patch.clef) next.clef = patch.clef;
      if (patch.voice2Clef) next.voice2Clef = patch.voice2Clef;
      if (patch.name !== undefined) {
        const name = cleanName(patch.name);
        if (name) next.name = name;
        else delete next.name;
      }
      return next;
    }),
  };
}

// ─────────────────────────────────────────────── signs of whole bars

/** Change the signs of bar `index` in every staff (they hold for the whole score); false or 0 takes one away. */
export function setBarSigns(sheet: Sheet, index: number, patch: { [K in keyof BarSigns]: BarSigns[K] | false | 0 }): Sheet {
  return {
    ...sheet,
    staves: sheet.staves.map(staff => ({
      ...staff,
      measures: staff.measures.map((measure, at) => {
        if (at !== index) return measure;
        const { repeatStart: _start, repeatEnd: _end, ending: _ending, doubleBar: _double, ...rest } = measure;
        return { ...rest, ...barSigns({ ...measure, ...patch } as Measure) };
      }),
    })),
  };
}

/** Bar `index` with exactly these changes, in every staff. What to change them to is decided in bar-changes.ts. */
export function withBarChanges(sheet: Sheet, index: number, changes: BarChanges): Sheet {
  return {
    ...sheet,
    staves: sheet.staves.map(staff => ({
      ...staff,
      measures: staff.measures.map((measure, at) => {
        if (at !== index) return measure;
        const { keyChange: _key, timeChange: _time, tempoChange: _tempo, ...rest } = measure;
        return { ...rest, ...barChanges(changes as Measure) };
      }),
    })),
  };
}

/**
 * Put bars `from`…`to` under the bracket of an ending, or take it away when they all are
 * under it already. The 1st ending goes back to the start of the repeat, so it gets its repeat sign.
 */
export function toggleEnding(sheet: Sheet, from: number, to: number, ending: number): Sheet {
  const bars = sheet.staves[0]?.measures.slice(from, to + 1) ?? [];
  const off = bars.length > 0 && bars.every(bar => bar.ending === ending);
  let next = sheet;
  for (let index = from; index <= to; index++) next = setBarSigns(next, index, { ending: off ? 0 : ending });
  return !off && ending === 1 ? setBarSigns(next, to, { repeatEnd: true }) : next;
}
