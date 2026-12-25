import { createNewSheet, type Sheet } from '$lib/music';
import { finiteNumber, isRecord, normalizeSheet } from '$lib/score';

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
  /** Listing the keys (the real browser storage has it; optional so small fakes need not). */
  readonly length?: number;
  key?(index: number): string | null;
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
  return readStoredWorkspace(storage) ?? normalizeWorkspace(null);
}

/** The workspace kept in browser storage, or `null` when nothing (usable) is there. */
export function readStoredWorkspace(storage?: WorkspaceStorage): StoredWorkspace | null {
  const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  if (!target) return null;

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
    if (!legacy) return null;

    let migrated: StoredWorkspace;
    try {
      migrated = normalizeWorkspace(JSON.parse(legacy));
    } catch {
      return null;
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

  return null;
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
