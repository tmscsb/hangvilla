/**
 * Page text: a whole page of a choir score as short, line-based text, so a person or an
 * AI (even a small one) can read, check and correct it cheaply, then turn it into a score.
 *
 *   title: 87. Magasztaljuk Istenünket
 *   key: -5            sharps (+) or flats (−) in the key signature
 *   time: 4/4          "none" when no time signature is printed (bars of any length)
 *   pickup: 1          optional: length of a short first bar, in quarter beats
 *   clefs: S=treble A=treble T=bass B=bass
 *
 *   system 1
 *   S: A4:q | A4:q. B4:e A4:e F4:e D4:e E4:e | F4:h. A4:q
 *   A: F4:q | ...
 *
 *   lyrics S: Ma- gasz- tal- juk ...
 *
 * Notes are written as printed (see ROW_TEXT_HELP): the key signature applies, so in
 * D♭ major "B4" is B♭; write "Bn4" for a printed natural. "|" separates bars; every
 * system's lines must have the same number of bars. Lyrics are syllables in order over
 * the voice's notes (rests and chord notes skipped); end a syllable with "-" when the
 * word goes on. Lines starting with "#" are comments.
 */
import { clampKey } from './score';
import { layWords, syllableNotes } from './lyrics';
import { BEAT_EPS, CHOIR_VOICES, choirVoiceClef, genId, getMeasureCapacity, measureCapacity, noteDurationBeats, timeSignatureKey, type ChoirVoice, type Clef, type Measure, type Note, type Sheet, type TimeSignature } from './music';
import { parseNoteText } from './trace-text';

export const VOICE_LETTERS: Record<ChoirVoice, string> = { soprano: 'S', alto: 'A', tenor: 'T', bass: 'B' };
const LETTER_VOICES: Record<string, ChoirVoice> = { S: 'soprano', A: 'alto', T: 'tenor', B: 'bass' };
const CLEFS: Clef[] = ['treble', 'treble8', 'bass'];

/** Usual range of each voice (MIDI), generous: notes outside are worth a second look. */
const VOICE_RANGE: Record<ChoirVoice, [number, number]> = {
  soprano: [58, 84], // A#3 … C6
  alto: [53, 77], // F3 … F5
  tenor: [45, 72], // A2 … C5
  bass: [36, 65], // C2 … F4
};

export interface PageTextVoiceLine {
  voice: ChoirVoice;
  /** Bars of this system, as text. */
  bars: string[];
}

export interface PageText {
  title: string;
  keySignature: number;
  timeSignature: TimeSignature;
  pickup?: number;
  /** "staves: 2": soprano+alto on one staff, tenor+bass on the other, as hymn books print. */
  staves?: 2 | 4;
  clefs: Partial<Record<ChoirVoice, Clef>>;
  systems: PageTextVoiceLine[][];
  lyrics: Partial<Record<ChoirVoice, string>>;
  /** Lyrics of verse 2, 3… per voice: `verses.S[0]` is verse 2 ("lyrics S 2: …"). */
  verses?: Partial<Record<ChoirVoice, string[]>>;
}

/** Every lyric line of a page: verse 1 from `lyrics`, then the further verses. */
function lyricLines(page: PageText): Array<{ voice: ChoirVoice; verse: number; text: string }> {
  const lines: Array<{ voice: ChoirVoice; verse: number; text: string }> = [];
  for (const [voice, text] of Object.entries(page.lyrics) as Array<[ChoirVoice, string]>) if (text?.trim()) lines.push({ voice, verse: 1, text });
  for (const [voice, texts] of Object.entries(page.verses ?? {}) as Array<[ChoirVoice, string[]]>) {
    texts.forEach((text, index) => { if (text?.trim()) lines.push({ voice, verse: index + 2, text }); });
  }
  return lines.sort((a, b) => a.verse - b.verse || CHOIR_VOICES.indexOf(a.voice) - CHOIR_VOICES.indexOf(b.voice));
}

export interface BarProblem {
  /** Bar number as printed: 0 is a pickup bar, otherwise counting from 1. */
  bar: number;
  /** 1-based system and position in the system, to find it on the page. */
  system: number;
  position: number;
  voice?: ChoirVoice;
  message: string;
}

export const PAGE_TEXT_HELP =
  'One line per voice per system ("S: …", "A: …", "T: …", "B: …"), bars separated by "|", same bar count in every line of a system. ' +
  'Notes as printed: letter, accidental only if printed (# b n), octave (C4 = middle C); the key signature applies. ' +
  'Length :w :h :q :e :s, "." for dotted; a note without a length repeats the previous length. r = rest, C4+E4 = chord, "~" ties to the next note (B3:q.~ B3:q; the tied note takes no syllable). ' +
  'Lyrics: "lyrics S: Ma- gasz- tal- juk" (syllables in note order, "-" when the word goes on, "_" for a note that holds the syllable before, e.g. under a slur). Verse 2 and on: "lyrics S 2: …". "Úr‿s" puts two words on one note.';

// ─────────────────────────────────────────────────────────── format

export function formatPageText(page: PageText, problems: BarProblem[] = []): string {
  const lines: string[] = [
    `# Hangvilla page text. ${PAGE_TEXT_HELP}`,
    `title: ${page.title}`,
    `key: ${page.keySignature}`,
    `time: ${timeSignatureKey(page.timeSignature)}`,
  ];
  if (page.pickup) lines.push(`pickup: ${page.pickup}`);
  if (page.staves) lines.push(`staves: ${page.staves}`);
  const clefs = Object.entries(page.clefs).map(([voice, clef]) => `${VOICE_LETTERS[voice as ChoirVoice]}=${clef}`);
  if (clefs.length) lines.push(`clefs: ${clefs.join(' ')}`);
  let bar = page.pickup ? 0 : 1;
  page.systems.forEach((system, index) => {
    const count = Math.max(0, ...system.map(line => line.bars.length));
    lines.push('', `system ${index + 1}   (bars ${bar}–${bar + count - 1})`);
    for (const line of system) lines.push(`${VOICE_LETTERS[line.voice]}: ${line.bars.join(' | ')}`);
    bar += count;
  });
  const lyrics = lyricLines(page);
  if (lyrics.length) {
    lines.push('');
    for (const { voice, verse, text } of lyrics) lines.push(`lyrics ${VOICE_LETTERS[voice]}${verse > 1 ? ` ${verse}` : ''}: ${text}`);
  }
  if (problems.length) {
    lines.push('', '# Check these bars against the picture (everything else looks consistent):');
    for (const problem of problems) lines.push(`# bar ${problem.bar} (system ${problem.system}, bar ${problem.position} of it)${problem.voice ? ` ${VOICE_LETTERS[problem.voice]}` : ''}: ${problem.message}`);
  }
  return lines.join('\n') + '\n';
}

// ─────────────────────────────────────────────────────────── parse

export type PageTextResult = { ok: true; page: PageText } | { ok: false; error: string };

export function parsePageText(text: string): PageTextResult {
  const page: PageText = { title: 'Untitled', keySignature: 0, timeSignature: [4, 4], clefs: {}, systems: [], lyrics: {} };
  let system: PageTextVoiceLine[] | null = null;
  const lines = text.split(/\r?\n/);
  for (const [index, raw] of lines.entries()) {
    const line = raw.replace(/\s+#.*$/, '').trim();
    const where = `line ${index + 1}`;
    if (!line || line.startsWith('#')) continue;
    let match: RegExpExecArray | null;
    if ((match = /^title:\s*(.*)$/i.exec(line))) page.title = match[1].trim() || page.title;
    else if ((match = /^key:\s*([+-]?\d+)$/i.exec(line))) page.keySignature = clampKey(Number(match[1]));
    else if ((match = /^time:\s*(\d+)\s*\/\s*(\d+)$/i.exec(line))) page.timeSignature = [Number(match[1]), Number(match[2])];
    else if (/^time:\s*none$/i.test(line)) page.timeSignature = null;
    else if ((match = /^pickup:\s*([\d.]+)$/i.exec(line))) page.pickup = Number(match[1]) || undefined;
    else if ((match = /^staves:\s*([24])$/i.exec(line))) page.staves = Number(match[1]) as 2 | 4;
    else if ((match = /^clefs:\s*(.*)$/i.exec(line))) {
      for (const part of match[1].split(/\s+/).filter(Boolean)) {
        const [letter, clef] = part.split('=');
        const voice = LETTER_VOICES[letter?.toUpperCase()];
        if (!voice || !CLEFS.includes(clef as Clef)) return { ok: false, error: `${where}: "${part}" — write e.g. T=bass (clefs: treble, treble8, bass)` };
        page.clefs[voice] = clef as Clef;
      }
    } else if (/^system\b/i.test(line)) {
      system = [];
      page.systems.push(system);
    } else if ((match = /^lyrics\s+([SATB])\s*(\d*)\s*:\s*(.*)$/i.exec(line))) {
      const voice = LETTER_VOICES[match[1].toUpperCase()];
      const verse = Math.max(1, Math.min(20, Number(match[2]) || 1));
      const text = match[3].trim();
      if (verse === 1) page.lyrics[voice] = [page.lyrics[voice], text].filter(Boolean).join(' ');
      else {
        const verses = ((page.verses ??= {})[voice] ??= []);
        while (verses.length < verse - 1) verses.push('');
        verses[verse - 2] = [verses[verse - 2], text].filter(Boolean).join(' ');
      }
    } else if ((match = /^([SATB]):\s*(.*)$/i.exec(line))) {
      if (!system) {
        system = [];
        page.systems.push(system);
      }
      const voice = LETTER_VOICES[match[1].toUpperCase()];
      if (system.some(entry => entry.voice === voice)) return { ok: false, error: `${where}: ${match[1]} appears twice in one system (start a new one with "system")` };
      const bars = match[2].split('|').map(bar => bar.trim());
      const parsed = parseNoteText(match[2]);
      if (!parsed.ok) return { ok: false, error: `${where}: ${parsed.error}` };
      system.push({ voice, bars });
    } else {
      return { ok: false, error: `${where}: not understood: "${line.slice(0, 60)}"` };
    }
  }
  if (!page.systems.length) return { ok: false, error: 'No notes: write lines like "S: A4:q | B4:h"' };
  return { ok: true, page };
}

// ─────────────────────────────────────────────────────────── to a score

/** The page as a Hangvilla score: one staff per voice, systems joined, lyrics laid on the notes. */
export function pageTextToSheet(page: PageText): Sheet {
  const voices = CHOIR_VOICES.filter(voice => page.systems.some(system => system.some(line => line.voice === voice)));
  const staves = voices.map(voice => {
    const measures: Measure[] = [];
    for (const system of page.systems) {
      const count = Math.max(0, ...system.map(line => line.bars.length));
      const line = system.find(entry => entry.voice === voice);
      for (let index = 0; index < count; index++) measures.push({ id: genId(), notes: barNotes(line?.bars[index] ?? '') });
    }
    return { id: genId(), clef: page.clefs[voice] ?? choirVoiceClef(voice), choirVoice: voice, measures };
  });
  for (const { voice, verse, text } of lyricLines(page)) {
    const staff = staves.find(candidate => candidate.choirVoice === voice);
    if (staff) layWords(staff.measures.flatMap(measure => measure.notes), text, verse);
  }
  return {
    id: genId(),
    title: page.title,
    timeSignature: page.timeSignature,
    keySignature: page.keySignature,
    tempo: 90,
    ...(page.pickup && page.timeSignature ? { pickup: page.pickup } : {}),
    staves,
  };
}

/** How many beats a bar of page text holds (a chord counts once). */
export function barBeats(text: string): number {
  return barNotes(text).filter(note => !note.chord).reduce((sum, note) => sum + noteDurationBeats(note), 0);
}

function barNotes(text: string): Note[] {
  const parsed = parseNoteText(text);
  if (!parsed.ok) return [];
  const notes: Note[] = [];
  for (const item of parsed.items) {
    if (item.kind === 'bar') continue;
    if (item.kind === 'rest') {
      notes.push({ id: genId(), noteName: 'B', accidental: '', octave: 4, duration: item.duration, dotted: item.dotted, isRest: true });
      continue;
    }
    item.pitches.forEach((pitch, index) => notes.push({
      id: genId(),
      noteName: pitch.name,
      accidental: pitch.accidental,
      octave: pitch.octave,
      duration: item.duration,
      dotted: item.dotted,
      isRest: false,
      ...(index > 0 ? { chord: true } : {}),
      ...(item.tie ? { tie: true } : {}),
    }));
  }
  return notes;
}


// ─────────────────────────────────────────────────────────── checks

const MIDI_BASE: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/**
 * Bars worth a second look: a voice whose beats do not fill the bar, voices that
 * disagree, notes far outside the voice's range, more lyrics than notes.
 */
export function checkPage(page: PageText): BarProblem[] {
  const problems: BarProblem[] = [];
  const full = getMeasureCapacity(page.timeSignature);
  const sheetLike = { timeSignature: page.timeSignature, pickup: page.pickup };
  let barIndex = 0;
  page.systems.forEach((system, systemIndex) => {
    const count = Math.max(0, ...system.map(line => line.bars.length));
    for (const line of system) {
      if (line.bars.length !== count) {
        problems.push({ bar: number(barIndex), system: systemIndex + 1, position: 1, voice: line.voice, message: `${line.bars.length} bars, the other voices have ${count}` });
      }
    }
    for (let position = 0; position < count; position++) {
      const index = barIndex + position;
      // Without a time signature the voices can only be held against each other.
      const expected = page.timeSignature ? measureCapacity(sheetLike, index) : Math.max(0, ...system.map(line => barBeats(line.bars[position] ?? '')));
      for (const line of system) {
        const notes = barNotes(line.bars[position] ?? '');
        const beats = notes.filter(note => !note.chord).reduce((sum, note) => sum + noteDurationBeats(note), 0);
        const at = { bar: number(index), system: systemIndex + 1, position: position + 1, voice: line.voice };
        const closing = systemIndex === page.systems.length - 1 && position === count - 1 && index > 0 && beats < expected
          && system.every(other => Math.abs(barNotes(other.bars[position] ?? '').filter(note => !note.chord).reduce((sum, note) => sum + noteDurationBeats(note), 0) - beats) < BEAT_EPS);
        if (closing) continue; // A short final bar in every voice: the end completing a pickup.
        if (Math.abs(beats - expected) > BEAT_EPS) {
          const hint = index === 0 && !page.pickup && beats < full ? ' (a pickup bar? add "pickup: ' + beats + '")' : '';
          problems.push({ ...at, message: page.timeSignature ? `${fmt(beats)} beats, the bar needs ${fmt(expected)}${hint}` : `${fmt(beats)} beats, another voice has ${fmt(expected)}` });
        }
        const [low, high] = VOICE_RANGE[line.voice];
        for (const note of notes) {
          if (note.isRest) continue;
          const midi = 12 * (note.octave + 1) + MIDI_BASE[note.noteName];
          if (midi < low - 2 || midi > high + 2) problems.push({ ...at, message: `${note.noteName}${note.accidental}${note.octave} is unusual for this voice (a stray mark?)` });
        }
      }
    }
    barIndex += count;
  });
  for (const { voice, verse, text } of lyricLines(page)) {
    const syllables = text.split(/\s+/).filter(Boolean).length;
    const notes = syllableNotes(page.systems.flatMap(system => system.filter(line => line.voice === voice).flatMap(line => line.bars.flatMap(bar => barNotes(bar))))).length;
    if (syllables > notes) problems.push({ bar: number(0), system: 1, position: 1, voice, message: `${verse > 1 ? `verse ${verse}: ` : ''}${syllables} lyric syllables but only ${notes} notes` });
  }
  return problems;

  function number(index: number): number {
    return page.pickup ? index : index + 1;
  }
}

function fmt(beats: number): string {
  return Number.isInteger(beats) ? String(beats) : beats.toFixed(2).replace(/0+$/, '');
}
