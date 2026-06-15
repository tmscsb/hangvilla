// Rhythm extraction: dots, beams/flags, duration assignment.
// Port of oemer/rhythm_extraction.py to TypeScript.
import type { ExtractedStaff, NoteHead, NoteGroup } from './types';
import { NoteType } from './types';
import { staffLineYAt } from './staffline';

export function extractRhythm(
  symbolsPred: Uint8Array,
  stemsRestsPred: Uint8Array,
  clefsKeysPred: Uint8Array,
  notes: NoteHead[],
  groups: NoteGroup[],
  staffs: ExtractedStaff[],
  width: number,
  height: number,
): void {
  for (const staff of staffs) {
    const staffNotes = notes.filter((n) => n.track === staff.track && n.group === staff.group);
    const staffGroups = groups.filter((g) => g.noteIds.some((id) => staffNotes.find((n) => n.id === id)));

    // Parse dots
    parseDots(symbolsPred, stemsRestsPred, clefsKeysPred, staffNotes, staff, width, height);

    // Parse beams
    parseBeams(symbolsPred, stemsRestsPred, staffNotes, staffGroups, staff, width, height);
  }
}

function parseDots(
  symbols: Uint8Array,
  stemsRests: Uint8Array,
  clefsKeys: Uint8Array,
  notes: NoteHead[],
  staff: ExtractedStaff,
  width: number,
  height: number,
): void {
  const spacing = staff.unitSize;

  // Build no-stem symbol map for dot detection.
  const noStem = new Uint8Array(symbols.length);
  for (let i = 0; i < symbols.length; i++) {
    noStem[i] = symbols[i] && !stemsRests[i] && !clefsKeys[i] ? 1 : 0;
  }

  for (const note of notes) {
    if (note.invalid) continue;

    const x1 = Math.round(note.bbox[2] + 1);
    const x2 = Math.round(note.bbox[2] + spacing);
    const y1 = Math.round(note.centerY - spacing * 0.4);
    const y2 = Math.round(note.centerY + spacing * 0.4);

    let dotPixels = 0;
    let totalPixels = 0;
    for (let y = Math.max(0, y1); y <= Math.min(height - 1, y2); y++) {
      for (let x = Math.max(0, x1); x <= Math.min(width - 1, x2); x++) {
        totalPixels++;
        if (noStem[y * width + x]) dotPixels++;
      }
    }

    const minDots = Math.round(spacing * spacing * 0.08);
    const maxDots = Math.round(spacing * spacing * 0.25);
    note.hasDot = dotPixels >= minDots && dotPixels <= maxDots;
  }
}

function parseBeams(
  symbols: Uint8Array,
  stemsRests: Uint8Array,
  notes: NoteHead[],
  groups: NoteGroup[],
  staff: ExtractedStaff,
  width: number,
  height: number,
): void {
  const spacing = staff.unitSize;

  // Build beam candidate map (symbols minus known elements)
  const beamMap = new Uint8Array(symbols.length);
  for (let i = 0; i < symbols.length; i++) {
    beamMap[i] = symbols[i] && !stemsRests[i] ? 1 : 0;
  }

  for (const group of groups) {
    const groupNotes = notes.filter((n) => group.noteIds.includes(n.id));
    const allHollow = groupNotes.every((n) => n.label === NoteType.HALF || n.label === NoteType.WHOLE);
    if (!groupNotes.length || allHollow) continue;

    if (!group.hasStem) {
      for (const note of groupNotes) {
        if (note.forceLabel === null) {
          note.forceLabel = NoteType.WHOLE;
        }
      }
      continue;
    }

    const stemX = group.stemUp !== null
      ? (group.stemUp ? group.bbox[2] : group.bbox[0])
      : (group.bbox[0] + group.bbox[2]) / 2;

    const searchY1 = group.stemUp !== null && group.stemUp
      ? Math.max(0, Math.round(staff.yUpper - spacing * 2.5))
      : Math.round(group.bbox[3] + spacing * 0.2);

    const searchY2 = group.stemUp !== null && !group.stemUp
      ? Math.min(height - 1, Math.round(staff.yLower + spacing * 2.5))
      : Math.round(group.bbox[1] - spacing * 0.2);

    let beamCount = 0;
    const scanX1 = Math.max(0, Math.round(stemX - spacing * 0.5));
    const scanX2 = Math.min(width - 1, Math.round(stemX + spacing * 0.5));

    for (let y = Math.round(searchY1); y <= Math.round(searchY2); y++) {
      if (y < 0 || y >= height) continue;
      let runLength = 0;
      for (let x = scanX1; x <= scanX2; x++) {
        if (beamMap[y * width + x]) runLength++;
        else runLength = 0;
      }
      if (runLength >= Math.max(3, spacing * 0.8)) beamCount++;
    }

    for (const note of groupNotes) {
      if (note.forceLabel !== null) continue;

      if (beamCount >= 2) {
        note.label = NoteType.SIXTEENTH;
      } else if (beamCount >= 1) {
        note.label = NoteType.EIGHTH;
      } else {
        note.label = NoteType.QUARTER;
      }
    }

    if (group.allSameType && group.noteIds.length > 1) {
      const allSolid = groupNotes.every((n) => n.label === NoteType.QUARTER || n.label === NoteType.EIGHTH || n.label === NoteType.SIXTEENTH);
      if (!allSolid) {
        for (const note of groupNotes) note.label = NoteType.HALF;
      }
    }
  }
}
