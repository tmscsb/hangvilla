import { beforeAll, describe, expect, test } from 'bun:test';
import type { AppState as AppStateType } from './state.svelte';
import { createBrowserLibrary } from './library-storage';
import { createNewSheet } from './music';
import type { WorkspaceStorage } from './workspace-storage';

// Outside Svelte's compiler the runes are plain values, which is all these tests need.
let AppState: typeof AppStateType;
beforeAll(async () => {
  const plain = <T>(value?: T) => value;
  Object.assign(globalThis, { $state: Object.assign(plain, { raw: plain }), $derived: Object.assign(plain, { by: <T>(fn: () => T) => fn() }) });
  ({ AppState } = await import('./state.svelte'));
});

function memory(): WorkspaceStorage {
  const values = new Map<string, string>();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); }, removeItem: key => { values.delete(key); } };
}

async function opened() {
  const library = createBrowserLibrary(memory());
  const app = new AppState({ version: 3, currentSheetId: '', sheets: [createNewSheet('First')], updatedAt: 0 });
  await app.open(library);
  return { app, library };
}

const titles = (app: AppStateType) => app.sheets.map(sheet => sheet.title);

describe('the list of scores', () => {
  test('undo and redo never take a score away', async () => {
    const { app } = await opened();
    const opening = app.currentSheet.tempo;
    app.setTempo(70);
    const [first] = app.sheets;
    const scan = app.addImportedSheet(createNewSheet('Scanned'));
    expect(app.canUndo).toBe(false); // nothing was changed in the new score yet
    app.undo();
    expect(titles(app)).toEqual([first.title, 'Scanned']);

    app.setTempo(100);
    app.undo();
    app.undo();
    expect(app.currentSheetId).toBe(scan.id);
    expect(app.currentSheet.tempo).toBe(scan.tempo);
    app.redo();
    expect(app.currentSheet.tempo).toBe(100);

    // Each score has its own steps, still there when it is opened again.
    app.selectSheet(first.id);
    app.undo();
    expect(app.currentSheet.tempo).toBe(opening);
    expect(app.sheets.find(sheet => sheet.id === scan.id)!.tempo).toBe(100);
    expect(app.sheets).toHaveLength(2);
  });

  test('a score just read is saved at once', async () => {
    const { app, library } = await opened();
    app.addImportedSheet(createNewSheet('Scanned'));
    expect((await library.load()).sheets.map(sheet => sheet.title)).toContain('Scanned');
  });

  test('a deleted score can be brought back', async () => {
    const { app } = await opened();
    const scan = app.addImportedSheet(createNewSheet('Scanned'));
    await app.deleteSheet(scan.id);
    expect(titles(app)).not.toContain('Scanned');
    expect(app.deletedScores.map(entry => entry.sheet.title)).toEqual(['Scanned']);
    await app.restoreSheet(scan.id);
    expect(titles(app)).toContain('Scanned');
    expect(app.deletedScores).toEqual([]);
    await app.deleteSheet(app.sheets[0].id);
    await app.deleteSheet(app.sheets[0].id);
    expect(app.sheets).toHaveLength(1); // the last one stays
  });
});
