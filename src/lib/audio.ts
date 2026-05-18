import * as Tone from 'tone';

let sampler: Tone.Sampler | null = null;
let loadPromise: Promise<void> | null = null;

function initSampler(): Promise<void> {
  if (loadPromise) return loadPromise;

  loadPromise = new Promise<void>((resolve) => {
    sampler = new Tone.Sampler({
      urls: {
        A0: 'A0.mp3',
        C1: 'C1.mp3', 'D#1': 'Ds1.mp3', 'F#1': 'Fs1.mp3', A1: 'A1.mp3',
        C2: 'C2.mp3', 'D#2': 'Ds2.mp3', 'F#2': 'Fs2.mp3', A2: 'A2.mp3',
        C3: 'C3.mp3', 'D#3': 'Ds3.mp3', 'F#3': 'Fs3.mp3', A3: 'A3.mp3',
        C4: 'C4.mp3', 'D#4': 'Ds4.mp3', 'F#4': 'Fs4.mp3', A4: 'A4.mp3',
        C5: 'C5.mp3', 'D#5': 'Ds5.mp3', 'F#5': 'Fs5.mp3', A5: 'A5.mp3',
        C6: 'C6.mp3', 'D#6': 'Ds6.mp3', 'F#6': 'Fs6.mp3', A6: 'A6.mp3',
        C7: 'C7.mp3', 'D#7': 'Ds7.mp3', 'F#7': 'Fs7.mp3', A7: 'A7.mp3',
      },
      baseUrl: 'https://tonejs.github.io/audio/salamander/',
      onload: resolve,
    }).toDestination();
  });

  return loadPromise;
}

// Kick off loading immediately so samples are ready before first interaction
initSampler();

function midiToNote(midi: number): string {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  return `${names[midi % 12]}${Math.floor(midi / 12) - 1}`;
}

export function playMidi(midi: number, duration = 1.0): void {
  Tone.start();
  if (!sampler?.loaded) return;
  sampler.triggerAttackRelease(midiToNote(midi), Math.max(0.03, duration), undefined, 0.76);
}

export async function ensureAudioReady(): Promise<boolean> {
  await Tone.start();
  await initSampler();
  return !!sampler?.loaded;
}

export function audioNow(): number {
  return Tone.now();
}

export function playMidiAt(midi: number, durationSec: number, timeSec: number, velocity = 0.74): void {
  if (!sampler?.loaded) return;
  sampler.triggerAttackRelease(midiToNote(midi), Math.max(0.03, durationSec), timeSec, velocity);
}

export function stopAllMidi(): void {
  sampler?.releaseAll();
}

export async function playSequence(
  notes: Array<{ midi: number; durationSec: number; delay: number }>,
  onNote?: (idx: number) => void
): Promise<void> {
  await initSampler();
  await Tone.start();

  for (let i = 0; i < notes.length; i++) {
    const { midi, durationSec, delay } = notes[i];
    await new Promise<void>((resolve) => setTimeout(resolve, delay * 1000));
    onNote?.(i);
    sampler!.triggerAttackRelease(midiToNote(midi), durationSec);
  }
}
