import { describe, expect, test } from 'bun:test';
import { SONGS } from './fixtures/songs';
import { createPlaybackMixer } from './playback-mixer';
import { buildPlaybackTimeline, createRoundScheduler } from './playback-timeline';
import { decodeSheet } from './sheet-url';

/** Just enough of Web Audio to see what was booked and what is left of it. */
function fakeAudio() {
  const sources: Array<{ start: number; stop: number; onended: (() => void) | null }> = [];
  const gains: Array<{ level: number }> = [];
  const context = {
    currentTime: 0,
    createGain() {
      const node = { level: 1, connect() {}, disconnect() {}, gain: {
        setValueAtTime(value: number) { node.level = value; },
        linearRampToValueAtTime(value: number) { node.level = value; },
        exponentialRampToValueAtTime(value: number) { node.level = value; },
        setTargetAtTime(value: number) { node.level = value; },
      } };
      gains.push(node);
      return node;
    },
    createBufferSource: () => source({ playbackRate: { value: 1 } }),
    createOscillator: () => source({ frequency: { value: 0 } }),
  };
  function source(extra: object) {
    const node = {
      ...extra, start: NaN, stop: NaN, onended: null as (() => void) | null, connect() {},
    };
    const record = { start: NaN, stop: NaN, onended: null as (() => void) | null };
    sources.push(record);
    return Object.assign(node, {
      start(at: number) { record.start = at; record.onended = node.onended; },
      stop(at: number) { record.stop = at; },
    });
  }
  const mixer = createPlaybackMixer(context as unknown as BaseAudioContext, () => {}, () => ({ buffer: {} as AudioBuffer, rate: 1 }));
  /** Sources that would still be heard after `time`. */
  const heardAfter = (time: number) => sources.filter(entry => entry.stop > time && entry.stop > entry.start).length;
  return { context, mixer, sources, master: gains[0], gains, heardAfter };
}

describe('playback mixer', () => {
  for (const [name, code] of Object.entries(SONGS)) {
    test(`${name}: stopping in the middle silences held notes, booked notes and clicks`, () => {
      const sheet = decodeSheet(code)!;
      const { context, mixer, master, heardAfter } = fakeAudio();
      const rounds = createRoundScheduler(buildPlaybackTimeline(sheet), sheet.timeSignature, 60 / sheet.tempo, 0, true);
      const due = rounds.book(6.5);
      for (const sound of due.sounds) mixer.note(sound.staffId, sound.midi, sound.at, sound.duration, sound.velocity);
      for (const click of due.clicks) mixer.click('metronome', click.at, click.accent);

      context.currentTime = 5;
      expect(heardAfter(5.05)).toBeGreaterThan(0);
      mixer.close();
      expect(heardAfter(5.05)).toBe(0);
      expect(master.level).toBe(0);
    });
  }

  test('nothing can be booked after closing', () => {
    const { mixer, sources } = fakeAudio();
    mixer.close();
    mixer.note('s', 60, 1, 1, 0.8);
    mixer.click('metronome', 1, true);
    expect(sources).toHaveLength(0);
  });

  test('a note that has ended is let go, and closing leaves it alone', () => {
    const { context, mixer, sources } = fakeAudio();
    mixer.note('s', 60, 0, 1, 0.8);
    const end = sources[0].stop;
    context.currentTime = 2;
    sources[0].onended?.();
    mixer.close();
    expect(sources[0].stop).toBe(end);
  });

  test('a level change reaches the channel, also for notes already booked', () => {
    const { mixer, gains } = fakeAudio();
    mixer.note('soprano', 72, 1, 1, 0.8);
    const channel = gains[2]; // master, the note's envelope, its channel
    mixer.setLevel('soprano', 0.25);
    expect(channel.level).toBe(0.25);
  });
});
