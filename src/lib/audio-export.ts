/**
 * Audio export: the score as MP3 files that sound like the app's playback, one for
 * everyone and one per voice to practise with (that voice loud, the others soft or muted).
 *
 * Each voice is rendered once (Tone.js offline, same piano as playback), then the mixes
 * are sums of those stems, so five files cost four renders, not twenty.
 */
import type { Sheet } from './music';
import { focusTargets, othersGain, partIsFocused, type OthersLevel, type PlaybackFocus } from './parts';
import { buildPlaybackTimeline, timelineSounds } from './playback-timeline';
import type { SoundEvent } from './audio';

export const AUDIO_SAMPLE_RATE = 44100;
/** Silence after the last note, so it rings out. */
const TAIL_SEC = 2.5;

export interface AudioMix {
  key: string;
  label: string;
  focus: PlaybackFocus;
}

export interface AudioFile {
  key: string;
  label: string;
  name: string;
  blob: Blob;
}

/** The files on offer: everyone, then one per voice. */
export function audioMixes(sheet: Pick<Sheet, 'staves'>): AudioMix[] {
  return [
    { key: 'all', label: 'Everyone', focus: 'all' },
    ...focusTargets(sheet).map(target => ({ key: target.key, label: target.label, focus: target.focus })),
  ];
}

/** The score's notes as sounds, split into one group (stem) per voice. */
export function voiceStems(sheet: Sheet, tempoFactor = 1): { stems: Map<string, SoundEvent[]>; seconds: number } {
  const timeline = buildPlaybackTimeline(sheet);
  const secPerBeat = 60 / (sheet.tempo * tempoFactor);
  const mixes = audioMixes(sheet).filter(mix => mix.key !== 'all');
  const stems = new Map<string, SoundEvent[]>();
  for (const sound of timelineSounds(timeline, sheet.timeSignature, secPerBeat)) {
    const key = mixes.find(mix => partIsFocused(sheet, mix.focus, sound.staffId, sound.voice))?.key ?? 'other';
    const { staffId: _staffId, voice: _voice, ...event } = sound;
    stems.set(key, [...(stems.get(key) ?? []), event]);
  }
  return { stems, seconds: timeline.totalBeats * secPerBeat + TAIL_SEC };
}

/** How loud each stem is in a mix, as in playback's practice mode. */
export function stemGains(mix: AudioMix, others: OthersLevel, stemKeys: string[]): Map<string, number> {
  return new Map(stemKeys.map(key => [key, mix.key === 'all' || key === mix.key ? 1 : othersGain(others)]));
}

/** Sum stems with gains and scale the result to a peak of 0.95. */
export function mixStems(stems: Map<string, Float32Array>, gains: Map<string, number>): Float32Array {
  const length = Math.max(0, ...[...stems.values()].map(stem => stem.length));
  const out = new Float32Array(length);
  for (const [key, stem] of stems) {
    const gain = gains.get(key) ?? 0;
    if (!gain) continue;
    for (let index = 0; index < stem.length; index++) out[index] += stem[index] * gain;
  }
  let peak = 0;
  for (const sample of out) peak = Math.max(peak, Math.abs(sample));
  if (peak > 0) {
    const scale = 0.95 / peak;
    for (let index = 0; index < out.length; index++) out[index] *= scale;
  }
  return out;
}

/** Mono samples (−1…1) as an MP3 (128 kbit/s). */
export async function encodeMp3(samples: Float32Array, sampleRate = AUDIO_SAMPLE_RATE): Promise<Blob> {
  const { Mp3Encoder } = await import('@breezystack/lamejs');
  const encoder = new Mp3Encoder(1, sampleRate, 128);
  const chunks: Uint8Array[] = [];
  const block = 1152 * 10;
  const pcm = new Int16Array(block);
  for (let start = 0; start < samples.length; start += block) {
    const end = Math.min(samples.length, start + block);
    for (let index = start; index < end; index++) {
      const sample = Math.max(-1, Math.min(1, samples[index]));
      pcm[index - start] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
    }
    const encoded = encoder.encodeBuffer(pcm.subarray(0, end - start));
    if (encoded.length) chunks.push(encoded);
  }
  const tail = encoder.flush();
  if (tail.length) chunks.push(tail);
  return new Blob(chunks as BlobPart[], { type: 'audio/mpeg' });
}

/**
 * Render the chosen mixes as MP3 files. `render` turns a stem's sounds into samples
 * (the playback piano in the app; something simpler in tests).
 */
export async function exportAudio(
  sheet: Sheet,
  options: {
    mixes: string[];
    others: OthersLevel;
    tempoFactor?: number;
    baseName: string;
    render: (events: SoundEvent[], seconds: number) => Promise<Float32Array>;
    onProgress?: (text: string) => void;
  },
): Promise<AudioFile[]> {
  const factor = options.tempoFactor ?? 1;
  const { stems, seconds } = voiceStems(sheet, factor);
  const labels = new Map(audioMixes(sheet).map(mix => [mix.key, mix.label]));
  const rendered = new Map<string, Float32Array>();
  for (const [key, events] of stems) {
    options.onProgress?.(`Playing ${labels.get(key) ?? 'the other parts'}…`);
    rendered.set(key, await options.render(events, seconds));
  }
  const files: AudioFile[] = [];
  for (const mix of audioMixes(sheet).filter(candidate => options.mixes.includes(candidate.key))) {
    options.onProgress?.(`Making ${mix.label}.mp3…`);
    const samples = mixStems(rendered, stemGains(mix, options.others, [...rendered.keys()]));
    const suffix = mix.key === 'all' ? 'everyone' : mix.label.toLowerCase().replace(/\s+/g, '-');
    // A slower (or faster) practice file says so in its name.
    const speed = factor !== 1 ? `-${Math.round(factor * 100)}pct` : '';
    files.push({ key: mix.key, label: mix.label, name: `${options.baseName}-${suffix}${speed}.mp3`, blob: await encodeMp3(samples) });
  }
  return files;
}
