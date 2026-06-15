import { app } from '$lib/state.svelte';
import { audioNow, ensureAudioReady, playMidiAt, stopAllMidi } from '$lib/audio';
import { durationToBeats, getMeasureCapacity, noteToMidiInKey } from '$lib/music';
import type { Measure, Note, Staff } from '$lib/music';

let stopRef: (() => void) | null = null;
type PlaybackVoiceMode = 'all' | 1 | 2;

export async function togglePlayback(): Promise<void> {
  if (app.isPlaying) {
    stopPlayback();
    return;
  }

  const sheet = app.currentSheet;
  const secPerBeat = 60 / sheet.tempo;
  const playbackStaffIds = app.resolvePlaybackStaffIds();
  const timeline = buildPlaybackTimeline(sheet.staves, playbackStaffIds, secPerBeat, app.playbackVoiceMode);
  const events = timeline.events;
  if (!events.length) return;

  const ready = await ensureAudioReady();
  if (!ready) return;

  const playbackEndSec = Math.max(
    timeline.durationSec,
    events.reduce(
      (end, event) => Math.max(end, event.offsetSec + Math.max(...event.notes.map(note => note.durationSec))),
      0
    )
  );

  window.dispatchEvent(new CustomEvent('hangvilla-playback-start', {
    detail: { staffIds: playbackStaffIds }
  }));

  app.isPlaying = true;
  let stopped = false;
  const timers: ReturnType<typeof setTimeout>[] = [];
  stopRef = () => {
    stopped = true;
    timers.forEach(clearTimeout);
    stopAllMidi();
    app.isPlaying = false;
    app.playingNoteId = null;
    app.playingNoteIds = [];
    stopRef = null;
  };

  for (const event of events) {
    const eventTimer = setTimeout(() => {
      if (stopped) return;
      app.playingNoteIds = event.notes.map(({ note }) => note.id);
      app.playingNoteId = app.playingNoteIds[0] ?? null;

      const now = audioNow();
      for (let i = 0; i < event.notes.length; i++) {
        const { note, durationSec } = event.notes[i];
        const gate = playbackGate(durationSec);
        const velocity = eventVelocity(event.offsetBeat, i, getMeasureCapacity(sheet.timeSignature));
        playMidiAt(
          noteToMidiInKey(note.noteName, note.accidental, note.octave, sheet.keySignature),
          gate,
          now + 0.004,
          velocity
        );
      }
    }, event.offsetSec * 1000);
    timers.push(eventTimer);
  }

  const endTimer = setTimeout(() => {
    if (stopped) return;
    app.isPlaying = false;
    app.playingNoteId = null;
    app.playingNoteIds = [];
    stopRef = null;
  }, (playbackEndSec + 0.08) * 1000);
  timers.push(endTimer);
}

export function stopPlayback(): void {
  stopRef?.();
  stopRef = null;
  app.isPlaying = false;
  app.playingNoteId = null;
  app.playingNoteIds = [];
  stopAllMidi();
}

type PlaybackEvent = {
  offsetBeat: number;
  offsetSec: number;
  notes: Array<{ note: Note; durationSec: number }>;
};

function buildPlaybackTimeline(
  staves: Staff[],
  staffIds: string[],
  secPerBeat: number,
  playbackVoiceMode: PlaybackVoiceMode
): {
  events: PlaybackEvent[];
  durationSec: number;
} {
  const selected = new Set(staffIds);
  const events: PlaybackEvent[] = [];
  let cursorBeat = 0;

  for (const group of buildSequentialStaffGroups(staves, selected)) {
    if (!group.some(staffHasContent)) continue;
    const groupTimeline = buildPlaybackEvents(group, secPerBeat, playbackVoiceMode, cursorBeat);
    events.push(...groupTimeline.events);
    cursorBeat += groupTimeline.durationBeat;
  }

  return {
    events: events.sort((a, b) => a.offsetBeat - b.offsetBeat),
    durationSec: cursorBeat * secPerBeat,
  };
}

function buildSequentialStaffGroups(staves: Staff[], selected: Set<string>): Staff[][] {
  const groups: Staff[][] = [];
  const used = new Set<string>();

  for (const staff of staves) {
    if (!selected.has(staff.id) || used.has(staff.id)) continue;
    const group = staff.groupId
      ? staves.filter(candidate => selected.has(candidate.id) && candidate.groupId === staff.groupId)
      : [staff];
    group.forEach(candidate => used.add(candidate.id));
    groups.push(group);
  }

  return groups;
}

function staffHasContent(staff: Staff): boolean {
  return staff.measures.some(measure => measure.notes.length > 0);
}

function buildPlaybackEvents(
  staves: Staff[],
  secPerBeat: number,
  playbackVoiceMode: PlaybackVoiceMode,
  startBeat = 0
): {
  events: PlaybackEvent[];
  durationBeat: number;
} {
  const byOffset = new Map<number, Array<{ note: Note; durationSec: number }>>();
  const measureCapacity = getMeasureCapacity(app.currentSheet.timeSignature);
  const targetVoices: Array<1 | 2> = playbackVoiceMode === 'all' ? [1, 2] : [playbackVoiceMode];
  let durationBeat = 0;

  for (const staff of staves) {
    let staffBeat = 0;
    const measureOrder = buildMeasureOrder(staff.measures);
    for (const measureIndex of measureOrder) {
      const measure = staff.measures[measureIndex];
      if (!measure) {
        staffBeat += measureCapacity;
        continue;
      }
      const measureStartBeat = staffBeat;
      let measureDuration = 0;

      for (const targetVoice of targetVoices) {
        let beat = measureStartBeat;
        let lastOnsetBeat = measureStartBeat;
        let voiceBeats = 0;
        for (const note of measure.notes) {
          if ((note.voice ?? 1) !== targetVoice) continue;
          const beats = durationToBeats(note.duration, note.dotted);
          const noteBeat = note.chord ? lastOnsetBeat : beat;
          if (!note.isRest) {
            const offset = Math.round(noteBeat * 1000) / 1000;
            const arr = byOffset.get(offset) ?? [];
            arr.push({ note, durationSec: beats * secPerBeat });
            byOffset.set(offset, arr);
          }
          if (!note.chord) {
            lastOnsetBeat = beat;
            voiceBeats += beats;
            beat += beats;
          }
        }
        measureDuration = Math.max(measureDuration, voiceBeats);
      }

      staffBeat = measureStartBeat + Math.max(measureCapacity, measureDuration);
    }
    durationBeat = Math.max(durationBeat, staffBeat);
  }

  const events = [...byOffset.entries()]
    .sort(([a], [b]) => a - b)
    .map(([localOffsetBeat, notes]) => {
      const offsetBeat = startBeat + localOffsetBeat;
      return { offsetBeat, offsetSec: offsetBeat * secPerBeat, notes };
    });

  return { events, durationBeat };
}

function playbackGate(durationSec: number): number {
  if (durationSec <= 0.08) return durationSec * 0.9;
  return Math.max(0.03, durationSec - Math.min(0.035, durationSec * 0.08));
}

function eventVelocity(offsetBeat: number, chordIndex: number, measureCapacity: number): number {
  const inMeasure = ((offsetBeat % measureCapacity) + measureCapacity) % measureCapacity;
  const onBeat = Math.abs(inMeasure - Math.round(inMeasure)) < 0.001;
  const downbeat = inMeasure < 0.001;
  const base = downbeat ? 0.84 : onBeat ? 0.76 : 0.68;
  return Math.max(0.52, base - chordIndex * 0.03);
}

function buildMeasureOrder(measures: Measure[]): number[] {
  const order: number[] = [];
  const repeatedEnds = new Set<number>();
  let repeatStart = 0;

  for (let i = 0; i < measures.length; i++) {
    const measure = measures[i];
    order.push(i);
    if (measure.repeatStart) repeatStart = i;
    if (measure.repeatEnd && !repeatedEnds.has(i)) {
      repeatedEnds.add(i);
      i = repeatStart - 1;
    }
  }

  return order;
}
