import { app } from '$lib/state.svelte';
import { audioNow, ensureAudioReady, playClickAt, playMidiAt, stopAllMidi } from '$lib/audio';
import { partGain } from '$lib/parts';
import { getMeasureCapacity, type Sheet } from '$lib/music';
import { buildPlaybackTimeline, type PlaybackTimeline } from '$lib/playback-timeline';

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
    onStart: () => {},
    onFrame: noteIds => handlers.onFrame(noteIds),
    onStop: handlers.onStop,
  });
}

async function run(sheet: Sheet, timeline: PlaybackTimeline, target: PlayTarget): Promise<boolean> {
  const ready = await ensureAudioReady();
  if (!ready) {
    app.notify('Piano sounds are still loading — try again in a moment', 'warn');
    return false;
  }

  const secPerBeat = 60 / (sheet.tempo * app.tempoFactor);
  let anchor = audioNow() + 0.12;
  let nextNote = 0;
  let nextBeat = 0;
  let frameIndex = -1;
  let stopped = false;
  let rafId = 0;

  const schedule = () => {
    if (stopped) return;
    const horizon = audioNow() + LOOKAHEAD_SEC;
    while (nextNote < timeline.notes.length) {
      const note = timeline.notes[nextNote];
      const at = anchor + note.beat * secPerBeat;
      if (at > horizon) break;
      const gain = target.gain(note.staffId, note.voice);
      if (gain > 0) {
        const length = note.beats * secPerBeat;
        playMidiAt(note.midi, gate(length), Math.max(audioNow(), at), velocity(note.beat + timeline.barOffset, sheet.timeSignature) * gain);
      }
      nextNote += 1;
    }
    if (app.metronome) {
      while (nextBeat < timeline.beats.length) {
        const click = timeline.beats[nextBeat];
        const at = anchor + click.beat * secPerBeat;
        if (at > horizon) break;
        playClickAt(Math.max(audioNow(), at), click.accent);
        nextBeat += 1;
      }
    }
    const endAt = anchor + timeline.totalBeats * secPerBeat;
    if (nextNote >= timeline.notes.length && audioNow() >= endAt) {
      if (target.loop) {
        anchor = endAt;
        nextNote = 0;
        nextBeat = 0;
        frameIndex = -1;
      } else {
        stopPlayback();
      }
    }
  };

  const animate = () => {
    if (stopped) return;
    const beat = (audioNow() - anchor) / secPerBeat;
    let index = frameIndex;
    while (index + 1 < timeline.frames.length && timeline.frames[index + 1].beat <= beat + 1e-6) index += 1;
    if (index !== frameIndex && index >= 0) {
      frameIndex = index;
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

function gate(durationSec: number): number {
  if (durationSec <= 0.08) return durationSec * 0.9;
  return Math.max(0.03, durationSec - Math.min(0.035, durationSec * 0.08));
}

function velocity(beat: number, timeSignature: [number, number]): number {
  const capacity = getMeasureCapacity(timeSignature);
  const inMeasure = ((beat % capacity) + capacity) % capacity;
  if (inMeasure < 0.001) return 0.84;
  return Math.abs(inMeasure - Math.round(inMeasure)) < 0.001 ? 0.76 : 0.68;
}
