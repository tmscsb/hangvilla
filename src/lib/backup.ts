/**
 * A backup: every score in one file, for keeping outside the browser (its storage is gone
 * with the phone, or when the browser's data is cleared). The photos are not in it.
 */
import { genId, type Sheet } from './music';
import { isRecord, normalizeSheet } from './score';

const KIND = 'hangvilla.backup';

export function writeBackup(sheets: Sheet[], savedAt = new Date()): string {
  return JSON.stringify({ kind: KIND, version: 1, savedAt: savedAt.toISOString(), sheets });
}

/** e.g. `hangvilla-backup-2026-12-26.json` */
export function backupFileName(savedAt = new Date()): string {
  const two = (value: number) => String(value).padStart(2, '0');
  return `hangvilla-backup-${savedAt.getFullYear()}-${two(savedAt.getMonth() + 1)}-${two(savedAt.getDate())}.json`;
}

/** The scores of a backup file, or null when the text is something else. */
export function readBackup(text: string): Sheet[] | null {
  try {
    const value: unknown = JSON.parse(text);
    if (!isRecord(value) || value.kind !== KIND || !Array.isArray(value.sheets)) return null;
    return value.sheets.map((sheet, index) => normalizeSheet(sheet, `Sheet ${index + 1}`));
  } catch {
    return null;
  }
}

/** What a backup adds to the scores: those missing, and its own version of those that differ. */
export function mergeBackup(sheets: Sheet[], backup: Sheet[]): { added: Sheet[]; present: number } {
  const here = new Map(sheets.map(sheet => [sheet.id, sheet]));
  const content = (sheet: Sheet) => JSON.stringify({ ...normalizeSheet(sheet), id: '' });
  const contents = new Set(sheets.map(content));
  const added: Sheet[] = [];
  let present = 0;
  for (const sheet of backup) {
    // Also the same score under another id: a backup opened twice adds nothing the second time.
    const copy = { ...sheet, title: `${sheet.title} (from backup)` };
    if (contents.has(content(sheet)) || contents.has(content(copy))) present++;
    else added.push(here.has(sheet.id) ? { ...copy, id: genId() } : sheet);
  }
  return { added, present };
}
