import {
  createEmptyMeasure,
  createEmptyStaff,
  createNewSheet,
  genId,
  inferredChoirVoice,
  choirVoiceClef,
  type Accidental,
  type ChoirVoice,
  type Clef,
  type Duration,
  type Measure,
  type Note,
  type NoteName,
  type Sheet,
  type Staff,
} from '$lib/music';
import { equalizeMeasureCounts } from '$lib/editor';

export const WORKSPACE_STORAGE_KEY = 'hangvilla-workspace-v2';
export const LEGACY_WORKSPACE_STORAGE_KEY = 'hangvilla-v1';
export const WORKSPACE_VERSION = 3 as const;

export interface StoredWorkspace {
  version: typeof WORKSPACE_VERSION;
  currentSheetId: string;
  sheets: Sheet[];
  updatedAt: number;
}

export interface WorkspaceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

const NOTE_NAMES = new Set<NoteName>(['C', 'D', 'E', 'F', 'G', 'A', 'B']);
const ACCIDENTALS = new Set<Accidental>(['', '#', 'b', 'n']);
const DURATIONS = new Set<Duration>(['1', '2', '4', '8', '16']);
const CLEFS = new Set<Clef>(['treble', 'treble8', 'bass']);
const CHOIR_VOICES = new Set<ChoirVoice>(['soprano', 'alto', 'tenor', 'bass']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function finiteNumber(value: unknown, fallback: number): number {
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
      ? { lyric: value.lyric.trim().slice(0, 40) }
      : {}),
    ...normalizedVerses(value),
  };
}

/** Lyrics of verse 2, 3… (strings, at most 20 verses; trailing empty ones dropped). */
function normalizedVerses(value: Record<string, unknown>): { verses?: string[] } {
  if (!Array.isArray(value.verses) || value.isRest === true) return {};
  const verses = value.verses.slice(0, 19).map(text => (typeof text === 'string' ? text.trim().slice(0, 40) : ''));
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
  };
}

function normalizeStaff(value: unknown, staffIndex: number): Staff {
  if (!isRecord(value)) {
    const voice = inferredChoirVoice(staffIndex);
    return createEmptyStaff(voice === 'bass' ? 'bass' : 'treble', voice);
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
  if (typeof value.name === 'string' && value.name.trim()) staff.name = value.name.trim().slice(0, 40);
  if (voice2ChoirVoice) staff.voice2ChoirVoice = voice2ChoirVoice;
  if (CLEFS.has(value.voice2Clef as Clef)) staff.voice2Clef = value.voice2Clef as Clef;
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

  const rawSignature = Array.isArray(value.timeSignature) ? value.timeSignature : [];
  const numerator = Math.max(1, Math.min(32, Math.trunc(finiteNumber(rawSignature[0], 4))));
  const denominatorValue = Math.trunc(finiteNumber(rawSignature[1], 4));
  const denominator = [1, 2, 4, 8, 16].includes(denominatorValue) ? denominatorValue : 4;
  const rawStaves = Array.isArray(value.staves) ? value.staves : [];
  const staves = rawStaves.length
    ? migrateLegacyRows(rawStaves, rawStaves.map(normalizeStaff))
    : createNewSheet(fallbackTitle).staves;

  const pickup = finiteNumber(value.pickup, 0);
  return equalizeMeasureCounts({
    ...(pickup > 0 && pickup < (numerator / denominator) * 4 ? { pickup } : {}),
    ...(value.sharedLyrics === 'between' || value.sharedLyrics === 'between-and-below' ? { sharedLyrics: value.sharedLyrics } : {}),
    id: normalizedId(value.id),
    title: typeof value.title === 'string' && value.title.trim() ? value.title.trim() : fallbackTitle,
    timeSignature: [numerator, denominator],
    keySignature: Math.max(-7, Math.min(7, Math.trunc(finiteNumber(value.keySignature, 0)))),
    tempo: Math.max(20, Math.min(300, Math.trunc(finiteNumber(value.tempo, 120)))),
    staves,
  });
}

export function normalizeWorkspace(value: unknown): StoredWorkspace {
  const record = isRecord(value) ? value : {};
  const rawSheets = Array.isArray(record.sheets)
    ? record.sheets
    : Array.isArray(value) ? value : [];
  const sheets = rawSheets.length
    ? rawSheets.map((sheet, index) => normalizeSheet(sheet, `Sheet ${index + 1}`))
    : [createNewSheet('First Sheet')];
  const requestedId = typeof record.currentSheetId === 'string' ? record.currentSheetId : '';
  const currentSheetId = sheets.some(sheet => sheet.id === requestedId) ? requestedId : sheets[0].id;

  return {
    version: WORKSPACE_VERSION,
    currentSheetId,
    sheets,
    updatedAt: finiteNumber(record.updatedAt, Date.now()),
  };
}

export function loadWorkspace(storage?: WorkspaceStorage): StoredWorkspace {
  const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  if (!target) return normalizeWorkspace(null);

  try {
    const current = target.getItem(WORKSPACE_STORAGE_KEY);
    if (current) {
      try {
        return normalizeWorkspace(JSON.parse(current));
      } catch {
        // Fall through to the legacy store if the current value is corrupt.
      }
    }

    const legacy = target.getItem(LEGACY_WORKSPACE_STORAGE_KEY);
    if (!legacy) return normalizeWorkspace(null);

    let migrated: StoredWorkspace;
    try {
      migrated = normalizeWorkspace(JSON.parse(legacy));
    } catch {
      return normalizeWorkspace(null);
    }

    try {
      target.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify(migrated));
    } catch {
      // The recovered score is still useful when the migration write is blocked.
    }
    return migrated;
  } catch {
    // A corrupt or unavailable browser store must not prevent the editor from opening.
  }

  return normalizeWorkspace(null);
}

export function saveWorkspace(
  sheets: Sheet[],
  currentSheetId: string,
  storage?: WorkspaceStorage,
): StoredWorkspace {
  const workspace = normalizeWorkspace({
    version: WORKSPACE_VERSION,
    currentSheetId,
    sheets,
    updatedAt: Date.now(),
  });
  const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  if (target) target.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify(workspace));
  return workspace;
}
