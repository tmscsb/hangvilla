import { describe, expect, test } from 'bun:test';
import { createNewSheet, type Note, type Sheet } from './music';
import { equalizeMeasureCounts, mergeStavesAsVoices } from './editor';
import {
  drawnClef,
  focusTargets,
  homeClef,
  partForRole,
  partGain,
  partIsFocused,
  scoreParts,
  staffHasVoice2,
  staffPartsLabel,
  unusedRoles,
} from './parts';

function satb(): Sheet {
  return equalizeMeasureCounts(createNewSheet('Test'));
}

/** S+A on one staff, T+B on another. */
function merged(): Sheet {
  let sheet = satb();
  sheet = mergeStavesAsVoices(sheet, sheet.staves[0].id, sheet.staves[1].id);
  sheet = mergeStavesAsVoices(sheet, sheet.staves[1].id, sheet.staves[2].id);
  return sheet;
}

describe('parts', () => {
  test('a plain SATB score has four one-voice parts', () => {
    const parts = scoreParts(satb());
    expect(parts.map(part => [part.role, part.voice, part.homeClef])).toEqual([
      ['soprano', 1, 'treble'],
      ['alto', 1, 'treble'],
      ['tenor', 1, 'bass'],
      ['bass', 1, 'bass'],
    ]);
  });

  test('a merged staff carries two parts, each with its own home clef', () => {
    const sheet = merged();
    const parts = scoreParts(sheet);
    expect(parts.map(part => [part.role, part.staffIndex, part.voice, part.homeClef])).toEqual([
      ['soprano', 0, 1, 'treble'],
      ['alto', 0, 2, 'treble'],
      ['tenor', 1, 1, 'bass'],
      ['bass', 1, 2, 'bass'],
    ]);
  });

  test('both voices of a merged staff are drawn in the staff clef', () => {
    const sopranoAlto = { ...merged().staves[0], clef: 'treble8' as const };
    expect(drawnClef(sopranoAlto)).toBe('treble8');
    expect(homeClef(sopranoAlto, 2)).toBe('treble');
  });

  test('voice-2 presence: merged role, stored clef, or voice-2 notes', () => {
    const sheet = satb();
    const staff = sheet.staves[0];
    expect(staffHasVoice2(staff)).toBe(false);
    expect(staffHasVoice2({ ...staff, voice2ChoirVoice: 'alto' })).toBe(true);
    expect(staffHasVoice2({ ...staff, voice2Clef: 'bass' })).toBe(true);
    const v2: Note = { id: 'x', noteName: 'C', accidental: '', octave: 4, duration: '4', dotted: false, isRest: false, voice: 2 };
    expect(staffHasVoice2({ ...staff, measures: [{ id: 'm', notes: [v2] }] })).toBe(true);
  });

  test('partForRole finds the lower voice of a merged staff', () => {
    const sheet = merged();
    expect(partForRole(sheet, 'alto')).toMatchObject({ staffIndex: 0, voice: 2 });
    expect(partForRole(sheet, 'tenor')).toMatchObject({ staffIndex: 1, voice: 1 });
  });

  test('focus by role picks one voice of a merged staff', () => {
    const sheet = merged();
    const sa = sheet.staves[0].id;
    expect(partIsFocused(sheet, 'alto', sa, 2)).toBe(true);
    expect(partIsFocused(sheet, 'alto', sa, 1)).toBe(false);
    expect(partIsFocused(sheet, { staffId: sa }, sa, 1)).toBe(true);
    expect(partIsFocused(sheet, 'all', sa, 1)).toBe(true);
    expect(partGain(sheet, 'alto', 'mute', sa, 1)).toBe(0);
    expect(partGain(sheet, 'alto', 'soft', sa, 1)).toBeCloseTo(0.32);
    expect(partGain(sheet, 'alto', 'mute', sa, 2)).toBe(1);
  });

  test('focus targets: one per role, one per unnamed staff', () => {
    const sheet = merged();
    expect(focusTargets(sheet).map(target => target.key)).toEqual(['soprano', 'alto', 'tenor', 'bass']);
    const unnamed: Sheet = { ...sheet, staves: [{ ...sheet.staves[0], choirVoice: undefined, voice2ChoirVoice: undefined }] };
    expect(focusTargets(unnamed)).toHaveLength(1);
    expect(focusTargets(unnamed)[0].focus).toEqual({ staffId: sheet.staves[0].id });
  });

  test('labels and unused roles', () => {
    const sheet = merged();
    expect(staffPartsLabel(sheet.staves[0], 0)).toBe('Soprano / Alto');
    expect(staffPartsLabel(sheet.staves[0], 0, true)).toBe('SA');
    expect(unusedRoles({ staves: [sheet.staves[0]] }, ['soprano', 'alto', 'tenor', 'bass'])).toEqual(['tenor', 'bass']);
  });
});
