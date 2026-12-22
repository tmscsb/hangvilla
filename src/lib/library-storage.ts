/**
 * The library: every score of this device, kept as files in the browser's private file
 * system (OPFS): `scores/<id>.json`, one per score, and `library.json` (their order, the
 * open score, when each was last changed).
 *
 * A save writes only the scores that changed. Each file is replaced whole (OPFS swaps it
 * in when the write closes), the index is written after the scores it lists, and files of
 * deleted scores are removed last: an interrupted save never loses a score.
 *
 * Browser storage holds the journal: the scores not yet in their files, written at once
 * (also while the page is closing, when a file write could not finish). On opening, a
 * journal newer than the files is laid over them. Browsers without writable OPFS keep the
 * whole workspace in browser storage instead (workspace-storage.ts), as before; that
 * older store is also where the files are first filled from.
 */
import type { Sheet } from '$lib/music';
import { isRecord, normalizeSheet } from '$lib/score';
import { opfsAvailable, type OpfsDirectory } from '$lib/trace-storage';
import { loadWorkspace, saveWorkspace, type StoredWorkspace, type WorkspaceStorage } from '$lib/workspace-storage';

export interface Library extends StoredWorkspace {
  /** When each score was last changed (ms), by score id. */
  changed: Record<string, number>;
}

export interface LibraryStore {
  /** `files`: OPFS with the journal behind it; `browser`: browser storage alone. */
  readonly kind: 'files' | 'browser';
  load(): Promise<Library>;
  /** Write the journal now (synchronous: safe while the page is closing). Throws when it cannot. */
  journal(sheets: Sheet[], currentSheetId: string): void;
  /** Write what changed to the files. Saves run one after another; the latest state wins. */
  save(sheets: Sheet[], currentSheetId: string, changed: Record<string, number>): Promise<void>;
}

export const JOURNAL_KEY = 'hangvilla-journal-v1';
const INDEX_FILE = 'library.json';
const SCORES_FOLDER = 'scores';
const isMissing = (error: unknown) => error instanceof Error && (error.name === 'NotFoundError' || error.name === 'TypeMismatchError');
const scoreFile = (id: string) => `${encodeURIComponent(id)}.json`;

function withTimes(workspace: StoredWorkspace, changed: Record<string, number> = {}): Library {
  const times: Record<string, number> = {};
  for (const sheet of workspace.sheets) times[sheet.id] = Number.isFinite(changed[sheet.id]) ? changed[sheet.id] : workspace.updatedAt;
  return { ...workspace, changed: times };
}

/** Browser storage alone (no OPFS): the whole workspace in one value. */
export function createBrowserLibrary(storage?: WorkspaceStorage): LibraryStore {
  return {
    kind: 'browser',
    load: async () => withTimes(loadWorkspace(storage)),
    journal: (sheets, currentSheetId) => { saveWorkspace(sheets, currentSheetId, storage); },
    save: async () => { /* the journal is the store */ },
  };
}

export function createFileLibrary(root: () => Promise<OpfsDirectory>, storage?: WorkspaceStorage): LibraryStore {
  /** What the files hold, by score id (the very objects written, to tell what changed). */
  const written = new Map<string, Sheet>();
  let queue: Promise<void> = Promise.resolve();

  const scores = async () => (await root()).getDirectoryHandle(SCORES_FOLDER, { create: true });

  async function readText(dir: OpfsDirectory, name: string): Promise<string | null> {
    try {
      return await (await (await dir.getFileHandle(name)).getFile()).text();
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async function writeText(dir: OpfsDirectory, name: string, text: string): Promise<void> {
    const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
    await writable.write(text);
    await writable.close();
  }

  async function readFiles(): Promise<Library | null> {
    const dir = await scores();
    let index: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse((await readText(await root(), INDEX_FILE)) ?? '{}');
      if (isRecord(parsed)) index = parsed;
    } catch { /* a broken index: the scores themselves are still read below */ }
    const order = Array.isArray(index.order) ? index.order.filter((id): id is string => typeof id === 'string') : [];
    // Scores the index does not list (a save interrupted before the index was written).
    if (dir.keys) {
      for await (const name of dir.keys()) {
        if (!name.endsWith('.json')) continue;
        const id = decodeURIComponent(name.slice(0, -5));
        if (!order.includes(id)) order.push(id);
      }
    }
    const sheets: Sheet[] = [];
    for (const id of order) {
      try {
        const text = await readText(dir, scoreFile(id));
        if (text) sheets.push(normalizeSheet(JSON.parse(text), `Sheet ${sheets.length + 1}`));
      } catch { /* one unreadable score must not hide the others */ }
    }
    if (!sheets.length) return null;
    const requested = typeof index.currentSheetId === 'string' ? index.currentSheetId : '';
    const updatedAt = typeof index.updatedAt === 'number' && Number.isFinite(index.updatedAt) ? index.updatedAt : 0;
    return withTimes({
      version: 3,
      currentSheetId: sheets.some(sheet => sheet.id === requested) ? requested : sheets[0].id,
      sheets,
      updatedAt,
    }, isRecord(index.changed) ? index.changed as Record<string, number> : {});
  }

  async function writeFiles(sheets: Sheet[], currentSheetId: string, changed: Record<string, number>): Promise<void> {
    const dir = await scores();
    for (const sheet of sheets) {
      if (written.get(sheet.id) === sheet) continue;
      await writeText(dir, scoreFile(sheet.id), JSON.stringify(sheet));
      written.set(sheet.id, sheet);
    }
    const ids = new Set(sheets.map(sheet => sheet.id));
    await writeText(await root(), INDEX_FILE, JSON.stringify({
      version: 1,
      currentSheetId,
      order: sheets.map(sheet => sheet.id),
      changed: Object.fromEntries(Object.entries(changed).filter(([id]) => ids.has(id))),
      updatedAt: Date.now(),
    }));
    for (const id of [...written.keys()]) {
      if (ids.has(id)) continue;
      try {
        await dir.removeEntry(scoreFile(id));
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
      written.delete(id);
    }
  }

  const target = () => storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);

  /** Scores newer than their files, with the order they belong in. */
  function readJournal(): { updatedAt: number; currentSheetId: string; order: string[]; sheets: Sheet[] } | null {
    try {
      const parsed: unknown = JSON.parse(target()?.getItem(JOURNAL_KEY) ?? 'null');
      if (!isRecord(parsed) || typeof parsed.updatedAt !== 'number' || !Array.isArray(parsed.order) || !Array.isArray(parsed.sheets)) return null;
      return {
        updatedAt: parsed.updatedAt,
        currentSheetId: typeof parsed.currentSheetId === 'string' ? parsed.currentSheetId : '',
        order: parsed.order.filter((id): id is string => typeof id === 'string'),
        sheets: parsed.sheets.map((sheet, index) => normalizeSheet(sheet, `Sheet ${index + 1}`)),
      };
    } catch {
      return null;
    }
  }

  return {
    kind: 'files',
    async load() {
      const files = await readFiles().catch(() => null);
      if (files) for (const sheet of files.sheets) written.set(sheet.id, sheet);
      const journal = readJournal();
      if (files && (!journal || journal.updatedAt <= files.updatedAt)) return files;
      let library: Library;
      if (files && journal) {
        // The page closed before its last changes reached the files.
        const newer = new Map(journal.sheets.map(sheet => [sheet.id, sheet]));
        const older = new Map(files.sheets.map(sheet => [sheet.id, sheet]));
        const sheets = journal.order.map(id => newer.get(id) ?? older.get(id)).filter((sheet): sheet is Sheet => !!sheet);
        if (!sheets.length) return files;
        const changed = { ...files.changed };
        for (const id of newer.keys()) changed[id] = journal.updatedAt;
        library = withTimes({
          version: 3,
          currentSheetId: sheets.some(sheet => sheet.id === journal.currentSheetId) ? journal.currentSheetId : sheets[0].id,
          sheets,
          updatedAt: journal.updatedAt,
        }, changed);
      } else {
        // First time with files: bring the scores over from browser storage.
        library = withTimes(loadWorkspace(storage));
      }
      await writeFiles(library.sheets, library.currentSheetId, library.changed).catch(() => { /* retried on the next save */ });
      return library;
    },
    journal(sheets, currentSheetId) {
      target()?.setItem(JOURNAL_KEY, JSON.stringify({
        updatedAt: Date.now(),
        currentSheetId,
        order: sheets.map(sheet => sheet.id),
        sheets: sheets.filter(sheet => written.get(sheet.id) !== sheet),
      }));
    },
    save(sheets, currentSheetId, changed) {
      const run = queue.then(() => writeFiles(sheets, currentSheetId, changed));
      queue = run.catch(() => {});
      return run;
    },
  };
}

/** Where scores live on this device. */
export function openLibrary(): LibraryStore {
  return opfsAvailable()
    ? createFileLibrary(() => navigator.storage.getDirectory() as unknown as Promise<OpfsDirectory>)
    : createBrowserLibrary();
}
