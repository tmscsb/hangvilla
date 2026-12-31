/**
 * The sound the microphone is lent. It has an audio context of its own: Tone.js wraps the one the
 * app plays through, and a wrapped one takes no AudioWorkletNode of the browser's.
 */
let context: AudioContext | null = null;

/** Awake, when asked for in a tap. */
export function micContext(): AudioContext {
  context ??= new AudioContext();
  if (context.state !== 'running') void context.resume().catch(() => {});
  return context;
}

/** Tells iOS what the sound is for: the microphone gets nothing from a session that only plays. */
export function micSession(type: 'playback' | 'play-and-record'): void {
  const session = (navigator as { audioSession?: { type: string } }).audioSession;
  try { if (session) session.type = type; } catch { /* the browser keeps its own choice */ }
}

/**
 * Rests rather than closes: the browser may still be asking for the microphone, and a hum that is
 * then called off lets it go only once its worklet has loaded, which a closed context may never say.
 */
export function restMicContext(): void {
  void context?.suspend().catch(() => {});
}
