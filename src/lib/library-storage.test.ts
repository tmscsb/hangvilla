import { describe, expect, test } from 'bun:test';
import { createNewSheet, type Sheet } from './music';
import { FILES_KEY, JOURNAL_KEY, createBrowserLibrary, createFileLibrary } from './library-storage';
import type { OpfsDirectory, OpfsFile } from './trace-storage';
import { WORKSPACE_STORAGE_KEY, saveWorkspace, type WorkspaceStorage } from './workspace-storage';

class FakeDirectory implements OpfsDirectory {
  dirs = new Map<string, FakeDirectory>();
  files = new Map<string, string>();
  /** Fail the next write of a file with this name (an interrupted save). */
  failOn: string | null = null;
  /** Nothing can be read (the device is busy, the disk is asleep…). */
  unreadable = false;

  async getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<OpfsDirectory> {
    if (this.unreadable) throw Object.assign(new Error('busy'), { name: 'InvalidStateError' });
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
  return {
    values,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: key => { values.delete(key); },
    get length() { return values.size; },
    key: index => [...values.keys()][index] ?? null,
  };
}

const later = () => new Promise(resolve => setTimeout(resolve, 3));
const titles = (sheets: Sheet[]) => sheets.map(sheet => sheet.title).sort();
const journalOf = (storage: { values: Map<string, string> }) => JSON.parse([...storage.values].find(([key]) => key.startsWith(JOURNAL_KEY))![1]);
/** A score with a note in it. */
const sung = (title: string): Sheet => {
  const sheet = createNewSheet(title);
  sheet.staves[0].measures[0].notes = [{ id: `n-${title}`, noteName: 'C', accidental: '', octave: 5, duration: '1', dotted: false, isRest: false }];
  return sheet;
};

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

  test('a save writes only the score that changed, and a deleted one is moved away', async () => {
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

    await store.remove(a);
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
    expect(journalOf(storage).sheets).toHaveLength(1);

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
    const time = Date.now() + 1234;
    await store.save([a], a.id, { [a.id]: time });
    expect((await createFileLibrary(async () => root, memory()).load()).changed[a.id]).toBe(time);
  });
});

describe('a score only goes away when it is deleted', () => {
  test('an older copy of the app that closes takes nothing with it', async () => {
    const storage = memory();
    const root = new FakeDirectory();
    const older = createFileLibrary(async () => root, storage);
    const { sheets: [first] } = await older.load();
    // A shared link opens in the browser; three songs are added there.
    const newer = createFileLibrary(async () => root, storage);
    const { sheets } = await newer.load();
    const songs = ['Scan 1', 'Scan 2', 'Scan 3'].map(sung);
    await newer.save([...sheets, ...songs], songs[0].id, {});
    await later();
    // The older copy saves without them, and then closes before its files are written.
    await older.save([retitle(first, 'Renamed')], first.id, { [first.id]: Date.now() });
    await later();
    older.journal([retitle(first, 'Renamed again')], first.id, { [first.id]: Date.now() });

    const reopened = await createFileLibrary(async () => root, storage).load();
    expect(titles(reopened.sheets)).toEqual(['Renamed again', 'Scan 1', 'Scan 2', 'Scan 3']);
    expect(root.dirs.get('scores')!.files.size).toBe(4);
  });

  test('two copies closing at once both keep their last changes', async () => {
    const storage = memory();
    const root = new FakeDirectory();
    const one = createFileLibrary(async () => root, storage);
    const { sheets: [a] } = await one.load();
    const two = createFileLibrary(async () => root, storage);
    await two.load();
    await later();
    one.journal([a, sung('From one')], a.id);
    two.journal([a, sung('From two')], a.id);
    const reopened = await createFileLibrary(async () => root, storage).load();
    expect(titles(reopened.sheets)).toEqual([a.title, 'From one', 'From two'].sort());
    // Everything is in the files now: no journal is left behind.
    expect([...storage.values.keys()].filter(key => key.startsWith(JOURNAL_KEY))).toEqual([]);
  });

  test('coming back to a copy shows what the other one saved', async () => {
    const storage = memory();
    const root = new FakeDirectory();
    const one = createFileLibrary(async () => root, storage);
    const { sheets: [a] } = await one.load();
    const two = createFileLibrary(async () => root, storage);
    const { sheets: [b] } = await two.load();
    expect(await one.refresh(() => [a])).toBeNull();
    await later();
    const scan = sung('Scan');
    await two.save([retitle(b, 'Edited there'), scan], scan.id, {});
    const refreshed = (await one.refresh(() => [a]))!;
    expect(titles(refreshed.sheets)).toEqual(['Edited there', 'Scan']);
    expect(refreshed.unsaved).toBe(false);
    expect(await one.refresh(() => refreshed.sheets)).toBeNull();
    // Deleted there: gone here too.
    await later();
    await two.remove(scan);
    expect(titles((await one.refresh(() => refreshed.sheets))!.sheets)).toEqual(['Edited there']);
  });

  test('a score changed in two copies is kept twice', async () => {
    const storage = memory();
    const root = new FakeDirectory();
    const one = createFileLibrary(async () => root, storage);
    const { sheets: [a] } = await one.load();
    const two = createFileLibrary(async () => root, storage);
    const { sheets: [b] } = await two.load();
    await later();
    await two.save([retitle(b, 'There')], b.id, {});
    const mine = retitle(a, 'Here');
    await one.save([mine], a.id, {}); // without having looked
    expect(titles((await one.refresh(() => [mine]))!.sheets)).toEqual(['Here', 'There (other version)']);

    await later();
    const again = retitle(mine, 'Here 2');
    await two.save([retitle(b, 'There 2')], b.id, {});
    const refreshed = (await one.refresh(() => [again]))!;
    expect(refreshed.unsaved).toBe(true);
    expect(titles(refreshed.sheets)).toContain('Here 2');
    expect(refreshed.sheets.some(sheet => sheet.title.startsWith('There 2'))).toBe(true);
  });

  test('files that cannot be read just now are not an empty library', async () => {
    const storage = memory();
    const root = new FakeDirectory();
    const before = createFileLibrary(async () => root, storage);
    const { sheets: [a] } = await before.load();
    await before.save([a, sung('Kept')], a.id, {});

    root.unreadable = true;
    const store = createFileLibrary(async () => root, storage);
    const loaded = await store.load();
    expect(loaded.problem).toBeTruthy();
    const work = sung('Written meanwhile');
    await expect(store.save([...loaded.sheets, work], work.id, {})).rejects.toThrow('busy');

    root.unreadable = false;
    await store.save([...loaded.sheets, work], work.id, {});
    const refreshed = (await store.refresh(() => [...loaded.sheets, work]))!;
    expect(titles(refreshed.sheets)).toEqual([a.title, 'Kept', 'Written meanwhile'].sort());
  });

  test('files that never worked here are left to the other store', async () => {
    const root = new FakeDirectory();
    root.unreadable = true;
    await expect(createFileLibrary(async () => root, memory()).load()).rejects.toThrow('busy');
  });

  test('a deleted score can be brought back, or deleted for good', async () => {
    const storage = memory();
    const root = new FakeDirectory();
    const store = createFileLibrary(async () => root, storage);
    const { sheets: [a] } = await store.load();
    const song = sung('Song');
    await store.save([a, song], a.id, {});
    await store.remove(song);
    expect(titles((await createFileLibrary(async () => root, storage).load()).sheets)).toEqual([a.title]);
    expect((await store.deleted()).map(entry => entry.sheet.title)).toEqual(['Song']);

    expect((await store.restore(song.id))!.title).toBe('Song');
    expect(await store.deleted()).toEqual([]);
    expect(titles((await createFileLibrary(async () => root, storage).load()).sheets)).toEqual([a.title, 'Song'].sort());

    await store.remove(song);
    await store.forget(song.id);
    expect(await store.deleted()).toEqual([]);
    expect(await store.restore(song.id)).toBeNull();
  });

  test('songs an earlier version lost are offered among the deleted ones, once', async () => {
    const [kept, lost] = [sung('Kept'), sung('Lost')];
    const storage = memory({ [FILES_KEY]: '1' });
    saveWorkspace([kept, lost, createNewSheet('Empty')], kept.id, storage);
    const root = new FakeDirectory();
    const scores = await root.getDirectoryHandle('scores', { create: true }) as FakeDirectory;
    scores.files.set(`${kept.id}.json`, JSON.stringify(kept));
    root.files.set('library.json', JSON.stringify({ version: 1, currentSheetId: kept.id, order: [kept.id], changed: {}, updatedAt: 5 }));

    const store = createFileLibrary(async () => root, storage);
    expect(titles((await store.load()).sheets)).toEqual(['Kept']);
    expect((await store.deleted()).map(entry => entry.sheet.title)).toEqual(['Lost']);
    await store.forget(lost.id);
    const again = createFileLibrary(async () => root, storage);
    await again.load();
    expect(await again.deleted()).toEqual([]);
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

  test('another copy of the app loses nothing, and deleted scores can come back', async () => {
    const storage = memory();
    const one = createBrowserLibrary(storage);
    const { sheets: [a] } = await one.load();
    one.journal([a], a.id);
    const two = createBrowserLibrary(storage);
    const { sheets: [b] } = await two.load();
    const scan = sung('Scan');
    two.journal([b, scan], scan.id);
    await later();
    const mine = retitle(a, 'Edited here');
    one.journal([mine], a.id);
    const refreshed = (await one.refresh(() => [mine]))!;
    expect(titles(refreshed.sheets)).toEqual(['Edited here', 'Scan']);

    await one.remove(refreshed.sheets.find(sheet => sheet.title === 'Scan')!);
    await later();
    two.journal([b, scan], b.id); // still has it, unchanged
    expect(titles((await createBrowserLibrary(storage).load()).sheets)).toEqual(['Edited here']);
    expect((await one.restore(scan.id))!.title).toBe('Scan');
    expect(titles((await createBrowserLibrary(storage).load()).sheets)).toEqual(['Edited here', 'Scan']);
  });
});
