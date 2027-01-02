/**
 * How the piano plays a score: what a pianist adds to the written notes. Notes of a voice join
 * instead of stopping before the next, phrases swell and come to rest, the tune stands out above the
 * other voices, and no two strikes are quite alike. The beat itself stays steady, because choirs
 * practise to it; the metronome and the highlighted notes agree with what is heard.
 */
import type { PlaybackTimeline, TimelineNote } from '$lib/playback-timeline';

/** One strike: how much later than written, how long it is held (both in seconds), and how hard (0–1). */
export interface Touch {
  late: number;
  duration: number;
  velocity: number;
}

/** `middle`: its fullest moment. `last`: where its last note begins, which is the quiet one. */
interface Phrase { start: number; middle: number; last: number; end: number }

/** A mezzo-forte note in the middle of everything. */
const TOUCH = 0.72;
/** A phrase without words, rests or breaths to end it is at most this many bars. */
const LONGEST_PHRASE_BARS = 4;
/** Finger legato: a note is let go this long after the next one of its voice has begun. The tune is joined most; under it the chords change cleanly. */
const OVERLAP_SEC = { tune: 0.03, others: 0.012 };
/** The same key again: it has to come up first, but only just. */
const KEY_UP_SEC = 0.02;
/** A breath between phrases, when the next one follows at once. */
const BREATH_SEC = 0.12;
/** The voices under the tune follow it by this much at most; less than the ear takes for two strikes. */
const BEHIND_SEC = 0.012;

const channelOf = (note: TimelineNote) => `${note.staffId}:${note.voice}`;
const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / (values.length || 1);

/** A number from 0 to 1 that looks random but is the same at every playing. */
function chance(note: TimelineNote): number {
  const value = Math.sin(note.beat * 12.9898 + note.midi * 78.233 + note.voice * 37.719) * 43758.5453;
  return value - Math.floor(value);
}

function barAt({ bars }: PlaybackTimeline, beat: number): number {
  let index = bars.length - 1;
  while (index > 0 && bars[index].start > beat + 1e-6) index -= 1;
  return index;
}

/** The tune's phrases, which all voices follow. They end at a breath, after a line of words, and at rests. */
function phrasesOf(tune: TimelineNote[], timeline: PlaybackTimeline): Phrase[] {
  const phrases: Phrase[] = [];
  let from = 0;
  for (let index = 0; index < tune.length; index++) {
    const end = tune[index].beat + tune[index].beats;
    const next = tune[index + 1];
    if (next && next.beat <= tune[index].beat + 1e-6) continue; // the rest of a chord
    const rest = !!next && next.beat - end > 0.2;
    const long = !!next && barAt(timeline, next.beat) - barAt(timeline, tune[from].beat) >= LONGEST_PHRASE_BARS;
    if (next && !rest && !long && !tune[index].phraseEnd) continue;
    const notes = tune.slice(from, index + 1);
    const start = notes[0].beat;
    // It grows towards its highest note, but not to its very beginning or end.
    const top = notes.reduce((best, note) => (note.midi >= best.midi ? note : best));
    const last = notes[notes.length - 1].beat;
    const length = last - start || 1;
    phrases.push({ start, middle: start + Math.max(0.4, Math.min(0.75, (top.beat - start) / length)) * length, last, end });
    from = index + 1;
  }
  return phrases;
}

/** From quieter at the start over the fullest moment to quiet at the end. */
function swell(phrase: Phrase | undefined, beat: number): number {
  if (!phrase || phrase.end - phrase.start < 1.5) return 1;
  const { start, middle, last } = phrase;
  const ease = (share: number) => Math.sin((Math.max(0, Math.min(1, share)) * Math.PI) / 2);
  return beat <= middle ? 0.88 + 0.2 * ease((beat - start) / (middle - start || 1)) : 0.86 + 0.22 * ease((last - beat) / (last - middle || 1));
}

/** The touch of every note of the timeline, in its order. `secondsOf`: how long beats from a beat on last. */
export function perform(timeline: PlaybackTimeline, secondsOf: (beat: number, beats: number) => number): Touch[] {
  const channels = new Map<string, TimelineNote[]>();
  for (const note of timeline.notes) {
    const notes = channels.get(channelOf(note));
    if (notes) notes.push(note);
    else channels.set(channelOf(note), [note]);
  }
  const byPitch = [...channels.entries()].sort((a, b) => mean(b[1].map(note => note.midi)) - mean(a[1].map(note => note.midi)));
  const [tuneKey, tune] = byPitch[0] ?? ['', []];
  const bassKey = byPitch.length > 1 ? byPitch[byPitch.length - 1][0] : '';
  const phrases = phrasesOf(tune, timeline);
  const phraseAt = (beat: number) => phrases.find(phrase => beat >= phrase.start - 1e-6 && beat < phrase.end - 1e-6);

  /** What follows a note in its voice, and whether another note is above it in the same chord. */
  const around = new Map<TimelineNote, { next: number; again: boolean; covered: boolean }>();
  const levels = new Map<string, number>();
  for (const [key, notes] of channels) {
    levels.set(key, mean(notes.map(note => note.midi)));
    let after: TimelineNote[] = [];
    for (let end = notes.length; end > 0;) {
      let start = end - 1;
      while (start > 0 && notes[end - 1].beat - notes[start - 1].beat < 1e-6) start -= 1;
      const chord = notes.slice(start, end);
      for (const note of chord) around.set(note, {
        next: after[0]?.beat ?? Infinity,
        again: after.some(other => other.midi === note.midi),
        covered: chord.some(other => other.midi > note.midi),
      });
      after = chord;
      end = start;
    }
  }

  return timeline.notes.map(note => {
    const key = channelOf(note);
    const { next, again, covered } = around.get(note)!;
    const written = secondsOf(note.beat, note.beats);
    const joined = next - (note.beat + note.beats) < 1e-3;
    const held = note.held ?? 1;
    let duration = written;
    if (held < 1 || again) duration = Math.max(written * 0.9, written - KEY_UP_SEC);
    else if (joined && note.phraseEnd) duration = written - Math.min(BREATH_SEC, written * 0.15);
    else if (joined) duration = written + Math.min(key === tuneKey ? OVERLAP_SEC.tune : OVERLAP_SEC.others, written * 0.25);

    const bar = timeline.bars[barAt(timeline, note.beat)];
    const inBar = note.beat - (bar?.start ?? 0) + (bar?.offset ?? 0);
    const pulse = inBar < 1e-3 ? 1.05 : Math.abs(inBar - Math.round(inBar)) < 1e-3 ? 1 : 0.94;
    const part = key === tuneKey ? 1 : key === bassKey ? 0.86 : 0.78;
    const height = 1 + Math.max(-0.08, Math.min(0.08, (note.midi - levels.get(key)!) * 0.01));
    const alike = 0.97 + 0.06 * chance(note);
    const velocity = TOUCH * (note.loudness ?? 1) * pulse * swell(phraseAt(note.beat), note.beat) * part * (covered ? 0.85 : 1) * height * alike;

    return {
      late: key === tuneKey ? 0 : Math.min(BEHIND_SEC, written * 0.1) * (0.3 + 0.7 * chance(note)),
      duration: Math.max(0.03, duration * held),
      velocity: Math.max(0.05, Math.min(1, velocity)),
    };
  });
}
