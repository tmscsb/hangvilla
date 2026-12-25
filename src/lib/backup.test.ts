import { describe, expect, test } from 'bun:test';
import { backupFileName, mergeBackup, readBackup, writeBackup } from './backup';
import { createNewSheet } from './music';

describe('backup', () => {
  test('brings back what is missing and never replaces what is here', () => {
    const [a, b, c] = ['A', 'B', 'C'].map(createNewSheet);
    const backup = readBackup(writeBackup([a, b, c]))!;
    expect(backup.map(sheet => sheet.title)).toEqual(['A', 'B', 'C']);

    const edited = { ...b, tempo: b.tempo + 10 };
    const { added, present } = mergeBackup([a, edited], backup);
    expect(present).toBe(1);
    expect(added.map(sheet => sheet.title)).toEqual(['B (from backup)', 'C']);
    expect(added[0].id).not.toBe(b.id);
    expect(added[1].id).toBe(c.id);

    expect(mergeBackup([a, edited, ...added], backup)).toEqual({ added: [], present: 3 });
  });

  test('other files are not backups', () => {
    expect(readBackup('{"staves":[]}')).toBeNull();
    expect(readBackup('not json')).toBeNull();
  });

  test('the file is named after the day', () => {
    expect(backupFileName(new Date(2026, 0, 5))).toBe('hangvilla-backup-2026-01-05.json');
  });
});
