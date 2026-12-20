import { app } from '$lib/state.svelte';
import { audioNow, ensureAudioReady, playClickAt, playMidiAt, stopAllMidi } from '$lib/audio';
import { buildPlaybackTimeline, type PlaybackTimeline } from '$lib/playback-timeline';

const LOOKAHEAD_SEC = 0.25;
const TICK_MS = 40;

let session: {
  stop: () => void;
} | null = null;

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
  const ready = await ensureAudioReady();
  if (!ready) {
    app.notify('Piano sounds are still loading — try again in a moment', 'warn');
    return;
  }

  const secPerBeat = 60 / (sheet.tempo * app.tempoFactor);
  let anchor = audioNow() + 0.12;
  let nextNote = 0;
  let nextBeat = 0;
  let frameIndex = -1;
  let stopped = false;
  let rafId = 0;

  const level = (staffId: string, voice: 1 | 2): number => {
    if (app.isFocused(staffId, voice)) return 1;
    return app.othersLevel === 'mute' ? 0 : app.othersLevel === 'soft' ? 0.32 : 0.9;
  };

  const schedule = () => {
    if (stopped) return;
    const horizon = audioNow() + LOOKAHEAD_SEC;
    while (nextNote < timeline.notes.length) {
      const note = timeline.notes[nextNote];
      const at = anchor + note.beat * secPerBeat;
      if (at > horizon) break;
      const gain = level(note.staffId, note.voice);
      if (gain > 0) {
        const length = note.beats * secPerBeat;
        playMidiAt(note.midi, gate(length), Math.max(audioNow(), at), velocity(note.beat, sheet.timeSignature) * gain);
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
      if (app.loopPlayback) {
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
      app.playingNoteIds = timeline.frames[index].noteIds;
      app.playingMeasureIndex = timeline.frames[index].measureIndex;
    }
    rafId = requestAnimationFrame(animate);
  };

  const interval = setInterval(schedule, TICK_MS);
  schedule();
  rafId = requestAnimationFrame(animate);
  app.isPlaying = true;

  session = {
    stop: () => {
      stopped = true;
      clearInterval(interval);
      cancelAnimationFrame(rafId);
    },
  };
}

export function stopPlayback(): void {
  session?.stop();
  session = null;
  stopAllMidi();
  app.isPlaying = false;
  app.playingNoteIds = [];
  app.playingMeasureIndex = null;
}

/** Re-export for tests and tools. */
export type { PlaybackTimeline };

function gate(durationSec: number): number {
  if (durationSec <= 0.08) return durationSec * 0.9;
  return Math.max(0.03, durationSec - Math.min(0.035, durationSec * 0.08));
}

function velocity(beat: number, timeSignature: [number, number]): number {
  const capacity = (timeSignature[0] / timeSignature[1]) * 4;
  const inMeasure = ((beat % capacity) + capacity) % capacity;
  if (inMeasure < 0.001) return 0.84;
  return Math.abs(inMeasure - Math.round(inMeasure)) < 0.001 ? 0.76 : 0.68;
}
