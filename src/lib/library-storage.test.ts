import { describe, expect, test } from 'bun:test';
import { createNewSheet, type Sheet } from './music';
import { JOURNAL_KEY, createBrowserLibrary, createFileLibrary } from './library-storage';
import type { OpfsDirectory, OpfsFile } from './trace-storage';
import { WORKSPACE_STORAGE_KEY, saveWorkspace, type WorkspaceStorage } from './workspace-storage';

class FakeDirectory implements OpfsDirectory {
  dirs = new Map<string, FakeDirectory>();
  files = new Map<string, string>();
  /** Fail the next write of a file with this name (an interrupted save). */
  failOn: string | null = null;

  async getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<OpfsDirectory> {
    let dir = this.dirs.get(name);
    if (!dir) {
      if (!options?.create) throw Object.assign(new Error('missing'), { name: 'NotFoundError' });
      dir = new FakeDirectory();
      this.dirs.set(name, dir);
    }
    return dir;
  }

  async getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFile> {
    if (!this.files.has(name) && !options?.create) throw Object.assign(new Error('missing'), { name: 'NotFoundError' });
    return {
      getFile: async () => new Blob([this.files.get(name) ?? '']),
      createWritable: async () => {
        let pending = '';
        return {
          write: async (data: Blob | string) => { pending = typeof data === 'string' ? data : await data.text(); },
          close: async () => {
            if (this.failOn === name) { this.failOn = null; throw new Error('disk full'); }
            this.files.set(name, pending);
          },
        };
      },
    };
  }

  async removeEntry(name: string): Promise<void> {
    if (!this.files.delete(name)) throw Object.assign(new Error('missing'), { name: 'NotFoundError' });
  }

  async *keys(): AsyncIterable<string> {
    yield* this.files.keys();
  }
}

function memory(seed: Record<string, string> = {}): WorkspaceStorage & { values: Map<string, string> } {
  const values = new Map(Object.entries(seed));
  return { values, getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); } };
}

const retitle = (sheet: Sheet, title: string): Sheet => ({ ...sheet, title });

describe('library files', () => {
  test('scores in browser storage move into files the first time', async () => {
    const storage = memory();
    const [a, b] = [createNewSheet('Csendes éj'), createNewSheet('Magasztaljuk')];
    saveWorkspace([a, b], b.id, storage);
    const root = new FakeDirectory();

    const library = await createFileLibrary(async () => root, storage).load();

    expect(library.sheets.map(sheet => sheet.title)).toEqual(['Csendes éj', 'Magasztaljuk']);
    expect(library.currentSheetId).toBe(b.id);
    expect([...root.dirs.get('scores')!.files.keys()].sort()).toEqual([`${a.id}.json`, `${b.id}.json`].sort());
    expect(root.files.has('library.json')).toBe(true);
  });

  test('a save writes only the score that changed, and removes deleted ones', async () => {
    const storage = memory();
    const root = new FakeDirectory();
    const store = createFileLibrary(async () => root, storage);
    const first = await store.load();
    const [a] = first.sheets;
    const b = createNewSheet('Second');
    await store.save([a, b], a.id, {});
    const scores = root.dirs.get('scores')!;
    const untouched = scores.files.get(`${a.id}.json`);
    scores.files.set(`${a.id}.json`, `${untouched} `); // would be overwritten if written again

    const renamed = retitle(b, 'Second, renamed');
    await store.save([a, renamed], renamed.id, { [b.id]: 42 });
    expect(scores.files.get(`${a.id}.json`)).toBe(`${untouched} `);
    expect(JSON.parse(scores.files.get(`${b.id}.json`)!).title).toBe('Second, renamed');

    await store.save([renamed], renamed.id, {});
    expect([...scores.files.keys()]).toEqual([`${b.id}.json`]);

    const reopened = await createFileLibrary(async () => root, memory()).load();
    expect(reopened.sheets.map(sheet => sheet.title)).toEqual(['Second, renamed']);
  });

  test('changes journaled while the page closed are laid over the files', async () => {
    const storage = memory();
    const root = new FakeDirectory();
    const store = createFileLibrary(async () => root, storage);
    const { sheets: [a] } = await store.load();
    const b = createNewSheet('Kept');
    await store.save([a, b], a.id, {});
    await new Promise(resolve => setTimeout(resolve, 2));

    // The page closes right after an edit: only the journal is written.
    const edited = retitle(a, 'Edited while closing');
    store.journal([b, edited], edited.id);
    expect(JSON.parse(storage.values.get(JOURNAL_KEY)!).sheets).toHaveLength(1);

    const reopened = await createFileLibrary(async () => root, storage).load();
    expect(reopened.sheets.map(sheet => sheet.title)).toEqual(['Kept', 'Edited while closing']);
    expect(reopened.currentSheetId).toBe(edited.id);
    // …and the files have caught up, so the journal is not needed again.
    const again = await createFileLibrary(async () => root, memory()).load();
    expect(again.sheets.map(sheet => sheet.title)).toEqual(['Kept', 'Edited while closing']);
  });

  test('a journal older than the files is ignored', async () => {
    const storage = memory();
    const root = new FakeDirectory();
    const store = createFileLibrary(async () => root, storage);
    const { sheets: [a] } = await store.load();
    store.journal([retitle(a, 'Stale')], a.id);
    await new Promise(resolve => setTimeout(resolve, 2));
    await store.save([retitle(a, 'Final')], a.id, {});

    const reopened = await createFileLibrary(async () => root, storage).load();
    expect(reopened.sheets[0].title).toBe('Final');
  });

  test('an interrupted save loses no score', async () => {
    const root = new FakeDirectory();
    const store = createFileLibrary(async () => root, memory());
    const { sheets: [a] } = await store.load();
    const b = createNewSheet('New score');
    root.failOn = 'library.json';
    await expect(store.save([a, b], b.id, {})).rejects.toThrow('disk full');

    // The index was not written, but the new score's file is there and is found.
    const reopened = await createFileLibrary(async () => root, memory()).load();
    expect(reopened.sheets.map(sheet => sheet.title).sort()).toEqual([a.title, 'New score'].sort());
  });

  test('remembers when each score was changed', async () => {
    const root = new FakeDirectory();
    const store = createFileLibrary(async () => root, memory());
    const { sheets: [a] } = await store.load();
    await store.save([a], a.id, { [a.id]: 1234 });
    expect((await createFileLibrary(async () => root, memory()).load()).changed[a.id]).toBe(1234);
  });
});

describe('library in browser storage', () => {
  test('keeps the whole workspace in one value', async () => {
    const storage = memory();
    const store = createBrowserLibrary(storage);
    const { sheets: [a] } = await store.load();
    store.journal([retitle(a, 'Only here')], a.id);
    expect(JSON.parse(storage.values.get(WORKSPACE_STORAGE_KEY)!).sheets[0].title).toBe('Only here');
    expect((await createBrowserLibrary(storage).load()).sheets[0].title).toBe('Only here');
  });
});
