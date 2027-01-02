import { describe, expect, test } from 'bun:test';
import { SONGS } from './fixtures/songs';
import { buildPlaybackTimeline, timelineSounds } from './playback-timeline';
import { pageTextToSheet, parsePageText } from './score-text';
import { decodeSheet } from './sheet-url';

function play(...systems: string[]) {
  const parsed = parsePageText(['title: Tune', 'time: 4/4', '', 'system 1', ...systems].join('\n'));
  if (!parsed.ok) throw new Error(parsed.error);
  return timelineSounds(buildPlaybackTimeline({ ...pageTextToSheet(parsed.page), tempo: 60 }));
}
const end = (sound: { time: number; duration: number }) => sound.time + sound.duration;

describe('the piano plays like a person', () => {
  test('a note is held into the next one, but the same key comes up first', () => {
    const [c, d, again] = play('S: C5:q D5:q D5:q E5:q');
    expect(end(c)).toBeGreaterThan(d.time);
    expect(end(d)).toBeLessThan(again.time);
    expect(again.time - end(d)).toBeLessThan(0.05);
  });

  test('a line of words ends with a breath and a softer note', () => {
    const sounds = play('S: C5:q D5:q E5:q F5:q | G5:q F5:q E5:q D5:q', 'lyrics S: one two three four, five six seven eight');
    expect(end(sounds[3])).toBeLessThan(sounds[4].time - 0.05);
    expect(sounds[3].velocity).toBeLessThan(sounds[2].velocity);
  });

  test('the first beat of a bar weighs more than another beat', () => {
    const timeline = buildPlaybackTimeline(decodeSheet(SONGS.csendes)!);
    const moved = { ...timeline, bars: timeline.bars.map(bar => ({ ...bar, offset: bar.offset + 1 })) };
    const first = timeline.notes.findIndex(note => note.beat === timeline.bars[1].start);
    expect(timelineSounds(timeline)[first].midi).toBe(timelineSounds(moved)[first].midi);
    expect(timelineSounds(timeline)[first].velocity).toBeGreaterThan(timelineSounds(moved)[first].velocity);
  });

  for (const [name, code] of Object.entries(SONGS)) {
    test(`${name}: the tune is on the beat and above the other voices, and every playing is the same`, () => {
      const sheet = decodeSheet(code)!;
      const timeline = buildPlaybackTimeline(sheet);
      const sounds = timelineSounds(timeline);
      expect(timelineSounds(timeline)).toEqual(sounds);
      const tune = sounds.filter(sound => sound.staffId === sheet.staves[0].id && sound.voice === 1);
      const others = sounds.filter(sound => !tune.includes(sound));
      const loud = (list: typeof sounds) => list.reduce((sum, sound) => sum + sound.velocity, 0) / list.length;
      expect(loud(tune)).toBeGreaterThan(loud(others) * 1.1);
      // Nobody is heard apart from the tune: a choir practises to this.
      const starts = new Set(tune.map(sound => sound.time));
      for (const sound of others) for (const start of starts) if (Math.abs(sound.time - start) < 0.05) expect(Math.abs(sound.time - start)).toBeLessThan(0.013);
    });
  }
});
