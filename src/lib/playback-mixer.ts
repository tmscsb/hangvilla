/**
 * The sound of one playback run. Every note and click is booked on the audio clock ahead
 * of time, so the mixer keeps hold of each one: closing it takes back what has not sounded
 * yet and fades out what is sounding.
 *
 * Each part has its own channel, so muting or softening a part is heard at once, also on
 * notes that are already booked.
 */

/** A recorded piano note and how much faster to play it to reach the wanted pitch. */
export interface PianoSample {
  buffer: AudioBuffer;
  rate: number;
}

export interface PlaybackMixer {
  /** Set a channel's volume (0–1). A channel not set yet is at full volume. */
  setLevel(channel: string, level: number): void;
  note(channel: string, midi: number, at: number, duration: number, velocity: number): void;
  /** A short metronome click. */
  click(channel: string, at: number, accent: boolean): void;
  /** Silence everything, booked or sounding, within `fadeSec`. Nothing can be booked afterwards. */
  close(fadeSec?: number): void;
}

/** Long enough not to click, short enough to feel instant. */
const STOP_FADE_SEC = 0.03;
/**
 * How quickly the felt quiets the strings when a key comes up: the long ones of the bass take longer.
 * Any slower and a chord is still heard under the next one, which makes the harmony thick.
 */
const dampSec = (midi: number) => Math.max(0.03, Math.min(0.055, 0.055 - (midi - 36) * 0.0006));
/** After this many times as long nothing of it is heard. */
const DAMPED = 6;
const CLICK_SEC = 0.05;
/** Time constant for level changes, so they don't crackle. */
const LEVEL_SEC = 0.015;

/** As full as it can be while a loud chord of the whole choir stays below the loudest a speaker can play. */
const PIANO_LEVEL = 1.05;
/** How much of the room is heard beside the piano itself. */
const ROOM_LEVEL = 0.35;
/** The channel that is not heard in the room: the metronome stays crisp. */
export const DRY = 'metronome';

const ROOM_SEC = 1.6;
let roomSound: AudioBuffer | null = null;

/** The echo of a small hall, made once: noise that dies away, its high part first, different in each ear. */
export function hall(context: BaseAudioContext): AudioBuffer {
  if (roomSound?.sampleRate === context.sampleRate) return roomSound;
  const rate = context.sampleRate;
  const buffer = context.createBuffer(2, Math.ceil(ROOM_SEC * rate), rate);
  let seed = 1;
  for (let side = 0; side < 2; side++) {
    const samples = buffer.getChannelData(side);
    let dull = 0;
    for (let index = Math.floor(0.012 * rate); index < samples.length; index++) {
      const at = index / samples.length;
      seed = (seed * 16807) % 2147483647;
      dull += ((seed / 1073741823.5 - 1) - dull) * (0.5 - 0.42 * at);
      samples[index] = dull * Math.exp(-5.5 * at) * Math.min(1, (index / rate - 0.012) / 0.01);
    }
  }
  return (roomSound = buffer);
}

export function createPlaybackMixer(
  context: BaseAudioContext,
  connectOutput: (node: AudioNode) => void,
  sampleFor: (midi: number) => PianoSample,
  room?: AudioBuffer,
): PlaybackMixer {
  // Everything goes through `master`, the sound of the room too: closing silences both.
  const master = context.createGain();
  connectOutput(master);
  const piano = context.createGain();
  piano.gain.value = PIANO_LEVEL;
  piano.connect(master);
  if (room) {
    const walls = context.createConvolver();
    walls.buffer = room;
    const level = context.createGain();
    level.gain.value = ROOM_LEVEL;
    piano.connect(walls).connect(level).connect(master);
  }
  const channels = new Map<string, { node: GainNode; level: number }>();
  const booked = new Set<AudioScheduledSourceNode>();
  let closed = false;

  function channel(key: string): { node: GainNode; level: number } {
    let entry = channels.get(key);
    if (!entry) {
      entry = { node: context.createGain(), level: 1 };
      entry.node.connect(key === DRY ? master : piano);
      channels.set(key, entry);
    }
    return entry;
  }

  function book(source: AudioScheduledSourceNode, envelope: GainNode, key: string, at: number, end: number, tone?: BiquadFilterNode): void {
    if (tone) source.connect(tone).connect(envelope);
    else source.connect(envelope);
    envelope.connect(channel(key).node);
    booked.add(source);
    source.onended = () => {
      booked.delete(source);
      envelope.disconnect();
    };
    source.start(at);
    source.stop(end);
  }

  return {
    setLevel(key, level) {
      if (closed) return;
      const isNew = !channels.has(key);
      const entry = channel(key);
      if (entry.level === level) return;
      entry.level = level;
      if (isNew) entry.node.gain.setValueAtTime(level, context.currentTime);
      else entry.node.gain.setTargetAtTime(level, context.currentTime, LEVEL_SEC);
    },

    note(key, midi, at, duration, velocity) {
      if (closed) return;
      const { buffer, rate } = sampleFor(midi);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = rate;
      const envelope = context.createGain();
      envelope.gain.setValueAtTime(velocity, at);
      const damp = dampSec(midi);
      envelope.gain.setTargetAtTime(0, at + duration, damp);
      // A gentle strike is not only quieter but rounder; there is one recording of each key.
      const tone = context.createBiquadFilter();
      tone.type = 'lowpass';
      tone.Q.value = 0;
      tone.frequency.value = Math.min(16000, 1200 + 13000 * velocity ** 1.5);
      book(source, envelope, key, at, at + duration + damp * DAMPED, tone);
    },

    click(key, at, accent) {
      if (closed) return;
      const source = context.createOscillator();
      source.type = 'triangle';
      source.frequency.value = accent ? 1046.5 : 784; // C6, G5
      const envelope = context.createGain();
      envelope.gain.setValueAtTime(0, at);
      envelope.gain.linearRampToValueAtTime(accent ? 0.28 : 0.17, at + 0.001);
      envelope.gain.exponentialRampToValueAtTime(0.0001, at + CLICK_SEC);
      book(source, envelope, key, at, at + CLICK_SEC);
    },

    close(fadeSec = STOP_FADE_SEC) {
      if (closed) return;
      closed = true;
      const now = context.currentTime;
      master.gain.setValueAtTime(1, now);
      master.gain.linearRampToValueAtTime(0, now + fadeSec);
      // A source stopped before its start time never sounds.
      for (const source of booked) source.stop(now + fadeSec);
      setTimeout(() => master.disconnect(), fadeSec * 1000 + 200);
    },
  };
}
