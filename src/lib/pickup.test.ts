import { describe, expect, test } from 'bun:test';
import { createNewSheet, genId, measureCapacity, pickupBeats, type Duration, type Note, type Sheet } from './music';
import { buildPlaybackTimeline } from './playback-timeline';
import { buildScoreMusicXml } from './musicxml';
import { decodeSheet, encodeSheet } from './sheet-url';
import { importScore } from './interchange';
import { pushReflow } from './editor';

const note = (noteName: Note['noteName'], duration: Duration = '4', dotted = false): Note =>
  ({ id: genId(), noteName, accidental: '', octave: 4, duration, dotted, isRest: false });

/** One staff: a quarter-note upbeat, then a full 4/4 bar. */
function upbeatSheet(pickup?: number): Sheet {
  const sheet = createNewSheet('Upbeat');
  const staff = { ...sheet.staves[0], measures: [
    { id: genId(), notes: [note('A')] },
    { id: genId(), notes: [note('D', '2'), note('E'), note('F')] },
  ] };
  return { ...sheet, timeSignature: [4, 4], staves: [staff], ...(pickup ? { pickup } : {}) };
}

describe('pickup bar', () => {
  test('only a shorter first bar counts', () => {
    expect(pickupBeats(upbeatSheet(1))).toBe(1);
    expect(pickupBeats(upbeatSheet(4))).toBe(0);
    expect(measureCapacity(upbeatSheet(1), 0)).toBe(1);
    expect(measureCapacity(upbeatSheet(1), 1)).toBe(4);
  });

  test('plays straight into bar 1, with the downbeat accented', () => {
    const timeline = buildPlaybackTimeline(upbeatSheet(1));
    expect(timeline.notes.map(n => n.beat)).toEqual([0, 1, 3, 4]);
    expect(timeline.totalBeats).toBe(5);
    expect(timeline.bars[0].offset).toBe(3);
    // Without a pickup the upbeat is followed by three beats of silence.
    expect(buildPlaybackTimeline(upbeatSheet()).notes.map(n => n.beat)).toEqual([0, 4, 6, 7]);
  });

  test('is drawn as bar 0, incomplete and not padded with rests', () => {
    const { xml } = buildScoreMusicXml(upbeatSheet(1));
    expect(xml).toContain('<measure number="0" implicit="yes">');
    expect(xml).toContain('<measure number="1">');
    const first = xml.slice(xml.indexOf('<measure number="0"'), xml.indexOf('</measure>'));
    expect(first).not.toContain('<rest');
  });

  test('survives a share link', () => {
    expect(decodeSheet(encodeSheet(upbeatSheet(1)))?.pickup).toBe(1);
    expect(decodeSheet(encodeSheet(upbeatSheet()))?.pickup).toBeUndefined();
  });

  test('is recognised when importing a score with a short first bar', () => {
    const result = importScore(JSON.stringify(upbeatSheet()));
    expect(result.ok && result.sheet.pickup).toBe(1);
  });

  test('notes beyond the pickup move on into bar 1', () => {
    const sheet = upbeatSheet(1);
    const measures = [{ id: genId(), notes: [note('A'), note('B')] }, ...sheet.staves[0].measures.slice(1)];
    const next = pushReflow(measures, 0, 1, index => measureCapacity(sheet, index))!;
    expect(next[0].notes.map(n => n.noteName)).toEqual(['A']);
    expect(next[1].notes[0].noteName).toBe('B');
  });
});
