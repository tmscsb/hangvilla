/**
 * What is selected: one note, a run of notes in one part, or a block of bars over one or
 * more staves. Read from the cursor (entry.ts), which holds the two ends.
 */
import { chordGroups, groupOf, locateNote, measureCount, voiceNotes, voiceTimeline } from './editor';
import type { Cursor } from './entry';
import type { SelectedPart } from './expression';
import type { Sheet } from './music';

type Selected = { sheet: Sheet; cursor: Cursor };

/** A block of selected bars: first and last bar, first and last staff (all inclusive). */
export interface BarBlock {
  from: number;
  to: number;
  topStaff: number;
  bottomStaff: number;
}

/** The selected bars, or null when bars are not what is selected. */
export function selectedBars({ sheet, cursor }: Selected): BarBlock | null {
  if (!cursor.measureSelected) return null;
  const staff = sheet.staves.findIndex(candidate => candidate.id === cursor.staffId);
  if (staff < 0) return null;
  const other = cursor.barRangeEnd ? sheet.staves.findIndex(candidate => candidate.id === cursor.barRangeEnd!.staffId) : -1;
  const otherStaff = other < 0 ? staff : other;
  const last = measureCount(sheet) - 1;
  const otherBar = Math.min(last, cursor.barRangeEnd?.measureIndex ?? cursor.measureIndex);
  return {
    from: Math.min(cursor.measureIndex, otherBar),
    to: Math.max(cursor.measureIndex, otherBar),
    topStaff: Math.min(staff, otherStaff),
    bottomStaff: Math.max(staff, otherStaff),
  };
}

/** The chord groups of a run of notes selected in one part (two or more), or null. */
export function selectedRun({ sheet, cursor }: Selected): SelectedPart | null {
  if (!cursor.selectedNoteId || !cursor.rangeEndNoteId) return null;
  const from = locateNote(sheet, cursor.selectedNoteId);
  const to = locateNote(sheet, cursor.rangeEndNoteId);
  if (!from || !to || from.staff.id !== to.staff.id || from.voice !== to.voice) return null;
  const groups = voiceTimeline(from.staff, from.voice).map(entry => entry.group);
  const place = (id: string) => groups.findIndex(group => group.some(note => note.id === id));
  const [a, b] = [place(from.note.id), place(to.note.id)];
  if (a === b) return null;
  return { staffId: from.staff.id, voice: from.voice, groups: groups.slice(Math.min(a, b), Math.max(a, b) + 1) };
}

/**
 * Every part of the selection with its chords: what a mark or a dynamic is put on. With
 * nothing selected it is the note just entered.
 */
export function selectedParts(state: Selected): SelectedPart[] {
  const { sheet, cursor } = state;
  const bars = selectedBars(state);
  if (bars) {
    return sheet.staves.slice(bars.topStaff, bars.bottomStaff + 1).flatMap(staff => ([1, 2] as const).map(voice => ({
      staffId: staff.id,
      voice,
      groups: staff.measures.slice(bars.from, bars.to + 1).flatMap(measure => chordGroups(voiceNotes(measure, voice))),
    }))).filter(part => part.groups.length);
  }
  const run = selectedRun(state);
  if (run) return [run];
  const location = locateNote(sheet, cursor.selectedNoteId) ?? locateNote(sheet, cursor.lastInputNoteId);
  return location ? [{ staffId: location.staff.id, voice: location.voice, groups: [groupOf(location.measure, location.note.id)] }] : [];
}
