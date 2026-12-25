/**
 * The library: every score of this device, kept as files in the browser's private file
 * system (OPFS): `scores/<id>.json`, one per score, `library.json` (their order, the open
 * score, when each was last changed) and `deleted/<id>.json` (recently deleted scores).
 *
 * The one rule: **a score's file goes away only when the user deletes that score**
 * (`remove`), and then it moves to `deleted`. A save never takes "not in my list" for
 * "deleted": Hangvilla can be open twice (the installed app, and a tab a shared link opened
 * in), and each copy only knows the scores that were there when it last looked.
 *
 * - A save writes only the scores that changed here. Each file is replaced whole (OPFS swaps
 *   it in when the write closes), and the index is written after the scores it lists.
 * - Copies of the app write one after another (Web Locks), and catch up with each other when
 *   they come to the front (`refresh`). A score changed in both is kept twice, never overwritten.
 * - Browser storage holds the journal, one per open copy: the scores not yet in their files,
 *   written at once (also while the page is closing, when a file write could not finish). On
 *   opening, what a journal has newer than the files is laid over them; it never removes any.
 * - Files that cannot be read just now are not an empty library: `load` says so (`problem`),
 *   and `refresh` brings the scores back as soon as they can be read.
 *
 * Browsers without writable OPFS keep the whole workspace in browser storage instead
 * (workspace-storage.ts); that older store is also where the files are first filled from.
 */
import { createNewSheet, genId, type Sheet } from '$lib/music';
import { isRecord, normalizeSheet } from '$lib/score';
import { opfsAvailable, type OpfsDirectory } from '$lib/trace-storage';
import { loadWorkspace, readStoredWorkspace, saveWorkspace, type StoredWorkspace, type WorkspaceStorage } from '$lib/workspace-storage';

export interface Library extends StoredWorkspace {
  /** When each score was last changed (ms), by score id. */
  changed: Record<string, number>;
  /** The scores are on this device but could not (all) be read just now. */
  problem?: string;
}

export interface DeletedScore {
  sheet: Sheet;
  deletedAt: number;
}

/** The scores after catching up with what another open copy of the app saved. */
export interface Refreshed {
  sheets: Sheet[];
  changed: Record<string, number>;
  /** Some of them are not in the files yet: save. */
  unsaved: boolean;
}

export interface LibraryStore {
  /** `files`: OPFS with the journal behind it; `browser`: browser storage alone. */
  readonly kind: 'files' | 'browser';
  load(): Promise<Library>;
  /** Write the journal now (synchronous: safe while the page is closing). Throws when it cannot. */
  journal(sheets: Sheet[], currentSheetId: string, changed?: Record<string, number>): void;
  /** Write what changed to the files. Saves run one after another; the latest state wins. */
  save(sheets: Sheet[], currentSheetId: string, changed: Record<string, number>): Promise<void>;
  /** What another copy of the app saved since, laid into `current()`; null when there is nothing new. */
  refresh(current: () => Sheet[]): Promise<Refreshed | null>;
  /** Move a score to the recently deleted ones. */
  remove(sheet: Sheet): Promise<void>;
  /** The recently deleted scores, latest first. */
  deleted(): Promise<DeletedScore[]>;
  /** Take a score back from the recently deleted ones. */
  restore(id: string): Promise<Sheet | null>;
  /** Delete a recently deleted score for good. */
  forget(id: string): Promise<void>;
}

export const JOURNAL_KEY = 'hangvilla-journal-v1';
export const DELETED_KEY = 'hangvilla-deleted-v1';
/** Set once the files have worked here: from then on, not reading them is a fault, not a new start. */
export const FILES_KEY = 'hangvilla-files-v1';
const INDEX_FILE = 'library.json';
const SCORES_FOLDER = 'scores';
const DELETED_FOLDER = 'deleted';
const LOCK_WAIT_MS = 8000;
const isMissing = (error: unknown) => error instanceof Error && (error.name === 'NotFoundError' || error.name === 'TypeMismatchError');
const scoreFile = (id: string) => `${encodeURIComponent(id)}.json`;
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);
const pause = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

function withTimes(workspace: StoredWorkspace, changed: Record<string, number> = {}): Library {
  const times: Record<string, number> = {};
  for (const sheet of workspace.sheets) times[sheet.id] = Number.isFinite(changed[sheet.id]) ? changed[sheet.id] : workspace.updatedAt;
  return { ...workspace, changed: times };
}

/** The later time of each score. */
function latest(a: Record<string, number>, b: Record<string, number>): Record<string, number> {
  const times = { ...a };
  for (const [id, time] of Object.entries(b)) if (!(times[id] >= time)) times[id] = time;
  return times;
}

const numbersOf = (value: unknown): Record<string, number> =>
  Object.fromEntries(Object.entries(isRecord(value) ? value : {}).filter((entry): entry is [string, number] => Number.isFinite(entry[1])));

const hasNotes = (sheet: Sheet) => sheet.staves.some(staff => staff.measures.some(measure => measure.notes.some(note => !note.isRest)));

/** The same score, whatever the order of its fields. */
function sameScore(a: string, b: string): boolean {
  if (a === b) return true;
  try {
    return JSON.stringify(normalizeSheet(JSON.parse(a))) === JSON.stringify(normalizeSheet(JSON.parse(b)));
  } catch {
    return false;
  }
}

/** The other version of a score that was changed in two copies of the app. */
const otherVersion = (sheet: Sheet): Sheet => ({ ...sheet, id: genId(), title: `${sheet.title} (other version)` });

const localStore = (storage?: WorkspaceStorage) => storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);

/** Browser storage alone (no OPFS): the whole workspace in one value. */
export function createBrowserLibrary(storage?: WorkspaceStorage): LibraryStore {
  /** What this copy last read or wrote, by score id. */
  const written = new Map<string, Sheet>();
  /** `updatedAt` of the workspace as this copy knows it. */
  let stamp = 0;

  function readDeleted(): DeletedScore[] {
    try {
      const parsed: unknown = JSON.parse(localStore(storage)?.getItem(DELETED_KEY) ?? '[]');
      return (Array.isArray(parsed) ? parsed : []).filter(isRecord).map(entry => ({
        sheet: normalizeSheet(entry.sheet), deletedAt: Number(entry.deletedAt) || 0,
      }));
    } catch {
      return [];
    }
  }

  /** Browser storage is small: the oldest deleted scores make room. */
  function writeDeleted(entries: DeletedScore[]): void {
    for (let count = entries.length; ; count--) {
      try {
        localStore(storage)?.setItem(DELETED_KEY, JSON.stringify(entries.slice(0, count)));
        return;
      } catch (error) {
        if (!count) throw error;
      }
    }
  }

  /** This copy's scores with those another copy added or changed. */
  function merged(sheets: Sheet[]): Sheet[] {
    const stored = new Map((readStoredWorkspace(storage)?.sheets ?? []).map(sheet => [sheet.id, sheet]));
    const gone = new Set(readDeleted().map(entry => entry.sheet.id));
    const mine = new Set(sheets.map(sheet => sheet.id));
    return [
      ...sheets.flatMap(sheet => {
        if (written.get(sheet.id) !== sheet) return [sheet];
        const theirs = stored.get(sheet.id);
        if (!theirs) return gone.has(sheet.id) ? [] : [sheet];
        return [JSON.stringify(theirs) === JSON.stringify(sheet) ? sheet : theirs];
      }),
      ...[...stored.values()].filter(sheet => !mine.has(sheet.id)),
    ];
  }

  function write(sheets: Sheet[], currentSheetId: string): void {
    stamp = saveWorkspace(sheets, currentSheetId, storage).updatedAt;
  }

  return {
    kind: 'browser',
    async load() {
      const workspace = loadWorkspace(storage);
      stamp = workspace.updatedAt;
      for (const sheet of workspace.sheets) written.set(sheet.id, sheet);
      return withTimes(workspace);
    },
    journal(sheets, currentSheetId) {
      const all = merged(sheets);
      write(all, currentSheetId);
      if (all.length !== sheets.length || all.some((sheet, index) => sheet !== sheets[index])) stamp = 0; // for `refresh`: there is news
      // Only what is really in this copy's list: a score another copy added is still news to it.
      for (const sheet of sheets) written.set(sheet.id, sheet);
    },
    save: async () => { /* the journal is the store */ },
    async refresh(current) {
      const stored = readStoredWorkspace(storage);
      const mine = current();
      if (!stored || stored.updatedAt === stamp) return null;
      const unsaved = mine.some(sheet => written.get(sheet.id) !== sheet);
      const sheets = merged(mine);
      if (!sheets.length) return null;
      for (const sheet of stored.sheets) {
        const taken = sheets.find(candidate => candidate.id === sheet.id);
        if (taken && !(mine.includes(taken) && written.get(taken.id) !== taken)) written.set(taken.id, taken);
      }
      stamp = stored.updatedAt;
      return { sheets, changed: {}, unsaved };
    },
    async remove(sheet) {
      writeDeleted([{ sheet, deletedAt: Date.now() }, ...readDeleted().filter(entry => entry.sheet.id !== sheet.id)]);
      written.delete(sheet.id);
      const stored = readStoredWorkspace(storage);
      const rest = stored?.sheets.filter(candidate => candidate.id !== sheet.id) ?? [];
      if (stored && rest.length) write(rest, stored.currentSheetId);
    },
    deleted: async () => readDeleted(),
    async restore(id) {
      const entry = readDeleted().find(candidate => candidate.sheet.id === id);
      if (!entry) return null;
      const stored = readStoredWorkspace(storage);
      write([...(stored?.sheets.filter(sheet => sheet.id !== id) ?? []), entry.sheet], id);
      written.set(id, entry.sheet);
      writeDeleted(readDeleted().filter(candidate => candidate.sheet.id !== id));
      return entry.sheet;
    },
    forget: async id => { writeDeleted(readDeleted().filter(entry => entry.sheet.id !== id)); },
  };
}

interface Journal {
  key: string;
  raw: string;
  updatedAt: number;
  currentSheetId: string;
  order: string[];
  sheets: Sheet[];
  /** Left out by versions that wrote one journal for all copies of the app. */
  changed: Record<string, number> | null;
}

interface Files {
  index: Record<string, unknown>;
  scores: Array<{ sheet: Sheet; text: string }>;
  changed: Record<string, number>;
  updatedAt: number;
  unreadable: number;
}

export function createFileLibrary(root: () => Promise<OpfsDirectory>, storage?: WorkspaceStorage): LibraryStore {
  const copyId = genId();
  const journalKey = `${JOURNAL_KEY}:${copyId}`;
  /** What the files hold, by score id: the very objects written (to tell what changed here)… */
  const written = new Map<string, Sheet>();
  /** …and the text as this copy last read or wrote it (to tell what changed elsewhere). */
  const known = new Map<string, string>();
  /** Being deleted right now: not to be brought back by a refresh. */
  const removing = new Set<string>();
  /** The index as this copy knows it; empty: look at the files again. */
  let stamp = '';
  /** The empty score shown while the files cannot be read. */
  let placeholder: Sheet | null = null;
  let journaled: Sheet[] = [];
  let queue: Promise<unknown> = Promise.resolve();

  const folder = async (name: string) => (await root()).getDirectoryHandle(name, { create: true });
  const target = () => localStore(storage);
  const stampOf = (index: Record<string, unknown>) => index.updatedAt ? `${index.updatedAt}:${index.writer ?? ''}` : '';

  /** One after another, here and across the open copies of the app. */
  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    const run = queue.then((): Promise<T> => locks
      ? locks.request('hangvilla-library', { signal: AbortSignal.timeout(LOCK_WAIT_MS) }, work) as Promise<T>
      : work());
    queue = run.catch(() => {});
    return run;
  }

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

  async function removeFile(dir: OpfsDirectory, name: string): Promise<void> {
    try {
      await dir.removeEntry(name);
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }

  async function namesIn(dir: OpfsDirectory): Promise<string[]> {
    const names: string[] = [];
    if (dir.keys) for await (const name of dir.keys()) if (name.endsWith('.json')) names.push(decodeURIComponent(name.slice(0, -5)));
    return names;
  }

  async function readIndex(): Promise<Record<string, unknown>> {
    const text = await readText(await root(), INDEX_FILE);
    try {
      const parsed: unknown = JSON.parse(text ?? '{}');
      return isRecord(parsed) ? parsed : {};
    } catch {
      return {}; // a broken index: the scores themselves are still read
    }
  }

  const orderOf = (index: Record<string, unknown>) => Array.isArray(index.order) ? index.order.filter((id): id is string => typeof id === 'string') : [];

  async function readFiles(): Promise<Files> {
    const dir = await folder(SCORES_FOLDER);
    const index = await readIndex();
    // Also scores the index does not list (a save interrupted before the index was written).
    const order = [...new Set([...orderOf(index), ...await namesIn(dir)])];
    const scores: Files['scores'] = [];
    let unreadable = 0;
    for (const id of order) {
      try {
        const text = await readText(dir, scoreFile(id));
        if (text) scores.push({ sheet: normalizeSheet(JSON.parse(text), `Sheet ${scores.length + 1}`), text });
      } catch {
        unreadable++; // one unreadable score must not hide the others; its file stays
      }
    }
    if (!scores.length && unreadable) throw new Error('The score files could not be read');
    return { index, scores, changed: numbersOf(index.changed), updatedAt: Number(index.updatedAt) || 0, unreadable };
  }

  async function writeIndex(index: Record<string, unknown>): Promise<void> {
    const next = { ...index, version: 1, updatedAt: Date.now(), writer: copyId };
    await writeText(await root(), INDEX_FILE, JSON.stringify(next));
    stamp = stampOf(next);
  }

  async function writeFiles(sheets: Sheet[], currentSheetId: string, changed: Record<string, number>, recovered = false): Promise<void> {
    const dir = await folder(SCORES_FOLDER);
    const index = await readIndex();
    const caughtUp = stamp === stampOf(index);
    let times = latest(numbersOf(index.changed), changed);
    const copies: string[] = [];
    for (const sheet of sheets) {
      if (written.get(sheet.id) === sheet || sheet === placeholder) continue;
      const text = JSON.stringify(sheet);
      const there = await readText(dir, scoreFile(sheet.id));
      // Changed in another copy of the app since this one last looked: keep that version too.
      if (there && there !== known.get(sheet.id) && !sameScore(there, text)) {
        const copy = otherVersion(normalizeSheet(JSON.parse(there), sheet.title));
        await writeText(dir, scoreFile(copy.id), JSON.stringify(copy));
        times = { ...times, [copy.id]: times[sheet.id] ?? Date.now() };
        copies.push(copy.id);
      }
      await writeText(dir, scoreFile(sheet.id), text);
      // Always dated, or an older journal could pass for newer.
      if (!Number.isFinite(changed[sheet.id])) times = { ...times, [sheet.id]: Date.now() };
      written.set(sheet.id, sheet);
      known.set(sheet.id, text);
    }
    await writeIndex({
      ...index,
      ...(recovered ? { recovered: true } : {}),
      currentSheetId,
      order: [...new Set([...sheets.filter(sheet => sheet !== placeholder).map(sheet => sheet.id), ...orderOf(index), ...copies])],
      changed: times,
    });
    // There is more in the files than this copy shows: the next refresh looks at all of them.
    if (!caughtUp || copies.length) stamp = '';
    try {
      target()?.setItem(FILES_KEY, '1');
      if (journaled.every(sheet => written.get(sheet.id) === sheet)) target()?.removeItem?.(journalKey);
    } catch { /* browser storage is only the safety net here */ }
  }

  async function readDeleted(): Promise<DeletedScore[]> {
    const dir = await folder(DELETED_FOLDER);
    const entries: DeletedScore[] = [];
    for (const id of await namesIn(dir)) {
      try {
        const parsed: unknown = JSON.parse(await readText(dir, scoreFile(id)) ?? 'null');
        if (isRecord(parsed)) entries.push({ sheet: normalizeSheet(parsed.sheet), deletedAt: Number(parsed.deletedAt) || 0 });
      } catch { /* the others are still offered */ }
    }
    return entries.sort((a, b) => b.deletedAt - a.deletedAt);
  }

  const writeDeleted = async (sheet: Sheet) =>
    writeText(await folder(DELETED_FOLDER), scoreFile(sheet.id), JSON.stringify({ deletedAt: Date.now(), sheet }));

  /** The journals of every copy of the app (this one's too), oldest first. */
  function readJournals(): Journal[] {
    const store = target();
    if (!store) return [];
    const keys = new Set([JOURNAL_KEY, journalKey]);
    if (typeof store.key === 'function') {
      for (let index = 0; index < (store.length ?? 0); index++) {
        const key = store.key(index);
        if (key?.startsWith(`${JOURNAL_KEY}:`)) keys.add(key);
      }
    }
    const journals: Journal[] = [];
    for (const key of keys) {
      try {
        const raw = store.getItem(key);
        const parsed: unknown = JSON.parse(raw ?? 'null');
        if (!raw || !isRecord(parsed) || typeof parsed.updatedAt !== 'number' || !Array.isArray(parsed.sheets)) continue;
        journals.push({
          key,
          raw,
          updatedAt: parsed.updatedAt,
          currentSheetId: typeof parsed.currentSheetId === 'string' ? parsed.currentSheetId : '',
          order: orderOf(parsed),
          sheets: parsed.sheets.map((sheet, index) => normalizeSheet(sheet, `Sheet ${index + 1}`)),
          changed: isRecord(parsed.changed) ? numbersOf(parsed.changed) : null,
        });
      } catch { /* an unreadable journal must not keep the others from being read */ }
    }
    return journals.sort((a, b) => a.updatedAt - b.updatedAt);
  }

  /** Journals whose scores have reached the files (unless their copy of the app wrote on meanwhile). */
  function clearJournals(journals: Journal[]): void {
    for (const { key, raw } of journals) {
      try {
        if (target()?.getItem(key) === raw) target()?.removeItem?.(key);
      } catch { /* read again, and found older than the files, next time */ }
    }
  }

  /**
   * Scores left in the store used before the files, but in neither the files nor the deleted
   * ones: lost by an older version. Offered (once) among the recently deleted.
   */
  async function recoverOldWorkspace(present: Set<string>): Promise<void> {
    const old = readStoredWorkspace(storage)?.sheets ?? [];
    const gone = new Set((await readDeleted()).map(entry => entry.sheet.id));
    for (const sheet of old) if (!present.has(sheet.id) && !gone.has(sheet.id) && hasNotes(sheet)) await writeDeleted(sheet);
  }

  async function readPatiently(): Promise<Files> {
    for (const wait of [150, 500]) {
      try {
        return await readFiles();
      } catch {
        await pause(wait);
      }
    }
    return readFiles();
  }

  return {
    kind: 'files',
    async load() {
      let files: Files | null = null;
      let problem = '';
      try {
        files = await readPatiently();
      } catch (error) {
        // Files have never worked here (no trace of them, nor of the journal older versions kept): the caller has another store.
        if (!target()?.getItem(FILES_KEY) && !target()?.getItem(JOURNAL_KEY)) throw error;
        problem = messageOf(error);
      }
      const journals = readJournals();

      if (!files) {
        // The scores are still there: show what the journals have, and let `refresh` bring the rest.
        const sheets = [...new Map(journals.flatMap(journal => journal.sheets).map(sheet => [sheet.id, sheet])).values()];
        if (!sheets.length) sheets.push(placeholder = createNewSheet('New score'));
        return { ...withTimes({ version: 3, currentSheetId: sheets[0].id, sheets, updatedAt: Date.now() }), problem };
      }

      if (!files.scores.length && !journals.some(journal => journal.sheets.length)) {
        // First time with files: bring the scores over from browser storage.
        const library = withTimes(loadWorkspace(storage));
        await enqueue(() => writeFiles(library.sheets, library.currentSheetId, library.changed, true)).catch(() => { /* retried on the next save */ });
        return library;
      }

      for (const { sheet, text } of files.scores) {
        written.set(sheet.id, sheet);
        known.set(sheet.id, text);
      }
      stamp = stampOf(files.index);

      // Pages that closed before their last changes reached the files.
      const sheets = new Map(files.scores.map(({ sheet }) => [sheet.id, sheet]));
      const deletedAt = new Map((await readDeleted().catch(() => [])).map(entry => [entry.sheet.id, entry.deletedAt]));
      let { changed } = files;
      let order: string[] = [];
      let currentSheetId = typeof files.index.currentSheetId === 'string' ? files.index.currentSheetId : '';
      let laidOver = false;
      for (const journal of journals) {
        let newer = false;
        for (const sheet of journal.sheets) {
          const time = journal.changed?.[sheet.id] ?? journal.updatedAt;
          const wanted = !sheets.has(sheet.id) ? journal.updatedAt > (deletedAt.get(sheet.id) ?? 0)
            : journal.changed ? time > (changed[sheet.id] ?? 0) : journal.updatedAt > files.updatedAt;
          if (!wanted) continue;
          sheets.set(sheet.id, sheet);
          changed = { ...changed, [sheet.id]: time };
          newer = true;
        }
        if (journal.updatedAt > files.updatedAt || newer) {
          order = journal.order;
          if (sheets.has(journal.currentSheetId)) currentSheetId = journal.currentSheetId;
        }
        laidOver ||= newer;
      }
      const ids = [...new Set([...order, ...sheets.keys()])].filter(id => sheets.has(id));
      const library: Library = {
        ...withTimes({
          version: 3,
          currentSheetId: sheets.has(currentSheetId) ? currentSheetId : ids[0],
          sheets: ids.map(id => sheets.get(id)!),
          updatedAt: files.updatedAt,
        }, changed),
        ...(files.unreadable ? { problem: `${files.unreadable} of the score files could not be read` } : {}),
      };
      const recover = files.index.recovered !== true;
      if (laidOver || recover) {
        await enqueue(async () => {
          if (recover) await recoverOldWorkspace(new Set(ids));
          await writeFiles(library.sheets, library.currentSheetId, library.changed, true);
          clearJournals(journals);
        }).catch(() => { /* the journals are still there, and it is retried on the next save */ });
      } else {
        clearJournals(journals);
        try { target()?.setItem(FILES_KEY, '1'); } catch { /* only a hint */ }
      }
      return library;
    },
    journal(sheets, currentSheetId, changed = {}) {
      const pending = sheets.filter(sheet => written.get(sheet.id) !== sheet && sheet !== placeholder);
      journaled = pending;
      const now = Date.now();
      target()?.setItem(journalKey, JSON.stringify({
        updatedAt: now,
        currentSheetId,
        order: sheets.map(sheet => sheet.id),
        sheets: pending,
        changed: Object.fromEntries(pending.map(sheet => [sheet.id, changed[sheet.id] ?? now])),
      }));
    },
    save: (sheets, currentSheetId, changed) => enqueue(() => writeFiles(sheets, currentSheetId, changed)),
    refresh: current => enqueue(async () => {
      const index = await readIndex();
      if (stamp && stampOf(index) === stamp) return null;
      const files = await readFiles();
      if (!files.scores.length) return null;
      const gone = new Set((await readDeleted()).map(entry => entry.sheet.id));

      // From here on nothing waits: `current()` cannot change under the merge.
      const disk = new Map(files.scores.map(score => [score.sheet.id, score]));
      const sheets: Sheet[] = [];
      const take = ({ sheet, text }: Files['scores'][number]) => {
        written.set(sheet.id, sheet);
        known.set(sheet.id, text);
        sheets.push(sheet);
      };
      for (const sheet of current()) {
        const theirs = disk.get(sheet.id);
        disk.delete(sheet.id);
        const untouched = written.get(sheet.id) === sheet;
        if (!theirs) {
          if (sheet === placeholder || (untouched && gone.has(sheet.id))) continue;
          // Not deleted by anyone, yet its file is missing: written again from here.
          written.delete(sheet.id);
          known.delete(sheet.id);
          sheets.push(sheet);
        } else if (theirs.text === known.get(sheet.id) || sameScore(theirs.text, JSON.stringify(sheet))) {
          known.set(sheet.id, theirs.text);
          sheets.push(sheet);
        } else if (untouched) {
          take(theirs);
        } else {
          known.set(sheet.id, theirs.text);
          sheets.push(sheet, otherVersion(theirs.sheet));
        }
      }
      for (const [id, score] of disk) if (!removing.has(id)) take(score);
      if (!sheets.length) return null;
      placeholder = null;
      stamp = files.unreadable ? '' : stampOf(files.index);
      return { sheets, changed: files.changed, unsaved: sheets.some(sheet => written.get(sheet.id) !== sheet) };
    }),
    remove(sheet) {
      removing.add(sheet.id);
      return enqueue(async () => {
        // First into the deleted ones, then out of the scores: interrupted, it is in both, never in neither.
        await writeDeleted(sheet);
        await removeFile(await folder(SCORES_FOLDER), scoreFile(sheet.id));
        written.delete(sheet.id);
        known.delete(sheet.id);
        const index = await readIndex();
        const caughtUp = stamp === stampOf(index);
        await writeIndex({ ...index, order: orderOf(index).filter(id => id !== sheet.id) });
        if (!caughtUp) stamp = '';
      }).finally(() => { removing.delete(sheet.id); });
    },
    deleted: () => enqueue(readDeleted),
    restore: id => enqueue(async () => {
      const entry = (await readDeleted()).find(candidate => candidate.sheet.id === id);
      if (!entry) return null;
      const text = JSON.stringify(entry.sheet);
      await writeText(await folder(SCORES_FOLDER), scoreFile(id), text);
      written.set(id, entry.sheet);
      known.set(id, text);
      await removeFile(await folder(DELETED_FOLDER), scoreFile(id));
      return entry.sheet;
    }),
    forget: id => enqueue(async () => removeFile(await folder(DELETED_FOLDER), scoreFile(id))),
  };
}

/** Where scores live on this device. */
export function openLibrary(): LibraryStore {
  return opfsAvailable()
    ? createFileLibrary(() => navigator.storage.getDirectory() as unknown as Promise<OpfsDirectory>)
    : createBrowserLibrary();
}
