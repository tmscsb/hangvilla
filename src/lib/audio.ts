/** The piano: its recorded notes, and playing them on the speaker or into a file. */
import { readyContext, runningContext, wakeOnTaps } from '$lib/audio-context';
import { createPlaybackMixer, hall, type PianoSample, type PlaybackMixer } from '$lib/playback-mixer';

export { audioNow } from '$lib/audio-context';

/** The Salamander piano, every third half-tone from A0 (21) to A7 (105). */
const SAMPLES_AT = 'https://tonejs.github.io/audio/salamander/';
const SAMPLE_NAMES = ['C', 'Cs', 'D', 'Ds', 'E', 'F', 'Fs', 'G', 'Gs', 'A', 'As', 'B'];
const SAMPLE_MIDIS = Array.from({ length: 29 }, (_, index) => 21 + index * 3);

type Piano = (midi: number) => PianoSample;
let piano: Piano | null = null;
let pianoPromise: Promise<Piano> | null = null;

/** The piano's sounds, downloaded once and shared by playback and audio export. */
function loadPiano(): Promise<Piano> {
  pianoPromise ??= (async () => {
    // Decoded away from the speaker, which a browser starts only in a tap.
    const decoder = new OfflineAudioContext(1, 1, 44100);
    const samples = await Promise.all(SAMPLE_MIDIS.map(async midi => {
      const response = await fetch(`${SAMPLES_AT}${SAMPLE_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}.mp3`);
      if (!response.ok) throw new Error(`Piano sound ${midi}: ${response.status}`);
      return { midi, buffer: await decoder.decodeAudioData(await response.arrayBuffer()) };
    }));
    piano = midi => {
      const nearest = samples.reduce((best, sample) => (Math.abs(sample.midi - midi) < Math.abs(best.midi - midi) ? sample : best));
      return { buffer: nearest.buffer, rate: 2 ** ((midi - nearest.midi) / 12) };
    };
    return piano;
  })().catch(error => {
    pianoPromise = null; // the next try starts a new download
    throw error;
  });
  return pianoPromise;
}

if (typeof window !== 'undefined') {
  wakeOnTaps();
  void loadPiano().catch(() => {}); // at once, so it is there before the first tap
}

/** Single notes, as they are typed or tapped. */
let keys: { mixer: PlaybackMixer; context: AudioContext } | null = null;
/** A tapped note that cannot sound this soon is left out: late, it would only confuse. */
const LATE_MS = 400;

export function playMidi(midi: number, duration = 1.0): void {
  const tapped = Date.now();
  const sound = (context: AudioContext | null) => {
    if (!context || !piano || Date.now() - tapped > LATE_MS) return;
    if (keys?.context !== context) keys = { mixer: createPlaybackMixer(context, node => node.connect(context.destination), piano, hall(context)), context };
    keys.mixer.note('keys', midi, context.currentTime, Math.max(0.03, duration), 0.76);
  };
  const ready = readyContext();
  if (ready) sound(ready);
  else void runningContext().then(sound);
}

/** Wake the sound and wait for the piano, should it not be there yet. */
export async function ensureAudioReady(): Promise<void> {
  await Promise.all([runningContext(), loadPiano().catch(() => null)]);
}

/** A mixer for one playback run, playing the piano; or why there is none, in words for the user. */
export async function openPlaybackMixer(): Promise<PlaybackMixer | string> {
  // Both at once: the sound has to be woken during the tap itself.
  const [context, sampleFor] = await Promise.all([runningContext(), loadPiano().catch(() => null)]);
  if (!sampleFor) return 'The piano sounds could not be loaded. Check the connection and try again.';
  if (!context) return 'The sound did not start. Tap Play once more.';
  return createPlaybackMixer(context, node => node.connect(context.destination), sampleFor, hall(context));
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
  const sampleFor = await loadPiano();
  const context = new OfflineAudioContext(1, Math.ceil(seconds * sampleRate), sampleRate);
  const mixer = createPlaybackMixer(context, node => node.connect(context.destination), sampleFor, hall(context));
  for (const event of events) mixer.note('all', event.midi, event.time, Math.max(0.03, event.duration), event.velocity);
  return (await context.startRendering()).getChannelData(0);
}
