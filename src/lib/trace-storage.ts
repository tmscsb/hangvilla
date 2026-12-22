import { normalizeTraceProject, type TraceProject } from '$lib/trace-project';
import type { TraceStorage } from '$lib/trace-session';

const DATABASE_NAME = 'hangvilla-trace';
const DATABASE_VERSION = 1;
const PROJECT_STORE = 'traceProjects';
const ASSET_STORE = 'traceAssets';

type StoredAsset = { id: string; blob: Blob };

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Browser database request failed'));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('Browser database transaction was aborted'));
    transaction.onerror = () => reject(transaction.error ?? new Error('Browser database transaction failed'));
  });
}

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('This browser does not support local reference storage'));
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(PROJECT_STORE)) {
        database.createObjectStore(PROJECT_STORE, { keyPath: 'sheetId' });
      }
      if (!database.objectStoreNames.contains(ASSET_STORE)) {
        database.createObjectStore(ASSET_STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open browser storage'));
  });
}

export async function loadTraceProject(sheetId: string): Promise<TraceProject | null> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(PROJECT_STORE, 'readonly');
    const value = await requestResult(transaction.objectStore(PROJECT_STORE).get(sheetId));
    await transactionDone(transaction);
    return value ? normalizeTraceProject(value) : null;
  } finally {
    database.close();
  }
}

export async function loadTraceAsset(assetId: string): Promise<Blob | null> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(ASSET_STORE, 'readonly');
    const value = await requestResult(transaction.objectStore(ASSET_STORE).get(assetId)) as StoredAsset | undefined;
    await transactionDone(transaction);
    return value?.blob ?? null;
  } finally {
    database.close();
  }
}

export async function saveTraceProject(project: TraceProject): Promise<void> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(PROJECT_STORE, 'readwrite');
    transaction.objectStore(PROJECT_STORE).put({ ...project, updatedAt: Date.now() });
    await transactionDone(transaction);
  } finally {
    database.close();
  }
}

export async function replaceTraceProject(
  project: TraceProject,
  assets: Array<{ id: string; blob: Blob }>,
): Promise<void> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction([PROJECT_STORE, ASSET_STORE], 'readwrite');
    const projects = transaction.objectStore(PROJECT_STORE);
    const assetStore = transaction.objectStore(ASSET_STORE);
    const previous = await requestResult(projects.get(project.sheetId)) as TraceProject | undefined;
    for (const page of previous?.pages ?? []) assetStore.delete(page.assetId);
    for (const asset of assets) assetStore.put(asset satisfies StoredAsset);
    projects.put({ ...project, updatedAt: Date.now() });
    await transactionDone(transaction);
  } finally {
    database.close();
  }
}

async function deleteIndexedDbTraceProject(sheetId: string): Promise<void> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction([PROJECT_STORE, ASSET_STORE], 'readwrite');
    const projects = transaction.objectStore(PROJECT_STORE);
    const assets = transaction.objectStore(ASSET_STORE);
    const previous = await requestResult(projects.get(sheetId)) as TraceProject | undefined;
    for (const page of previous?.pages ?? []) assets.delete(page.assetId);
    projects.delete(sheetId);
    await transactionDone(transaction);
  } finally {
    database.close();
  }
}

/**
 * Swap one page image (e.g. after rotating it) and save the project in a
 * single transaction. The old asset is deleted.
 */
export async function replaceTraceAsset(
  project: TraceProject,
  oldAssetId: string,
  asset: { id: string; blob: Blob },
): Promise<void> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction([PROJECT_STORE, ASSET_STORE], 'readwrite');
    const assetStore = transaction.objectStore(ASSET_STORE);
    if (oldAssetId !== asset.id) assetStore.delete(oldAssetId);
    assetStore.put(asset satisfies StoredAsset);
    transaction.objectStore(PROJECT_STORE).put({ ...project, updatedAt: Date.now() });
    await transactionDone(transaction);
  } finally {
    database.close();
  }
}

/** A trace storage that can also forget a sheet's tracing (when the score is deleted). */
export interface DeletableTraceStorage extends TraceStorage {
  remove(sheetId: string): Promise<void>;
}

/** The IndexedDB storage adapter for trace sessions (the original home of tracings). */
export const indexedDbTraceStorage: DeletableTraceStorage = {
  load: loadTraceProject,
  save: saveTraceProject,
  loadAsset: loadTraceAsset,
  replace: replaceTraceProject,
  replaceAsset: replaceTraceAsset,
  remove: deleteIndexedDbTraceProject,
};

// ---------------------------------------------------------------------------
// Origin Private File System
// ---------------------------------------------------------------------------

/** The slice of the OPFS directory API the adapter uses (so tests can pass a fake). */
export interface OpfsDirectory {
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<OpfsDirectory>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFile>;
  removeEntry(name: string): Promise<void>;
  /** Names in the folder (the real OPFS has it; optional so small fakes need not). */
  keys?(): AsyncIterable<string>;
}

export interface OpfsFile {
  getFile(): Promise<Blob>;
  createWritable(): Promise<{ write(data: Blob | string): Promise<void>; close(): Promise<void> }>;
}

const isMissing = (error: unknown) => error instanceof Error && (error.name === 'NotFoundError' || error.name === 'TypeMismatchError');

/**
 * Tracings as files: `trace/projects/<sheet>.json` and `trace/assets/<asset>`.
 * Page images are written before the project that points at them, and old images are
 * removed only after it, so an interrupted save never leaves a project without its pictures.
 * Tracings still in `legacy` (IndexedDB) move over the first time they are opened.
 */
export function createOpfsTraceStorage(root: () => Promise<OpfsDirectory>, legacy?: DeletableTraceStorage): DeletableTraceStorage {
  const folder = async (name: 'projects' | 'assets') => (await (await root()).getDirectoryHandle('trace', { create: true })).getDirectoryHandle(name, { create: true });
  const projectFile = (sheetId: string) => `${encodeURIComponent(sheetId)}.json`;
  const assetFile = (assetId: string) => encodeURIComponent(assetId);

  async function writeFile(dir: OpfsDirectory, name: string, data: Blob | string): Promise<void> {
    const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
    await writable.write(data);
    await writable.close();
  }

  async function readFile(dir: OpfsDirectory, name: string): Promise<Blob | null> {
    try {
      return await (await dir.getFileHandle(name)).getFile();
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async function removeFile(dir: OpfsDirectory, name: string): Promise<void> {
    try {
      await dir.removeEntry(name);
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }

  async function readProject(sheetId: string): Promise<TraceProject | null> {
    const file = await readFile(await folder('projects'), projectFile(sheetId));
    if (!file) return null;
    try {
      return normalizeTraceProject(JSON.parse(await file.text()));
    } catch {
      return null;
    }
  }

  async function writeProject(project: TraceProject): Promise<void> {
    await writeFile(await folder('projects'), projectFile(project.sheetId), JSON.stringify({ ...project, updatedAt: Date.now() }));
  }

  async function removeAssets(assetIds: string[], keep: ReadonlySet<string>): Promise<void> {
    const assets = await folder('assets');
    for (const id of assetIds) if (!keep.has(id)) await removeFile(assets, assetFile(id));
  }

  /** Copy a tracing from IndexedDB into files, then drop the IndexedDB copy. */
  async function migrate(sheetId: string): Promise<TraceProject | null> {
    if (!legacy) return null;
    const project = await legacy.load(sheetId).catch(() => null);
    if (!project) return null;
    const assets = await folder('assets');
    for (const page of project.pages) {
      const blob = await legacy.loadAsset(page.assetId);
      if (blob) await writeFile(assets, assetFile(page.assetId), blob);
    }
    await writeProject(project);
    await legacy.remove(sheetId).catch(() => { /* a leftover copy is harmless */ });
    return project;
  }

  return {
    async load(sheetId) {
      return (await readProject(sheetId)) ?? migrate(sheetId);
    },
    save: writeProject,
    async loadAsset(assetId) {
      return (await readFile(await folder('assets'), assetFile(assetId)))
        ?? (legacy ? legacy.loadAsset(assetId).catch(() => null) : null);
    },
    async replace(project, assets) {
      const previous = await readProject(project.sheetId);
      const folderHandle = await folder('assets');
      for (const asset of assets) await writeFile(folderHandle, assetFile(asset.id), asset.blob);
      await writeProject(project);
      await removeAssets(previous?.pages.map(page => page.assetId) ?? [], new Set(assets.map(asset => asset.id)));
    },
    async replaceAsset(project, oldAssetId, asset) {
      await writeFile(await folder('assets'), assetFile(asset.id), asset.blob);
      await writeProject(project);
      if (oldAssetId !== asset.id) await removeAssets([oldAssetId], new Set());
    },
    async remove(sheetId) {
      const previous = await readProject(sheetId);
      await removeFile(await folder('projects'), projectFile(sheetId));
      await removeAssets(previous?.pages.map(page => page.assetId) ?? [], new Set());
      await legacy?.remove(sheetId).catch(() => {});
    },
  };
}

export function opfsAvailable(): boolean {
  return typeof navigator !== 'undefined'
    && typeof navigator.storage?.getDirectory === 'function'
    && typeof FileSystemFileHandle !== 'undefined'
    && 'createWritable' in FileSystemFileHandle.prototype;
}

/** Where tracings live: files in OPFS where the browser can write them, else IndexedDB. */
export const traceStorage: DeletableTraceStorage = opfsAvailable()
  ? createOpfsTraceStorage(() => navigator.storage.getDirectory() as unknown as Promise<OpfsDirectory>, indexedDbTraceStorage)
  : indexedDbTraceStorage;

export function deleteTraceProject(sheetId: string): Promise<void> {
  return traceStorage.remove(sheetId);
}
