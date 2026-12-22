import * as Tone from 'tone';
import { createPlaybackMixer, type PianoSample, type PlaybackMixer } from '$lib/playback-mixer';

let sampler: Tone.Sampler | null = null;
let loadPromise: Promise<void> | null = null;
let buffersPromise: Promise<Record<string, Tone.ToneAudioBuffer>> | null = null;

const SAMPLE_FILES: Record<string, string> = {
  A0: 'A0.mp3',
  C1: 'C1.mp3', 'D#1': 'Ds1.mp3', 'F#1': 'Fs1.mp3', A1: 'A1.mp3',
  C2: 'C2.mp3', 'D#2': 'Ds2.mp3', 'F#2': 'Fs2.mp3', A2: 'A2.mp3',
  C3: 'C3.mp3', 'D#3': 'Ds3.mp3', 'F#3': 'Fs3.mp3', A3: 'A3.mp3',
  C4: 'C4.mp3', 'D#4': 'Ds4.mp3', 'F#4': 'Fs4.mp3', A4: 'A4.mp3',
  C5: 'C5.mp3', 'D#5': 'Ds5.mp3', 'F#5': 'Fs5.mp3', A5: 'A5.mp3',
  C6: 'C6.mp3', 'D#6': 'Ds6.mp3', 'F#6': 'Fs6.mp3', A6: 'A6.mp3',
  C7: 'C7.mp3', 'D#7': 'Ds7.mp3', 'F#7': 'Fs7.mp3', A7: 'A7.mp3',
};

/** The piano samples, downloaded once and shared by live playback and audio export. */
function loadBuffers(): Promise<Record<string, Tone.ToneAudioBuffer>> {
  buffersPromise ??= new Promise((resolve, reject) => {
    const buffers: Tone.ToneAudioBuffers = new Tone.ToneAudioBuffers({
      urls: SAMPLE_FILES,
      baseUrl: 'https://tonejs.github.io/audio/salamander/',
      onload: () => resolve(Object.fromEntries(Object.keys(SAMPLE_FILES).map(note => [note, buffers.get(note)]))),
      onerror: reject,
    });
  });
  return buffersPromise;
}

function initSampler(): Promise<void> {
  loadPromise ??= loadBuffers().then(urls => {
    sampler = new Tone.Sampler({ urls }).toDestination();
  }).catch(error => {
    // Forget the failed download, so the next try starts a new one.
    loadPromise = null;
    buffersPromise = null;
    throw error;
  });
  return loadPromise;
}

// Kick off loading immediately so samples are ready before first interaction
void initSampler().catch(() => {});

function midiToNote(midi: number): string {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  return `${names[midi % 12]}${Math.floor(midi / 12) - 1}`;
}

export function playMidi(midi: number, duration = 1.0): void {
  Tone.start();
  if (!sampler?.loaded) return;
  sampler.triggerAttackRelease(midiToNote(midi), Math.max(0.03, duration), undefined, 0.76);
}

/** Wake the audio and wait for the piano; false if its sounds could not be loaded. */
export async function ensureAudioReady(): Promise<boolean> {
  try {
    await Tone.start();
    await initSampler();
  } catch {
    return false;
  }
  return !!sampler?.loaded;
}

/** The audio clock: what is heard right now. */
export function audioNow(): number {
  return Tone.immediate();
}

/** A mixer for one playback run, playing the piano samples; null if they could not be loaded. */
export async function openPlaybackMixer(): Promise<PlaybackMixer | null> {
  if (!(await ensureAudioReady())) return null;
  const buffers = await loadBuffers();
  const samples = Object.entries(buffers).map(([note, buffer]) => ({ midi: Tone.Frequency(note).toMidi(), buffer: buffer.get()! }));
  const sampleFor = (midi: number): PianoSample => {
    const nearest = samples.reduce((best, sample) => (Math.abs(sample.midi - midi) < Math.abs(best.midi - midi) ? sample : best));
    return { buffer: nearest.buffer, rate: 2 ** ((midi - nearest.midi) / 12) };
  };
  const context = Tone.getContext().rawContext as unknown as BaseAudioContext;
  return createPlaybackMixer(context, node => Tone.connect(node, Tone.getDestination()), sampleFor);
}

/** A note to sound: MIDI pitch, start and length in seconds, velocity 0–1. */
export interface SoundEvent {
  midi: number;
  time: number;
  duration: number;
  velocity: number;
}

/** Render notes with the playback piano, faster than real time, to one mono channel. */
export async function renderPiano(events: SoundEvent[], seconds: number, sampleRate = 44100): Promise<Float32Array> {
  const urls = await loadBuffers();
  const rendered = await Tone.Offline(async () => {
    const piano = new Tone.Sampler({ urls }).toDestination();
    await Tone.loaded();
    for (const event of events) {
      piano.triggerAttackRelease(midiToNote(event.midi), Math.max(0.03, event.duration), event.time, event.velocity);
    }
  }, seconds, 1, sampleRate);
  return rendered.getChannelData(0);
}
