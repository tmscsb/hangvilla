import { describe, expect, test } from 'bun:test';
import { createNewSheet } from './music';
import {
  LEGACY_WORKSPACE_STORAGE_KEY,
  WORKSPACE_STORAGE_KEY,
  loadWorkspace,
  normalizeWorkspace,
  saveWorkspace,
  type WorkspaceStorage,
} from './workspace-storage';

function memoryStorage(seed: Record<string, string> = {}): WorkspaceStorage & { values: Map<string, string> } {
  const values = new Map(Object.entries(seed));
  return {
    values,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
  };
}

describe('workspace storage', () => {
  test('migrates legacy score arrays and restores a valid score', () => {
    const legacy = createNewSheet('Legacy');
    legacy.staves = legacy.staves.slice(0, 1);
    delete legacy.staves[0].choirVoice;
    const storage = memoryStorage({ [LEGACY_WORKSPACE_STORAGE_KEY]: JSON.stringify([legacy]) });

    const workspace = loadWorkspace(storage);

    expect(workspace.version).toBe(2);
    expect(workspace.sheets[0].title).toBe('Legacy');
    expect(workspace.sheets[0].staves[0].choirVoice).toBe('soprano');
    expect(storage.values.has(WORKSPACE_STORAGE_KEY)).toBe(true);
  });

  test('falls back safely when stored data is corrupt', () => {
    const storage = memoryStorage({ [WORKSPACE_STORAGE_KEY]: '{not json' });
    const workspace = loadWorkspace(storage);
    expect(workspace.sheets).toHaveLength(1);
    expect(workspace.sheets[0].staves.map(staff => staff.choirVoice)).toEqual([
      'soprano', 'alto', 'tenor', 'bass',
    ]);
  });

  test('recovers from a corrupt current record using the legacy score', () => {
    const legacy = createNewSheet('Recovered');
    const storage = memoryStorage({
      [WORKSPACE_STORAGE_KEY]: '{not json',
      [LEGACY_WORKSPACE_STORAGE_KEY]: JSON.stringify([legacy]),
    });
    expect(loadWorkspace(storage).sheets[0].title).toBe('Recovered');
  });

  test('returns a migrated score even when the migration write is blocked', () => {
    const legacy = createNewSheet('Read only');
    const values = new Map([[LEGACY_WORKSPACE_STORAGE_KEY, JSON.stringify([legacy])]]);
    const storage: WorkspaceStorage = {
      getItem: key => values.get(key) ?? null,
      setItem: () => { throw new Error('quota'); },
    };
    expect(loadWorkspace(storage).sheets[0].title).toBe('Read only');
  });

  test('restores the current score id and clamps invalid values', () => {
    const one = createNewSheet('One');
    const two = createNewSheet('Two');
    two.tempo = 999;
    const workspace = normalizeWorkspace({ sheets: [one, two], currentSheetId: two.id });
    expect(workspace.currentSheetId).toBe(two.id);
    expect(workspace.sheets[1].tempo).toBe(300);
  });

  test('writes one canonical versioned record', () => {
    const storage = memoryStorage();
    const sheet = createNewSheet('Saved');
    saveWorkspace([sheet], sheet.id, storage);
    const saved = JSON.parse(storage.values.get(WORKSPACE_STORAGE_KEY) ?? '{}');
    expect(saved.version).toBe(2);
    expect(saved.currentSheetId).toBe(sheet.id);
    expect(saved.sheets[0].title).toBe('Saved');
  });

  test('preserves the choir identity of a merged second voice', () => {
    const sheet = createNewSheet('Two voices');
    sheet.staves = [{
      ...sheet.staves[0],
      voice2Clef: 'treble',
      voice2ChoirVoice: 'alto',
    }];

    const workspace = normalizeWorkspace({ sheets: [sheet], currentSheetId: sheet.id });

    expect(workspace.sheets[0].staves[0].voice2Clef).toBe('treble');
    expect(workspace.sheets[0].staves[0].voice2ChoirVoice).toBe('alto');
  });
});
