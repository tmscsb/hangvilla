/**
 * Keeping the scores in a folder of the device as well (score-folder.ts): choosing it, asking
 * for it again when the browser wants that, and writing every change to it a moment later.
 * Only some browsers let a site do this (Chrome and Edge; Brave blocks it).
 */
import { app, sheetHasNotes } from './state.svelte';
import type { Sheet } from './music';
import { FOLDER_NAME, createScoreFolder, planFolder, type ScoreFolder } from './score-folder';
import type { OpfsDirectory } from './trace-storage';

type Permission = 'granted' | 'denied' | 'prompt';
interface FolderHandle extends OpfsDirectory {
  readonly name: string;
  queryPermission?(options: { mode: 'readwrite' }): Promise<Permission>;
  requestPermission?(options: { mode: 'readwrite' }): Promise<Permission>;
}
type Picker = (options: { id: string; mode: 'readwrite'; startIn: 'documents' }) => Promise<FolderHandle>;

/** Long enough that typing notes does not write a file per note. */
const WRITE_DELAY_MS = 2500;
const DATABASE = 'hangvilla-folder';
const STORE = 'handles';

const picker = (): Picker | undefined => typeof window === 'undefined' ? undefined : (window as { showDirectoryPicker?: Picker }).showDirectoryPicker?.bind(window);
const nameOf = (error: unknown) => error instanceof Error || error instanceof DOMException ? error.name : '';

/** The chosen folder is remembered in the browser's database (the only place that can hold one). */
async function inStore<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => { request.result.createObjectStore(STORE); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(STORE, mode);
      const request = work(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = transaction.onerror = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

class FolderState {
  readonly supported = !!picker();
  /** `ask`: the browser wants the user's yes again; `lost`: the folder cannot be written. */
  status = $state<'off' | 'ask' | 'on' | 'lost'>('off');
  name = $state('');
  busy = $state(false);

  private handle: FolderHandle | null = null;
  private folder: ScoreFolder | null = null;
  /** What the files hold, by score id (the very objects written, to tell what changed). */
  private written = new Map<string, Sheet>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  /** Once, when the app has opened: go on with the folder chosen earlier. */
  async start(): Promise<void> {
    if (!this.supported) return;
    app.onSaved = () => this.changed();
    app.onDeleted = sheet => { void this.run(folder => folder.bin(sheet).then(() => { this.written.delete(sheet.id); })); };
    app.onForgotten = id => { void this.run(folder => folder.forget(id)); };
    const handle = await inStore<FolderHandle | undefined>('readonly', store => store.get('folder')).catch(() => undefined);
    if (!handle) return;
    this.handle = handle;
    this.name = handle.name;
    if (await this.allowed()) await this.connect();
    else {
      this.status = 'ask';
      app.notify('Your song folder needs your OK again: open “Your scores”', 'warn');
    }
  }

  /** Let the user choose a folder (needs a tap). */
  async choose(): Promise<void> {
    const pick = picker();
    if (!pick || this.busy) return;
    try {
      const chosen = await pick({ id: 'hangvilla', mode: 'readwrite', startIn: 'documents' });
      const handle = chosen.name.toLowerCase() === FOLDER_NAME.toLowerCase() ? chosen
        : await chosen.getDirectoryHandle(FOLDER_NAME, { create: true }) as FolderHandle;
      this.handle = handle;
      this.name = handle.name;
      this.folder = null;
      await inStore('readwrite', store => store.put(handle, 'folder')).catch(() => { /* works until the app is closed */ });
      await this.connect();
    } catch (error) {
      if (nameOf(error) !== 'AbortError') app.notify('This folder cannot be used. Try another one, for example a new folder in Documents', 'warn');
    }
  }

  /** Ask the browser for the folder again (needs a tap). */
  async allow(): Promise<void> {
    if (this.busy) return;
    const answer = await this.handle?.requestPermission?.({ mode: 'readwrite' }).catch(() => 'denied' as const);
    if (answer === 'granted') await this.connect();
  }

  /** Stop writing to the folder. Its files stay. */
  async stop(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.handle = this.folder = null;
    this.written.clear();
    this.status = 'off';
    await inStore('readwrite', store => store.delete('folder')).catch(() => {});
  }

  /** Write what is still waiting (the app goes to the background), or look whether the folder is still ours (it comes back). */
  async visibility(hidden: boolean): Promise<void> {
    if (hidden) {
      if (this.timer) await this.flush();
    } else if (this.status === 'on' && !await this.allowed()) this.status = 'ask';
  }

  private async allowed(): Promise<boolean> {
    if (!this.handle?.queryPermission) return !!this.handle;
    return await this.handle.queryPermission({ mode: 'readwrite' }).catch(() => 'denied') === 'granted';
  }

  /** Bring folder and library together, then keep the folder in step. */
  private async connect(): Promise<void> {
    const { handle } = this;
    if (!handle) return;
    this.busy = true;
    const folder = createScoreFolder(handle);
    this.folder = folder;
    this.written.clear();
    await this.run(async () => {
      const found = await folder.read();
      const deleted = await app.deletedIds();
      const plan = planFolder(found, app.sheets, app.sheetTimes, deleted);
      for (const sheet of plan.same) this.written.set(sheet.id, sheet);
      if (plan.add.length) app.addFromFolder(plan.add);
      for (const sheet of plan.bin) await folder.bin(sheet);
      await this.writeChanged(folder);
      this.status = 'on';
    });
    this.busy = false;
  }

  private changed(): void {
    if (this.status !== 'on') return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.flush(); }, WRITE_DELAY_MS);
  }

  private flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    return this.run(folder => this.writeChanged(folder));
  }

  private async writeChanged(folder: ScoreFolder): Promise<void> {
    for (const sheet of app.sheets) {
      if (this.written.get(sheet.id) === sheet) continue;
      if (!this.written.has(sheet.id) && !sheetHasNotes(sheet)) continue; // an empty new score is not worth a file yet
      await folder.write(sheet);
      this.written.set(sheet.id, sheet);
    }
  }

  /** One after another, here and across the open copies of the app. */
  private run(work: (folder: ScoreFolder) => Promise<void>): Promise<void> {
    const { folder } = this;
    if (!folder) return Promise.resolve();
    const step = async () => {
      if (this.folder !== folder) return; // another folder was chosen meanwhile
      try {
        await work(folder);
      } catch (error) {
        if (this.folder !== folder) return;
        this.status = nameOf(error) === 'NotAllowedError' ? 'ask' : 'lost';
        app.notify(this.status === 'ask' ? 'Your song folder needs your OK again: open “Your scores”' : 'The song folder could not be written. Your songs are still saved in the app', 'warn');
      }
    };
    const next = this.queue.then(async () => { await (navigator.locks ? navigator.locks.request('hangvilla-folder', step) : step()); }).catch(() => {});
    this.queue = next;
    return next;
  }
}

export const folder = new FolderState();
