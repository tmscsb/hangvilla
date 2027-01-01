/**
 * The note reader's models (omr-models/README.md): downloaded once, the first time a page
 * is read, then kept in the app's own files on the device, so reading works offline.
 *
 * The site serves them in pieces listed in /omr/models.json (scripts/omr-models.ts).
 * Runs inside the reader's worker.
 */
export interface ModelEntry {
  bytes: number;
  sha256: string;
  pieces: string[];
}

export interface ModelList {
  reader: string;
  /** The folder under /omr/ with the engine's files (onnxruntime-web, by version). */
  engine: string;
  /** The notes need `encoder` and `decoder`; the words `finder` and `letters` (missing in older lists). */
  models: { encoder: ModelEntry; decoder: ModelEntry; finder?: ModelEntry; letters?: ModelEntry };
}

export type ModelName = keyof ModelList['models'];

export interface LoadedModels {
  engine: string;
  encoder: Uint8Array;
  decoder: Uint8Array;
  /** The models for the words; left out while they are not on the device and cannot be downloaded. */
  text?: { finder: Uint8Array; letters: Uint8Array };
}

export interface ModelProgress {
  loaded: number;
  total: number;
}

const FOLDER = 'omr-models';
const LIST = 'models.json';

type Folder = FileSystemDirectoryHandle & { keys?: () => AsyncIterable<string> };

async function folder(): Promise<Folder | null> {
  try {
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(FOLDER, { create: true });
  } catch {
    return null; // no file storage here (private window, old browser): download every time
  }
}

async function readStored(dir: Folder, name: string): Promise<Uint8Array | null> {
  try {
    const file = await (await dir.getFileHandle(name)).getFile();
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    return null;
  }
}

async function store(dir: Folder, name: string, bytes: Uint8Array): Promise<void> {
  const handle = await dir.getFileHandle(name, { create: true });
  // Workers of every browser can write this way; `createWritable` is missing in older Safari.
  const sync = (handle as unknown as { createSyncAccessHandle?: () => Promise<{ truncate(size: number): void; write(data: Uint8Array, options: { at: number }): number; flush(): void; close(): void }> }).createSyncAccessHandle;
  if (sync) {
    const access = await sync.call(handle);
    try {
      access.truncate(0);
      access.write(bytes, { at: 0 });
      access.flush();
    } finally {
      access.close();
    }
    return;
  }
  const writable = await handle.createWritable();
  await writable.write(bytes as unknown as ArrayBuffer);
  await writable.close();
}

const fileName = (name: string, entry: ModelEntry) => `${name}-${entry.sha256.slice(0, 12)}.onnx`;

async function modelList(dir: Folder | null): Promise<ModelList> {
  try {
    const response = await fetch('/omr/models.json', { cache: 'no-cache' });
    if (!response.ok) throw new Error(String(response.status));
    const list = await response.json() as ModelList;
    if (!list.engine || !list.models?.encoder || !list.models?.decoder) throw new Error('incomplete');
    if (dir) await store(dir, LIST, new TextEncoder().encode(JSON.stringify(list))).catch(() => {});
    return list;
  } catch {
    const stored = dir && await readStored(dir, LIST);
    if (stored) {
      const list = JSON.parse(new TextDecoder().decode(stored)) as ModelList;
      if (list.engine && list.models?.encoder && list.models?.decoder) return list;
    }
    throw new Error(navigator.onLine === false
      ? 'Reading notes needs a one-time download (about 70 MB). Connect to the internet and try again.'
      : 'The note reader is not available on this site right now.');
  }
}

/** How much is still to download before a page can be read (0: ready, also offline). */
export async function modelsToDownload(): Promise<number> {
  const dir = await folder();
  const list = await modelList(dir);
  let missing = 0;
  for (const [name, entry] of Object.entries(list.models)) {
    let size = -1;
    try {
      if (dir) size = (await (await dir.getFileHandle(fileName(name, entry))).getFile()).size;
    } catch { /* not stored */ }
    if (size !== entry.bytes) missing += entry.bytes;
  }
  return missing;
}

async function download(entry: ModelEntry, onBytes: (count: number) => void): Promise<Uint8Array> {
  const bytes = new Uint8Array(entry.bytes);
  let at = 0;
  for (const piece of entry.pieces) {
    const response = await fetch(`/omr/${piece}`);
    if (!response.ok || !response.body) throw new Error(`Downloading the note reader failed (${response.status}). Try again.`);
    const stream = response.body.getReader();
    for (;;) {
      const { done, value } = await stream.read();
      if (done) break;
      if (at + value.length > bytes.length) throw new Error('Downloading the note reader failed (unexpected size). Try again.');
      bytes.set(value, at);
      at += value.length;
      onBytes(value.length);
    }
  }
  if (at !== entry.bytes) throw new Error('Downloading the note reader was cut short. Try again.');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if ([...digest].map(byte => byte.toString(16).padStart(2, '0')).join('') !== entry.sha256) throw new Error('The downloaded note reader is damaged. Try again.');
  return bytes;
}

export async function loadModels(onProgress: (progress: ModelProgress) => void): Promise<LoadedModels> {
  const dir = await folder();
  const list = await modelList(dir);
  const entries = Object.entries(list.models) as Array<[ModelName, ModelEntry]>;
  const loadedModels: Partial<Record<ModelName, Uint8Array>> = {};
  for (const [name, entry] of entries) {
    const bytes = dir && await readStored(dir, fileName(name, entry));
    if (bytes && bytes.length === entry.bytes) loadedModels[name] = bytes;
  }
  const total = entries.filter(([name]) => !loadedModels[name]).reduce((sum, [, entry]) => sum + entry.bytes, 0);
  let loaded = 0;
  for (const [name, entry] of entries) {
    if (loadedModels[name]) continue;
    let bytes: Uint8Array;
    try {
      bytes = await download(entry, count => { loaded += count; onProgress({ loaded, total }); });
    } catch (error) {
      // Someone who read pages before the words could be read, now offline: the notes still work.
      if (name === 'finder' || name === 'letters') continue;
      throw error;
    }
    loadedModels[name] = bytes;
    if (dir) {
      await store(dir, fileName(name, entry), bytes).catch(() => {});
      // Older versions of this model are no longer needed.
      try {
        for await (const key of dir.keys?.() ?? []) if (key.startsWith(`${name}-`) && key !== fileName(name, entry)) await dir.removeEntry(key);
      } catch { /* tidy up next time */ }
    }
  }
  navigator.storage.persist?.().catch(() => {});
  const { encoder, decoder, finder, letters } = loadedModels;
  return { engine: `/omr/${list.engine}/`, encoder: encoder!, decoder: decoder!, ...(finder && letters ? { text: { finder, letters } } : {}) };
}
