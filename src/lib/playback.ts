import { app } from '$lib/state.svelte';
import { audioNow, openPlaybackMixer } from '$lib/audio';
import { partGain } from '$lib/parts';
import { barsLabel, type Sheet } from '$lib/music';
import type { PlaybackMixer } from '$lib/playback-mixer';
import { buildPlaybackTimeline, createRoundScheduler, type PlaybackTimeline } from '$lib/playback-timeline';

/**
 * Sounds are booked on the audio clock this far ahead. A phone busy repainting
 * (e.g. highlighting notes over a large photo) can stall the main thread for a few
 * hundred ms, and a page in the background is woken only once a second. Booking far
 * ahead costs nothing: the mixer takes back what is booked when playback stops.
 */
const LOOKAHEAD_SEC = 1.5;
const TICK_MS = 100;
/** From pressing Play to the first note, so its start is not cut off. */
const LEAD_IN_SEC = 0.15;
/** At the end of the score the last chord rings out instead of being cut. */
const RING_OUT_SEC = 0.3;
const CLICKS = 'metronome';

/** The one playback there can be, from the press of Play (also while the piano loads) until it stops. */
let session: { stop: (fadeSec?: number) => void } | null = null;

/** How one run of the scheduler reports back; the editor and the tracer preview differ only here. */
interface PlayTarget {
  /** Read on every tick, like the metronome, so both can be changed while playing. */
  gain: (staffId: string, voice: 1 | 2) => number;
  metronome: () => boolean;
  /** Read whenever a round ends, so Loop can be switched while playing. */
  loop: () => boolean;
  /** Speed relative to the score's tempo. */
  tempoFactor: number;
  onError: (message: string) => void;
  /** Play was pressed. Always followed by exactly one `onStop`. */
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
    app.notify(fromMeasure > 0 ? `Nothing to play from ${barsLabel(sheet, fromMeasure)}` : 'Add some notes to play', 'warn');
    return;
  }
  await run(timeline, {
    gain: (staffId, voice) => partGain(sheet, app.playbackFocus, app.othersLevel, staffId, voice),
    loop: () => app.loopPlayback,
    tempoFactor: app.tempoFactor,
    metronome: () => app.metronome,
    onError: message => app.notify(message, 'warn'),
    onStart: () => app.showPlayback({ playing: true }),
    onFrame: (noteIds, measureIndex) => app.showPlayback({ playing: true, noteIds, measureIndex }),
    onStop: () => app.showPlayback({ playing: false }),
  });
}

/** Reading: choose the bar to listen from. While playing, the music goes on from there at once. */
export function listenFrom(measureIndex: number): void {
  const last = Math.max(0, (app.currentSheet.staves[0]?.measures.length ?? 1) - 1);
  const staffId = app.activeStaffId ?? app.currentSheet.staves[0]?.id;
  if (!staffId) return;
  const target = Math.max(0, Math.min(last, measureIndex));
  app.run({ kind: 'placeCursor', staffId, measureIndex: target }, { silent: true });
  if (app.isPlaying) void startPlayback(target);
}

/** From the first bar. Reading, that is then also where Play starts; in Edit the cursor stays where the work is. */
export function playFromBeginning(): void {
  if (app.mode === 'view') listenFrom(0);
  if (!app.isPlaying || app.mode === 'edit') void startPlayback(0);
}

/**
 * Play a score that is not the editor's (e.g. what has been traced from a picture so far).
 * Every part at full volume; `onFrame` gets the ids of the notes sounding.
 */
export async function playPreview(
  sheet: Sheet,
  handlers: { onStart: () => void; onFrame: (noteIds: string[]) => void; onStop: () => void },
): Promise<void> {
  stopPlayback();
  const timeline = buildPlaybackTimeline(sheet);
  if (!timeline.notes.length) return;
  await run(timeline, {
    gain: () => 1,
    loop: () => false,
    tempoFactor: app.tempoFactor, // the practice speed slows the preview too
    metronome: () => false,
    onError: () => {},
    onStart: handlers.onStart,
    onFrame: noteIds => handlers.onFrame(noteIds),
    onStop: handlers.onStop,
  });
}

async function run(timeline: PlaybackTimeline, target: PlayTarget): Promise<void> {
  let stopped = false;
  let mixer: PlaybackMixer | null = null;
  let interval: ReturnType<typeof setInterval> | undefined;
  let rafId = 0;

  // Registered before anything is awaited: Stop works while the piano is still loading,
  // and a second Play replaces this run instead of sounding on top of it.
  const self = {
    stop: (fadeSec?: number) => {
      if (stopped) return;
      stopped = true;
      if (session === self) session = null;
      clearInterval(interval);
      cancelAnimationFrame(rafId);
      mixer?.close(fadeSec);
      target.onStop();
    },
  };
  session = self;
  target.onStart();

  const output = await openPlaybackMixer();
  if (stopped) {
    output?.close();
    return;
  }
  if (!output) {
    self.stop();
    target.onError('The piano sounds could not be loaded — check the connection and try again');
    return;
  }
  mixer = output;

  const rounds = createRoundScheduler(timeline, target.tempoFactor, audioNow() + LEAD_IN_SEC, target.loop);
  const parts = new Map(timeline.notes.map(note => [channelOf(note), note]));
  let frameKey = '';

  const tick = () => {
    const now = audioNow();
    for (const [channel, part] of parts) output.setLevel(channel, target.gain(part.staffId, part.voice));
    output.setLevel(CLICKS, target.metronome() ? 1 : 0);
    const due = rounds.book(now + LOOKAHEAD_SEC);
    for (const sound of due.sounds) {
      // After a long stall a note may be late: play what is left of it, or nothing.
      const at = Math.max(now, sound.at);
      const left = sound.at + sound.duration - at;
      if (left > 0) output.note(channelOf(sound), sound.midi, at, left, sound.velocity);
    }
    for (const click of due.clicks) if (click.at >= now) output.click(CLICKS, click.at, click.accent);
    if (rounds.finished(now)) self.stop(RING_OUT_SEC);
  };

  const animate = () => {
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

  interval = setInterval(tick, TICK_MS);
  rafId = requestAnimationFrame(animate);
  tick();
}

function channelOf(part: { staffId: string; voice: 1 | 2 }): string {
  return `${part.staffId}:${part.voice}`;
}

/**
 * A new practice speed is heard at once: a running playback starts again from the bar it is
 * in (the scheduler keeps the speed it was started with).
 */
export function setPracticeSpeed(factor: number): void {
  const before = app.tempoFactor;
  app.setTempoFactor(factor);
  if (app.isPlaying && app.tempoFactor !== before) void startPlayback(app.playingMeasureIndex ?? app.cursorMeasureIndex);
}

/** Stop whatever is playing, or about to: the editor's score or a preview. Silent at once. */
export function stopPlayback(): void {
  session?.stop();
}
