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

export async function deleteTraceProject(sheetId: string): Promise<void> {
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

/** The browser (IndexedDB) storage adapter for trace sessions. */
export const indexedDbTraceStorage: TraceStorage = {
  load: loadTraceProject,
  save: saveTraceProject,
  loadAsset: loadTraceAsset,
  replace: replaceTraceProject,
  replaceAsset: replaceTraceAsset,
};
