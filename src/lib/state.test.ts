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

describe('harmonise on a copy', () => {
  test('the copy gets the new parts and opens; the score itself is left as it was', async () => {
    const { pageTextToSheet, parsePageText } = await import('./score-text');
    const { harmonize } = await import('./harmonize');
    const read = parsePageText('title: Hymn\nkey: 0\ntime: 4/4\nS: E4:q D4:q C4:h\nA: C4:q B3:q G3:h\nT: G3:q G3:q E3:h\nB: C3:q G2:q C3:h');
    if (!read.ok) throw new Error(read.error);
    const { app } = await opened();
    app.addImportedSheet(pageTextToSheet(read.page));
    const before = JSON.stringify(app.currentSheet);
    const result = harmonize(app.currentSheet);
    if (!result.ok) throw new Error(result.error);

    const copyId = app.writeLowerPartsOnCopy(result.harmony, 'Tried on a copy');
    expect(titles(app).slice(-2)).toEqual(['Hymn', 'Hymn (harmonised)']);
    expect(app.currentSheetId).toBe(copyId);
    expect(app.currentSheet.staves.map(staff => staff.choirVoice)).toEqual(['soprano', 'alto', 'tenor', 'bass']);
    expect(JSON.stringify(app.sheets.find(sheet => sheet.title === 'Hymn'))).toBe(before);
    expect(app.canUndo).toBe(false); // nothing to undo: the original was never touched
  });
});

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
