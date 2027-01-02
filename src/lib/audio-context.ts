/**
 * The app's one way to the speaker: waking it in a tap, and noticing when it did not wake.
 * iPhones are the hard case. They mute a web page with the ring switch on silent unless it says
 * that it plays music; they start sound only from a finished tap; a call or the lock screen stops
 * it; and now and then a context says it runs while its clock stands still.
 */
let context: AudioContext | null = null;
/** The context whose clock stood still: it is replaced at the next chance. */
let stuck: AudioContext | null = null;
/** The context whose clock was seen moving. */
let proven: AudioContext | null = null;

/** How long the clock gets to move before another context is tried. */
const START_MS = 1500;
const LOOK_EVERY_MS = 25;

/** Starts, or starts again, whatever is not running. Browsers allow it only in a tap or key press. */
function wake(): AudioContext {
  if (context && (context === stuck || context.state === 'closed')) {
    void context.close().catch(() => {});
    context = null;
  }
  context ??= new AudioContext({ latencyHint: 'interactive' });
  if (context.state !== 'running') {
    void context.resume().catch(() => {});
    // Some iPhones start their sound only with a sound: one sample of silence.
    const silence = context.createBufferSource();
    silence.buffer = context.createBuffer(1, 1, 22050);
    silence.connect(context.destination);
    silence.start();
  }
  return context;
}

/** The app is about to sound: heard with the ring switch on silent too. Call it in the tap itself. */
export function soundContext(): AudioContext {
  const session = (navigator as { audioSession?: { type: string } }).audioSession;
  // Not before the first sound: it pauses the music of other apps.
  try { if (session && session.type !== 'playback') session.type = 'playback'; } catch { /* the browser keeps its own choice */ }
  return wake();
}

async function clockMoves(of: AudioContext): Promise<boolean> {
  const from = of.currentTime;
  for (let waited = 0; waited < START_MS; waited += LOOK_EVERY_MS) {
    if (of.state === 'running' && of.currentTime > from) {
      proven = of;
      return true;
    }
    await new Promise(resolve => setTimeout(resolve, LOOK_EVERY_MS));
  }
  stuck = of;
  return false;
}

/** The context once its clock really moves, a new one if need be; null if the device gives no sound now. */
export async function runningContext(): Promise<AudioContext | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const current = soundContext();
    if (await clockMoves(current)) return current;
  }
  return null;
}

/** The context if it is known to sound already, for a note that must not wait; null otherwise. */
export function readyContext(): AudioContext | null {
  const current = soundContext();
  return current === proven && current.state === 'running' ? current : null;
}

/** The audio clock: what is heard right now. */
export const audioNow = (): number => context?.currentTime ?? 0;

/**
 * Any tap wakes the sound, so it already runs when Play is pressed, and runs again after a call or
 * the lock screen. A finger going down is not enough on a phone, letting go is.
 */
export function wakeOnTaps(): void {
  for (const type of ['pointerup', 'touchend', 'click', 'keydown']) window.addEventListener(type, wake, { capture: true, passive: true });
  document.addEventListener('visibilitychange', () => {
    if (!context || document.visibilityState !== 'visible') return;
    // Back in the app: does the sound still run, or does it only say so?
    if (wake().state === 'running') void clockMoves(context);
  });
}
