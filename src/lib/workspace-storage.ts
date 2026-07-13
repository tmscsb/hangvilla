import {
  createEmptyMeasure,
  createEmptyStaff,
  createNewSheet,
  genId,
  inferredChoirVoice,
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

export const WORKSPACE_STORAGE_KEY = 'hangvilla-workspace-v2';
export const LEGACY_WORKSPACE_STORAGE_KEY = 'hangvilla-v1';
export const WORKSPACE_VERSION = 2 as const;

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
const CLEFS = new Set<Clef>(['treble', 'bass']);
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
    voice: value.voice === 2 ? 2 : value.voice === 1 ? 1 : undefined,
  };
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

  return {
    id: normalizedId(value.id),
    clef: CLEFS.has(value.clef as Clef) ? value.clef as Clef : choirVoice === 'bass' ? 'bass' : 'treble',
    measures,
    choirVoice,
    voice2ChoirVoice,
    groupId: typeof value.groupId === 'string' && value.groupId ? value.groupId : undefined,
    splitAt: typeof value.splitAt === 'number' && value.splitAt >= 0 ? Math.trunc(value.splitAt) : undefined,
    splitClef: CLEFS.has(value.splitClef as Clef) ? value.splitClef as Clef : undefined,
    voice2Clef: CLEFS.has(value.voice2Clef as Clef) ? value.voice2Clef as Clef : undefined,
  };
}

export function normalizeSheet(value: unknown, fallbackTitle = 'Untitled'): Sheet {
  if (!isRecord(value)) return createNewSheet(fallbackTitle);

  const rawSignature = Array.isArray(value.timeSignature) ? value.timeSignature : [];
  const numerator = Math.max(1, Math.min(32, Math.trunc(finiteNumber(rawSignature[0], 4))));
  const denominatorValue = Math.trunc(finiteNumber(rawSignature[1], 4));
  const denominator = [1, 2, 4, 8, 16].includes(denominatorValue) ? denominatorValue : 4;
  const staves = Array.isArray(value.staves) && value.staves.length
    ? value.staves.map(normalizeStaff)
    : createNewSheet(fallbackTitle).staves;

  return {
    id: normalizedId(value.id),
    title: typeof value.title === 'string' && value.title.trim() ? value.title.trim() : fallbackTitle,
    timeSignature: [numerator, denominator],
    keySignature: Math.max(-7, Math.min(7, Math.trunc(finiteNumber(value.keySignature, 0)))),
    tempo: Math.max(20, Math.min(300, Math.trunc(finiteNumber(value.tempo, 120)))),
    staves,
  };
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
