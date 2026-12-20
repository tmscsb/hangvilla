import { describe, expect, test } from 'bun:test';
import { audioMixes, encodeMp3, exportAudio, mixStems, stemGains, voiceStems } from './audio-export';
import { pageTextToSheet, parsePageText } from './score-text';
import type { SoundEvent } from './audio';

function satb() {
  const parsed = parsePageText([
    'title: Test', 'time: 2/4', '',
    'system 1',
    'S: C5:q D5:q | E5:h', 'A: A4:q B4:q | C5:h', 'T: E4:q F4:q | G4:h', 'B: A2:q G2:q | C3:h',
  ].join('\n'));
  if (!parsed.ok) throw new Error(parsed.error);
  return pageTextToSheet(parsed.page);
}

/** A stand-in for the piano: a sine burst per note, so tests need no audio context. */
async function sine(events: SoundEvent[], seconds: number): Promise<Float32Array> {
  const rate = 8000;
  const out = new Float32Array(Math.ceil(seconds * rate));
  for (const event of events) {
    const frequency = 440 * 2 ** ((event.midi - 69) / 12);
    const start = Math.floor(event.time * rate);
    for (let index = 0; index < event.duration * rate && start + index < out.length; index++) {
      out[start + index] += Math.sin((2 * Math.PI * frequency * index) / rate) * event.velocity * 0.2;
    }
  }
  return out;
}

describe('audio export', () => {
  test('one file for everyone and one per voice', () => {
    expect(audioMixes(satb()).map(mix => mix.label)).toEqual(['Everyone', 'Soprano', 'Alto', 'Tenor', 'Bass']);
  });

  test('every note goes to its voice, timed by the tempo', () => {
    const sheet = { ...satb(), tempo: 120 };
    const { stems, seconds } = voiceStems(sheet);
    expect([...stems.keys()].sort()).toEqual(['alto', 'bass', 'soprano', 'tenor']);
    expect(stems.get('soprano')!.map(event => event.time)).toEqual([0, 0.5, 1]);
    expect(seconds).toBeCloseTo(2 + 2.5);
    expect(voiceStems(sheet, 0.5).stems.get('soprano')![1].time).toBe(1); // half speed
  });

  test('a practice mix keeps its voice loud and the others soft or silent', () => {
    const mix = audioMixes(satb()).find(candidate => candidate.key === 'alto')!;
    expect(stemGains(mix, 'soft', ['soprano', 'alto']).get('soprano')).toBeCloseTo(0.32);
    expect(stemGains(mix, 'mute', ['soprano', 'alto']).get('soprano')).toBe(0);
    expect(stemGains(mix, 'mute', ['soprano', 'alto']).get('alto')).toBe(1);
    const mixed = mixStems(new Map([['a', new Float32Array([0.5, -2])], ['b', new Float32Array([1])]]), new Map([['a', 1], ['b', 0]]));
    expect(Math.max(...mixed.map(Math.abs))).toBeCloseTo(0.95); // normalised
  });

  test('makes playable MP3 files', async () => {
    const blob = await encodeMp3(new Float32Array(44100).map((_, index) => Math.sin(index / 10) * 0.5));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect(blob.type).toBe('audio/mpeg');
    expect(bytes[0]).toBe(0xff); // MP3 frame sync
    expect(bytes[1] & 0xe0).toBe(0xe0);

    const files = await exportAudio(satb(), { mixes: ['all', 'bass'], others: 'soft', baseName: 'test', render: sine });
    expect(files.map(file => file.name)).toEqual(['test-everyone.mp3', 'test-bass.mp3']);
    expect(files.every(file => file.blob.size > 1000)).toBe(true);
  });

  test('at the practice speed: slower audio, said in the file name', async () => {
    const lengths: number[] = [];
    const render = (events: SoundEvent[], seconds: number) => {
      lengths.push(seconds);
      return sine(events, seconds);
    };
    await exportAudio({ ...satb(), tempo: 120 }, { mixes: ['all'], others: 'soft', baseName: 'test', render });
    const slow = await exportAudio({ ...satb(), tempo: 120 }, { mixes: ['soprano'], others: 'soft', tempoFactor: 0.7, baseName: 'test', render });
    expect(slow.map(file => file.name)).toEqual(['test-soprano-70pct.mp3']);
    expect(lengths.at(-1)! - 2.5).toBeCloseTo((lengths[0] - 2.5) / 0.7); // the notes take 1/0.7 as long
  });
});
