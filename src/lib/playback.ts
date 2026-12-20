import { app } from '$lib/state.svelte';
import { audioNow, ensureAudioReady, playClickAt, playMidiAt, stopAllMidi } from '$lib/audio';
import { partGain } from '$lib/parts';
import { type Sheet } from '$lib/music';
import { buildPlaybackTimeline, createRoundScheduler, type PlaybackTimeline } from '$lib/playback-timeline';

/**
 * Sounds are booked on the audio clock this far ahead. A phone busy repainting
 * (e.g. highlighting notes over a large photo) can stall the main thread for a few
 * hundred ms; with a short window that made notes start late or drop out. Stopping
 * stays instant: everything booked is cancelled by stopAllMidi.
 */
const LOOKAHEAD_SEC = 1.0;
const TICK_MS = 100;

let session: {
  stop: () => void;
} | null = null;

/** How one run of the scheduler reports back; the editor and the tracer preview differ only here. */
interface PlayTarget {
  gain: (staffId: string, voice: 1 | 2) => number;
  loop: boolean;
  /** Speed relative to the score's tempo. */
  tempoFactor: number;
  /** Read on every tick, so the metronome can be switched while playing. */
  metronome: () => boolean;
  onError: (message: string) => void;
  onStart: () => void;
  onFrame: (noteIds: string[], measureIndex: number) => void;
  onStop: () => void;
}

export async function togglePlayback(): Promise<void> {
  if (app.isPlaying) {
    stopPlayback();
    return;
  }
  await startPlayback();
}

export async function startPlayback(fromMeasure = app.cursorMeasureIndex): Promise<void> {
  stopPlayback();
  const sheet = app.currentSheet;
  const timeline = buildPlaybackTimeline(sheet, { startMeasure: fromMeasure });
  if (!timeline.notes.length) {
    app.notify(fromMeasure > 0 ? `Nothing to play from bar ${fromMeasure + 1}` : 'Add some notes to play', 'warn');
    return;
  }
  await run(sheet, timeline, {
    gain: (staffId, voice) => partGain(sheet, app.playbackFocus, app.othersLevel, staffId, voice),
    loop: app.loopPlayback,
    tempoFactor: app.tempoFactor,
    metronome: () => app.metronome,
    onError: message => app.notify(message, 'warn'),
    onStart: () => app.showPlayback({ playing: true }),
    onFrame: (noteIds, measureIndex) => app.showPlayback({ playing: true, noteIds, measureIndex }),
    onStop: () => app.showPlayback({ playing: false }),
  });
}

/**
 * Play a score that is not the editor's (e.g. what has been traced from a picture so far).
 * Every part at full volume; `onFrame` gets the ids of the notes sounding. Resolves false if
 * there was nothing to play or audio was not ready.
 */
export async function playPreview(
  sheet: Sheet,
  handlers: { onFrame: (noteIds: string[]) => void; onStop: () => void },
): Promise<boolean> {
  stopPlayback();
  const timeline = buildPlaybackTimeline(sheet);
  if (!timeline.notes.length) return false;
  return run(sheet, timeline, {
    gain: () => 1,
    loop: false,
    tempoFactor: app.tempoFactor, // the practice speed slows the preview too
    metronome: () => false,
    onError: () => {},
    onStart: () => {},
    onFrame: noteIds => handlers.onFrame(noteIds),
    onStop: handlers.onStop,
  });
}

async function run(sheet: Sheet, timeline: PlaybackTimeline, target: PlayTarget): Promise<boolean> {
  const ready = await ensureAudioReady();
  if (!ready) {
    target.onError('Piano sounds are still loading — try again in a moment');
    return false;
  }

  const secPerBeat = 60 / (sheet.tempo * target.tempoFactor);
  const rounds = createRoundScheduler(timeline, sheet.timeSignature, secPerBeat, audioNow() + 0.12, target.loop);
  let frameKey = '';
  let stopped = false;
  let rafId = 0;

  const schedule = () => {
    if (stopped) return;
    const now = audioNow();
    const due = rounds.book(now + LOOKAHEAD_SEC, target.metronome());
    for (const sound of due.sounds) {
      const gain = target.gain(sound.staffId, sound.voice);
      if (gain > 0) playMidiAt(sound.midi, sound.duration, Math.max(now, sound.at), sound.velocity * gain);
    }
    for (const click of due.clicks) playClickAt(Math.max(now, click.at), click.accent);
    if (rounds.finished(now)) stopPlayback();
  };

  const animate = () => {
    if (stopped) return;
    const { round, beat } = rounds.position(audioNow());
    let index = -1;
    while (index + 1 < timeline.frames.length && timeline.frames[index + 1].beat <= beat + 1e-6) index += 1;
    const key = `${round}:${index}`;
    if (index >= 0 && key !== frameKey) {
      frameKey = key;
      target.onFrame(timeline.frames[index].noteIds, timeline.frames[index].measureIndex);
    }
    rafId = requestAnimationFrame(animate);
  };

  const interval = setInterval(schedule, TICK_MS);
  schedule();
  rafId = requestAnimationFrame(animate);
  target.onStart();

  session = {
    stop: () => {
      stopped = true;
      clearInterval(interval);
      cancelAnimationFrame(rafId);
      target.onStop();
    },
  };
  return true;
}

/** Stop whatever is playing: the editor's score or a preview. */
export function stopPlayback(): void {
  const current = session;
  session = null;
  current?.stop();
  stopAllMidi();
}

/** Re-export for tests and tools. */
export type { PlaybackTimeline };
