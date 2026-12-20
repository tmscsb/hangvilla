import { describe, expect, test } from 'bun:test';
import { createTraceProject, type TraceProject } from './trace-project';
import { createOpfsTraceStorage, type DeletableTraceStorage, type OpfsDirectory, type OpfsFile } from './trace-storage';

/** An in-memory stand-in for the Origin Private File System. */
class FakeDirectory implements OpfsDirectory {
  dirs = new Map<string, FakeDirectory>();
  files = new Map<string, Blob>();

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
      getFile: async () => this.files.get(name) ?? new Blob([]),
      createWritable: async () => {
        let pending: Blob | string = '';
        return {
          write: async (data: Blob | string) => { pending = data; },
          // Like OPFS, the file changes only when the writable closes.
          close: async () => { this.files.set(name, typeof pending === 'string' ? new Blob([pending]) : pending); },
        };
      },
    };
  }

  async removeEntry(name: string): Promise<void> {
    if (!this.files.delete(name) && !this.dirs.delete(name)) throw Object.assign(new Error('missing'), { name: 'NotFoundError' });
  }

  folder(...path: string[]): FakeDirectory {
    return path.reduce<FakeDirectory>((dir, name) => dir.dirs.get(name)!, this);
  }
}

function project(sheetId: string, assetIds: string[]): TraceProject {
  return createTraceProject(sheetId, 'Hymn.jpg', 'image', assetIds.map((assetId, index) => ({
    id: `page-${index}`, assetId, width: 1000, height: 1400, pageNumber: index + 1,
  })));
}

function memoryLegacy(projects: TraceProject[], assets: Record<string, string>): DeletableTraceStorage & { removed: string[] } {
  const removed: string[] = [];
  return {
    removed,
    load: async id => projects.find(p => p.sheetId === id) ?? null,
    save: async () => {},
    loadAsset: async id => (id in assets ? new Blob([assets[id]]) : null),
    replace: async () => {},
    replaceAsset: async () => {},
    remove: async id => { removed.push(id); },
  };
}

describe('OPFS trace storage', () => {
  test('a tracing and its pictures come back after saving', async () => {
    const root = new FakeDirectory();
    const storage = createOpfsTraceStorage(async () => root);
    await storage.replace(project('sheet-1', ['a1']), [{ id: 'a1', blob: new Blob(['picture']) }]);
    const loaded = await storage.load('sheet-1');
    expect(loaded?.sourceName).toBe('Hymn.jpg');
    expect(await (await storage.loadAsset('a1'))?.text()).toBe('picture');
    expect(await storage.load('other')).toBeNull();
  });

  test('replacing the source removes the old pictures', async () => {
    const root = new FakeDirectory();
    const storage = createOpfsTraceStorage(async () => root);
    await storage.replace(project('s', ['old']), [{ id: 'old', blob: new Blob(['1']) }]);
    await storage.replace(project('s', ['new']), [{ id: 'new', blob: new Blob(['2']) }]);
    expect([...root.folder('trace', 'assets').files.keys()]).toEqual(['new']);
  });

  test('rotating a page swaps its picture', async () => {
    const root = new FakeDirectory();
    const storage = createOpfsTraceStorage(async () => root);
    await storage.replace(project('s', ['p1']), [{ id: 'p1', blob: new Blob(['up']) }]);
    await storage.replaceAsset(project('s', ['p1r']), 'p1', { id: 'p1r', blob: new Blob(['sideways']) });
    expect([...root.folder('trace', 'assets').files.keys()]).toEqual(['p1r']);
    expect((await storage.load('s'))?.pages[0].assetId).toBe('p1r');
  });

  test('tracings saved in IndexedDB move to files on first open', async () => {
    const root = new FakeDirectory();
    const legacy = memoryLegacy([project('s', ['a'])], { a: 'from indexeddb' });
    const storage = createOpfsTraceStorage(async () => root, legacy);
    expect((await storage.load('s'))?.pages[0].assetId).toBe('a');
    expect(await root.folder('trace', 'assets').files.get('a')?.text()).toBe('from indexeddb');
    expect(legacy.removed).toEqual(['s']);
    // Second open reads the files.
    expect(await (await storage.loadAsset('a'))?.text()).toBe('from indexeddb');
  });

  test('deleting a score deletes its tracing everywhere', async () => {
    const root = new FakeDirectory();
    const legacy = memoryLegacy([], {});
    const storage = createOpfsTraceStorage(async () => root, legacy);
    await storage.replace(project('s', ['a']), [{ id: 'a', blob: new Blob(['x']) }]);
    await storage.remove('s');
    expect(await storage.load('s')).toBeNull();
    expect(root.folder('trace', 'assets').files.size).toBe(0);
    expect(legacy.removed).toEqual(['s']);
  });
});
