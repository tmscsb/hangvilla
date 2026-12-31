import { describe, expect, test } from 'bun:test';
import { createNewSheet, type Sheet } from './music';
import { equalizeMeasureCounts, insertGroup, mergeStavesAsVoices, type GroupTemplate, type Pitch } from './editor';
import { buildScoreMusicXml } from './musicxml';
import {
  buildLayout,
  caretFor,
  ledgerYs,
  barNear,
  measureAt,
  noteAt,
  pitchAt,
  profileSettings,
  stepAt,
  yForStep,
  type Box,
  type DrawnMeasure,
} from './engraving';

const pitch = (name: Pitch['name'], octave: number): Pitch => ({ name, accidental: '', octave });
const q = (pitches: Pitch[], extra: Partial<GroupTemplate> = {}): GroupTemplate => ({ duration: '4', dotted: false, isRest: false, pitches, ...extra });

function add(sheet: Sheet, staffIndex: number, template: GroupTemplate, voice: 1 | 2 = 1): Sheet {
  const result = insertGroup(sheet, { staffId: sheet.staves[staffIndex].id, voice, measureIndex: 0, template });
  if (!result) throw new Error('insert failed');
  return result.sheet;
}

const box = (left: number, top: number, width = 10, height = 8): Box => ({ left, top, width, height });

/** A fake drawn measure: staff lines from y=100 to y=140 (spacing 10). */
function drawnMeasure(staffIndex: number, events: DrawnMeasure['events'], topLine = 100): DrawnMeasure {
  return { staffIndex, measureIndex: 0, left: 0, width: 300, topLine, spacing: 10, beginWidth: 40, events };
}

describe('engraving profiles', () => {
  test('no profile guesses beams (the MusicXML has them) and every one wraps systems', () => {
    for (const profile of ['screen', 'preview', 'page'] as const) {
      const { options, rules } = profileSettings(profile);
      expect(options.autoBeam).toBe(false);
      expect(rules.RenderSingleHorizontalStaffline).toBe(false);
    }
  });

  test('only pages draw titles; without a paper size they are endless', () => {
    expect(profileSettings('page', { paper: 'a4' }).options).toMatchObject({ drawTitle: true, pageFormat: 'A4_P' });
    expect(profileSettings('page').options).toMatchObject({ pageFormat: 'Endless' });
    expect(profileSettings('screen').options).toMatchObject({ drawTitle: false, drawPartNames: true });
    expect(profileSettings('preview').options).toMatchObject({ drawPartNames: false });
  });
});

describe('layout from drawn events', () => {
  test('pairs events with written groups in order: voice 1, then voice 2, padding included', () => {
    let sheet = equalizeMeasureCounts(createNewSheet('T'));
    sheet = add(sheet, 0, q([pitch('G', 4)], { duration: '2' }));
    sheet = add(sheet, 1, q([pitch('C', 4)], { duration: '1' }));
    sheet = mergeStavesAsVoices(sheet, sheet.staves[0].id, sheet.staves[1].id);
    const { groups } = buildScoreMusicXml(sheet);
    // Staff 0, bar 1: G half, padding half rest, then voice 2 C whole.
    expect(groups[0][0].map(g => [g.voice, g.padding, g.noteIds.length])).toEqual([[1, false, 1], [1, true, 0], [2, false, 1]]);
    const layout = buildLayout(
      [drawnMeasure(0, [{ box: box(60, 110), heads: [box(60, 110)] }, { box: box(150, 115), heads: [] }, { box: box(60, 140), heads: [box(60, 140)] }])],
      groups,
      sheet.staves.map(s => s.id),
    );
    const [g, c] = layout.notes;
    expect(layout.notes).toHaveLength(2);
    expect(g).toMatchObject({ voice: 1, cy: 114 });
    expect(c).toMatchObject({ voice: 2, cy: 144 });
    expect(sheet.staves[0].measures[0].notes.find(n => n.id === c.noteId)?.noteName).toBe('C');
  });

  test('chord heads are matched lowest first to ascending pitches', () => {
    let sheet = equalizeMeasureCounts(createNewSheet('T'));
    sheet = add(sheet, 0, q([pitch('G', 4), pitch('C', 4), pitch('E', 4)]));
    const { groups } = buildScoreMusicXml(sheet);
    const heads = [box(60, 120), box(60, 140), box(60, 130)]; // DOM order is arbitrary
    const layout = buildLayout([drawnMeasure(0, [{ box: box(60, 120, 10, 30), heads }])], groups, sheet.staves.map(s => s.id));
    const byId = new Map(sheet.staves[0].measures[0].notes.map(n => [n.id, n.noteName]));
    expect(layout.notes.map(n => [byId.get(n.noteId), n.box.top])).toEqual([['C', 140], ['E', 130], ['G', 120]]);
  });

  test('hit regions of stacked staves do not overlap', () => {
    const sheet = equalizeMeasureCounts(createNewSheet('T'));
    const { groups } = buildScoreMusicXml(sheet);
    const layout = buildLayout([drawnMeasure(0, [], 100), drawnMeasure(1, [], 200)], groups, sheet.staves.map(s => s.id));
    const [upper, lower] = layout.measures;
    expect(upper.hitBottom).toBe(170);
    expect(lower.hitTop).toBe(170);
    expect(measureAt(layout, 50, 165)?.staffIndex).toBe(0);
    expect(measureAt(layout, 50, 175)?.staffIndex).toBe(1);
    expect(measureAt(layout, 400, 120)).toBeNull();
  });

  test('a finger in a line always means one of its bars', () => {
    const sheet = equalizeMeasureCounts(createNewSheet('T'));
    const { groups } = buildScoreMusicXml(sheet);
    const second = { ...drawnMeasure(0, [], 100), measureIndex: 1, left: 1000 };
    const layout = buildLayout([drawnMeasure(0, [], 100), second, drawnMeasure(1, [], 300)], groups, sheet.staves.map(s => s.id));
    const { left, width, spacing } = layout.measures[0];
    const at = (x: number, y: number) => { const geo = barNear(layout, x, y, 12); return geo && [geo.staffIndex, geo.measureIndex]; };
    expect(at(left + width / 2, 100 + spacing * 9)).toEqual([0, 0]); // on the words under the staff
    expect(at(left - 30, 110)).toEqual([0, 0]); // on the voice name
    expect(at(5000, 110)).toEqual([0, 1]); // past the last bar
    expect(at(left + width / 2, 290)).toEqual([1, 0]);
    expect(at(left, 100 - spacing * 13)).toBeNull(); // the title
  });
});

describe('queries', () => {
  const base = equalizeMeasureCounts(createNewSheet('T'));
  // Tenor staff set to treble 8vb, to show the drawn clef (not the role) decides pitch.
  const sheet: Sheet = { ...base, staves: base.staves.map((staff, index) => index === 2 ? { ...staff, clef: 'treble8' as const } : staff) };
  const layout = buildLayout([drawnMeasure(0, []), drawnMeasure(2, [], 300)], buildScoreMusicXml(sheet).groups, sheet.staves.map(s => s.id));
  const treble = layout.measures[0];
  const tenor = layout.measures[1];

  test('staff steps and y positions round-trip', () => {
    expect(stepAt(treble, 140)).toBe(0);
    expect(stepAt(treble, 100)).toBe(8);
    expect(yForStep(treble, 4)).toBe(120);
    expect(ledgerYs(treble, -3)).toEqual([150]);
    expect(ledgerYs(treble, 12)).toEqual([90, 80]);
  });

  test('pitch at a position uses the drawn clef', () => {
    expect(pitchAt(sheet, treble, 140)).toMatchObject({ label: 'E4', midi: 64 });
    // Tenor staff is drawn in treble 8vb: same position sounds an octave lower.
    expect(pitchAt(sheet, tenor, 340)).toMatchObject({ label: 'E3', midi: 52 });
  });

  test('noteAt respects the radius', () => {
    const withNote = { ...layout, notes: [{ noteId: 'n', staffIndex: 0, measureIndex: 0, voice: 1 as const, isRest: false, cx: 65, cy: 124, box: box(60, 120) }] };
    expect(noteAt(withNote, 75, 124, 11)?.noteId).toBe('n');
    expect(noteAt(withNote, 90, 124, 11)).toBeNull();
  });

  test('caret sits after the given notes, or at the start of the measure', () => {
    expect(caretFor(layout, { staffIndex: 0, measureIndex: 0, afterNoteIds: [] })?.x).toBe(50);
    const withNote = { ...layout, notes: [{ noteId: 'n', staffIndex: 0, measureIndex: 0, voice: 1 as const, isRest: false, cx: 65, cy: 124, box: box(60, 120) }] };
    expect(caretFor(withNote, { staffIndex: 0, measureIndex: 0, afterNoteIds: ['n'] })?.x).toBe(79);
    expect(caretFor(layout, { staffIndex: 5, measureIndex: 0, afterNoteIds: [] })).toBeNull();
  });
});
