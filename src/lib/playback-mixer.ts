/**
 * The sound of one playback run. Every note and click is booked on the audio clock ahead
 * of time, so the mixer keeps hold of each one: closing it takes back what has not sounded
 * yet and fades out what is sounding. (Tone's Sampler can't: once a note's release is
 * booked, `releaseAll` no longer knows about the note.)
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
/** How quickly the piano's strings are damped after a note (as Tone's Sampler does in audio export). */
const DAMP_SEC = 0.018;
const DAMP_TAIL_SEC = 0.2;
const CLICK_SEC = 0.05;
/** Time constant for level changes, so they don't crackle. */
const LEVEL_SEC = 0.015;

export function createPlaybackMixer(
  context: BaseAudioContext,
  connectOutput: (node: AudioNode) => void,
  sampleFor: (midi: number) => PianoSample,
): PlaybackMixer {
  const master = context.createGain();
  connectOutput(master);
  const channels = new Map<string, { node: GainNode; level: number }>();
  const booked = new Set<AudioScheduledSourceNode>();
  let closed = false;

  function channel(key: string): { node: GainNode; level: number } {
    let entry = channels.get(key);
    if (!entry) {
      entry = { node: context.createGain(), level: 1 };
      entry.node.connect(master);
      channels.set(key, entry);
    }
    return entry;
  }

  function book(source: AudioScheduledSourceNode, envelope: GainNode, key: string, at: number, end: number): void {
    source.connect(envelope);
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
      envelope.gain.setTargetAtTime(0, at + duration, DAMP_SEC);
      book(source, envelope, key, at, at + duration + DAMP_TAIL_SEC);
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
