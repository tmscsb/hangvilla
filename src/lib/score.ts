/**
 * The Score module: what a valid score is. Its limits (tempo, key, names, lyrics,
 * verses) and `normalizeSheet`, which turns anything read from outside (saved
 * workspaces, files, share links, clipboard) into a valid score. Every place that reads
 * or edits a score uses these, so a rule or a new field has one home.
 */
import { normalizePageLayout } from './page-layout';
import {
  createEmptyMeasure,
  createEmptyStaff,
  createNewSheet,
  genId,
  inferredChoirVoice,
  choirVoiceClef,
  CHOIR_VOICES as CHOIR_VOICE_LIST,
  DYNAMICS,
  MARKS,
  barChanges,
  type Accidental,
  type BarChanges,
  type ChoirVoice,
  type Clef,
  type Duration,
  type Dynamic,
  type Expression,
  type Measure,
  type Note,
  type NoteName,
  type Sheet,
  type Staff,
  type TimeSignature,
} from '$lib/music';
import { equalizeMeasureCounts } from '$lib/editor';

export const TEMPO_MIN = 20;
export const TEMPO_MAX = 300;
export const DEFAULT_TEMPO = 120;
export const KEY_MIN = -7;
export const KEY_MAX = 7;
/** Longest staff name and lyric syllable kept. */
export const NAME_MAX = 40;
export const LYRIC_MAX = 40;
/** Longest words above the staff, and composer or lyricist, kept. */
export const TEXT_MAX = 60;
/** Highest ending number (1st, 2nd…) kept. */
export const ENDING_MAX = 9;
/** Most verses a note carries (verse 1 in `lyric`, the rest in `verses`). */
export const VERSES_MAX = 20;

export function clampTempo(bpm: number): number {
  return Math.max(TEMPO_MIN, Math.min(TEMPO_MAX, Math.trunc(bpm)));
}

export function clampKey(fifths: number): number {
  return Math.max(KEY_MIN, Math.min(KEY_MAX, Math.trunc(fifths)));
}

/** A staff name as kept: trimmed, at most NAME_MAX characters ('' = none). */
export function cleanName(name: string): string {
  return name.trim().slice(0, NAME_MAX);
}

/** A lyric syllable as kept: trimmed, at most LYRIC_MAX characters. */
export function cleanLyric(text: string): string {
  return text.trim().slice(0, LYRIC_MAX);
}

/** Words above the staff, or a composer, as kept ('' = none). */
export function cleanText(text: unknown): string {
  return typeof text === 'string' ? text.replace(/\s+/g, ' ').trim().slice(0, TEXT_MAX) : '';
}

/** The marks, dynamics, slurs, hairpins and words of a note, whatever is readable of them. */
export function normalizeExpression(value: Record<string, unknown>): Expression {
  const marks = Array.isArray(value.marks) ? MARKS.filter(mark => (value.marks as unknown[]).includes(mark)) : [];
  const text = cleanText(value.text);
  return {
    ...(marks.length ? { marks } : {}),
    ...(DYNAMICS.includes(value.dynamic as Dynamic) ? { dynamic: value.dynamic as Dynamic } : {}),
    ...(value.hairpinStart === 'cresc' || value.hairpinStart === 'dim' ? { hairpinStart: value.hairpinStart } : {}),
    ...(value.hairpinStop === true ? { hairpinStop: true } : {}),
    ...(value.slurStart === true ? { slurStart: true } : {}),
    ...(value.slurStop === true ? { slurStop: true } : {}),
    ...(text ? { text } : {}),
  };
}

export function normalizeEnding(value: unknown): number | undefined {
  const ending = Math.trunc(finiteNumber(value, 0));
  return ending >= 1 && ending <= ENDING_MAX ? ending : undefined;
}

/** A time signature as kept: null for none, undefined when there is nothing readable. */
export function normalizeTimeSignature(value: unknown): TimeSignature | undefined {
  if (value === null) return null;
  if (!Array.isArray(value)) return undefined;
  const beats = Math.max(1, Math.min(32, Math.trunc(finiteNumber(value[0], 4))));
  const unit = Math.trunc(finiteNumber(value[1], 4));
  return [beats, [1, 2, 4, 8, 16].includes(unit) ? unit : 4];
}

/** The changes of key, time and tempo of a bar, whatever is readable of them. */
export function normalizeBarChanges(value: Record<string, unknown>): BarChanges {
  const time = normalizeTimeSignature(value.timeChange);
  return {
    ...(typeof value.keyChange === 'number' && Number.isFinite(value.keyChange) ? { keyChange: clampKey(value.keyChange) } : {}),
    ...(time !== undefined ? { timeChange: time } : {}),
    ...(typeof value.tempoChange === 'number' && Number.isFinite(value.tempoChange) ? { tempoChange: clampTempo(value.tempoChange) } : {}),
  };
}

const NOTE_NAMES = new Set<NoteName>(['C', 'D', 'E', 'F', 'G', 'A', 'B']);
const ACCIDENTALS = new Set<Accidental>(['', '#', 'b', 'n']);
const DURATIONS = new Set<Duration>(['1', '2', '4', '8', '16']);
const CLEFS = new Set<Clef>(['treble', 'treble8', 'bass']);
const CHOIR_VOICES = new Set<ChoirVoice>(CHOIR_VOICE_LIST);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function normalizedId(value: unknown): string {
  return typeof value === 'string' && value.trim() ? value : genId();
}

function normalizeNote(value: unknown): Note | null {
  if (!isRecord(value)) return null;
  const noteName = NOTE_NAMES.has(value.noteName as NoteName) ? value.noteName as NoteName : null;
  const duration = DURATIONS.has(value.duration as Duration) ? value.duration as Duration : null;
  if (!noteName || !duration) return null;

  return {
    id: normalizedId(value.id),
    noteName,
    accidental: ACCIDENTALS.has(value.accidental as Accidental) ? value.accidental as Accidental : '',
    octave: Math.max(-1, Math.min(9, Math.trunc(finiteNumber(value.octave, 4)))),
    duration,
    dotted: value.dotted === true,
    isRest: value.isRest === true,
    chord: value.chord === true || undefined,
    voice: value.voice === 2 ? 2 : undefined,
    ...(value.tie === true && value.isRest !== true ? { tie: true } : {}),
    ...(value.triplet === true ? { triplet: true } : {}),
    ...(typeof value.lyric === 'string' && value.lyric.trim() && value.isRest !== true
      ? { lyric: cleanLyric(value.lyric) }
      : {}),
    ...normalizedVerses(value),
    ...normalizeExpression(value),
  };
}

/** Lyrics of verse 2, 3… (strings, at most 20 verses; trailing empty ones dropped). */
function normalizedVerses(value: Record<string, unknown>): { verses?: string[] } {
  if (!Array.isArray(value.verses) || value.isRest === true) return {};
  const verses = value.verses.slice(0, VERSES_MAX - 1).map(text => (typeof text === 'string' ? cleanLyric(text) : ''));
  while (verses.length && !verses[verses.length - 1]) verses.pop();
  return verses.length ? { verses } : {};
}

function normalizeMeasure(value: unknown): Measure {
  if (!isRecord(value)) return createEmptyMeasure();
  const notes = Array.isArray(value.notes)
    ? value.notes.map(normalizeNote).filter((note): note is Note => !!note)
    : [];
  return {
    id: normalizedId(value.id),
    notes,
    repeatStart: value.repeatStart === true || undefined,
    repeatEnd: value.repeatEnd === true || undefined,
    ...(normalizeEnding(value.ending) ? { ending: normalizeEnding(value.ending) } : {}),
    ...(value.doubleBar === true ? { doubleBar: true } : {}),
    ...normalizeBarChanges(value),
  };
}

/** Every staff with the changes of the first one, and none on the first bar: what the score opens with is said there by its own fields. */
function withSharedChanges(sheet: Sheet): Sheet {
  const lead = sheet.staves[0]?.measures ?? [];
  if (!sheet.staves.some(staff => staff.measures.some(measure => Object.keys(barChanges(measure)).length))) return sheet;
  return {
    ...sheet,
    staves: sheet.staves.map(staff => ({
      ...staff,
      measures: staff.measures.map((measure, index) => {
        const { keyChange: _key, timeChange: _time, tempoChange: _tempo, ...rest } = measure;
        return { ...rest, ...(index > 0 ? barChanges(lead[index]) : {}) };
      }),
    })),
  };
}

function normalizeStaff(value: unknown, staffIndex: number): Staff {
  if (!isRecord(value)) {
    const voice = inferredChoirVoice(staffIndex);
    return createEmptyStaff(voice ? choirVoiceClef(voice) : 'treble', voice);
  }

  const measures = Array.isArray(value.measures) && value.measures.length
    ? value.measures.map(normalizeMeasure)
    : [createEmptyMeasure()];
  const choirVoice = CHOIR_VOICES.has(value.choirVoice as ChoirVoice)
    ? value.choirVoice as ChoirVoice
    : inferredChoirVoice(staffIndex);
  const voice2ChoirVoice = CHOIR_VOICES.has(value.voice2ChoirVoice as ChoirVoice)
    ? value.voice2ChoirVoice as ChoirVoice
    : undefined;

  const staff: Staff = {
    id: normalizedId(value.id),
    clef: CLEFS.has(value.clef as Clef) ? value.clef as Clef : choirVoice ? choirVoiceClef(choirVoice) : 'treble',
    measures,
    choirVoice,
  };
  if (typeof value.name === 'string' && value.name.trim()) staff.name = cleanName(value.name);
  if (voice2ChoirVoice) staff.voice2ChoirVoice = voice2ChoirVoice;
  if (CLEFS.has(value.voice2Clef as Clef)) staff.voice2Clef = value.voice2Clef as Clef;
  if (voice2ChoirVoice || CLEFS.has(value.voice2Clef as Clef)) {
    if (CLEFS.has(value.voice1Clef as Clef) && value.voice1Clef !== staff.clef) staff.voice1Clef = value.voice1Clef as Clef;
    if (typeof value.voice2Name === 'string' && value.voice2Name.trim()) staff.voice2Name = cleanName(value.voice2Name);
  }
  return staff;
}

/**
 * Older versions rendered every staff as its own row and played unlinked rows one
 * after another. Rows that were linked into identical repeated blocks (e.g. a
 * piano grand staff written as several systems) are joined into continuous
 * staves; everything else becomes simultaneous parts.
 */
function migrateLegacyRows(rawStaves: unknown[], staves: Staff[]): Staff[] {
  const groupIds = rawStaves.map(raw => isRecord(raw) && typeof raw.groupId === 'string' && raw.groupId ? raw.groupId : null);
  if (!groupIds.some(Boolean)) return staves;

  const blocks: Staff[][] = [];
  staves.forEach((staff, index) => {
    const groupId = groupIds[index];
    const previous = blocks[blocks.length - 1];
    if (groupId && index > 0 && groupIds[index - 1] === groupId && previous) previous.push(staff);
    else blocks.push([staff]);
  });

  const size = blocks[0]?.length ?? 0;
  const clefPattern = (block: Staff[]) => block.map(staff => staff.clef).join(',');
  const sequential = blocks.length > 1
    && size > 1
    && blocks.every(block => block.length === size && clefPattern(block) === clefPattern(blocks[0]));
  if (!sequential) return staves;

  return blocks[0].map((staff, row) => {
    const measures: Measure[] = [];
    for (const block of blocks) {
      const length = Math.max(...block.map(candidate => candidate.measures.length));
      const source = block[row].measures;
      for (let index = 0; index < length; index++) measures.push(source[index] ?? createEmptyMeasure());
    }
    return { ...staff, measures };
  });
}

export function normalizeSheet(value: unknown, fallbackTitle = 'Untitled'): Sheet {
  if (!isRecord(value)) return createNewSheet(fallbackTitle);

  // null is chosen: no time signature. Missing or broken: 4/4.
  const time = normalizeTimeSignature(value.timeSignature);
  const timeSignature: TimeSignature = time === undefined ? [4, 4] : time;
  const rawStaves = Array.isArray(value.staves) ? value.staves : [];
  const staves = rawStaves.length
    ? migrateLegacyRows(rawStaves, rawStaves.map(normalizeStaff))
    : createNewSheet(fallbackTitle).staves;

  const pickup = finiteNumber(value.pickup, 0);
  return withSharedChanges(equalizeMeasureCounts({
    ...(timeSignature && pickup > 0 && pickup < (timeSignature[0] / timeSignature[1]) * 4 ? { pickup } : {}),
    ...(value.sharedLyrics === 'between' || value.sharedLyrics === 'between-and-below' ? { sharedLyrics: value.sharedLyrics } : {}),
    ...(isRecord(value.page) ? { page: normalizePageLayout(value.page) } : {}),
    id: normalizedId(value.id),
    title: typeof value.title === 'string' && value.title.trim() ? value.title.trim() : fallbackTitle,
    ...(cleanText(value.composer) ? { composer: cleanText(value.composer) } : {}),
    ...(cleanText(value.lyricist) ? { lyricist: cleanText(value.lyricist) } : {}),
    timeSignature,
    keySignature: clampKey(finiteNumber(value.keySignature, 0)),
    tempo: clampTempo(finiteNumber(value.tempo, DEFAULT_TEMPO)),
    staves,
  }));
}
