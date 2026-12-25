/**
 * Scores as files in a folder the user chose on the device (Documents, a synced folder…),
 * outside the browser's own storage: clearing the browser's data does not touch them.
 *
 * One file per score, named after it and in the format "Save file" writes, so each also
 * opens by itself. Deleted scores move to the `Deleted` folder inside. The library
 * (library-storage.ts) stays the working copy; folder.svelte.ts keeps this one in step.
 *
 * The folder is the user's: files that are not scores are never read as such, written over
 * or removed, and a score file changed by someone else (a synced folder) is kept beside ours.
 */
import { genId, type Sheet } from './music';
import { isRecord, normalizeSheet } from './score';
import type { OpfsDirectory } from './trace-storage';

export interface FolderScore {
  sheet: Sheet;
  /** When the file was last written (ms). */
  modified: number;
}

export interface ScoreFolder {
  /** The scores in the folder (the latest file of each). */
  read(): Promise<FolderScore[]>;
  /** Write a score to its file; a renamed score gets a new file name. */
  write(sheet: Sheet): Promise<void>;
  /** Move a score to the deleted ones. */
  bin(sheet: Sheet): Promise<void>;
  /** Remove a deleted score for good. */
  forget(id: string): Promise<void>;
}

/** The folder made inside the one that was chosen, unless that is it already. */
export const FOLDER_NAME = 'Hangvilla';
const BIN_NAME = 'Deleted';
const isMissing = (error: unknown) => error instanceof Error && error.name === 'NotFoundError';

/** Whether two scores say the same, whatever the order of their fields. */
export const sameContent = (a: Sheet, b: Sheet) => JSON.stringify(normalizeSheet(a)) === JSON.stringify(normalizeSheet(b));

/** A title as a file name every system accepts. */
export function fileNameOf(title: string): string {
  const name = title.normalize('NFC').replace(/[\\/:*?"<>|~\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').slice(0, 80).replace(/^[. ]+|[. ]+$/g, '');
  return !name || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name) ? `Score ${name}`.trim() : name;
}

function scoreIn(text: string): Sheet | null {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) && typeof value.id === 'string' && value.id && Array.isArray(value.staves) ? normalizeSheet(value) : null;
  } catch {
    return null;
  }
}

/** One folder of score files: which score is in which file, and what that file said when last seen. */
function scoreFiles(dir: () => Promise<OpfsDirectory>) {
  const files = new Map<string, { name: string; text: string }>();

  async function textOf(name: string): Promise<string | null> {
    try {
      return await (await (await (await dir()).getFileHandle(name)).getFile()).text();
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async function put(name: string, text: string): Promise<void> {
    const writable = await (await (await dir()).getFileHandle(name, { create: true })).createWritable();
    await writable.write(text);
    await writable.close();
  }

  async function take(name: string): Promise<void> {
    try {
      await (await dir()).removeEntry(name);
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }

  /** `Title.json`, or `Title (2).json`… when that is another score's, or not a score at all. */
  async function nameFor(sheet: Sheet): Promise<string> {
    const base = fileNameOf(sheet.title);
    for (let count = 1; ; count++) {
      const name = `${base}${count > 1 ? ` (${count})` : ''}.json`;
      if (name === files.get(sheet.id)?.name) return name;
      const there = await textOf(name);
      if (there === null || scoreIn(there)?.id === sheet.id) return name;
    }
  }

  async function write(sheet: Sheet): Promise<void> {
    const text = JSON.stringify(sheet, null, 1);
    const before = files.get(sheet.id);
    const name = await nameFor(sheet);
    for (const place of new Set([name, ...(before ? [before.name] : [])])) {
      const there = await textOf(place);
      const other = there !== null && there !== text && !(before?.name === place && before.text === there) ? scoreIn(there) : null;
      // Written by someone else since we looked: that version becomes a score of its own.
      if (other && !sameContent(other, sheet)) await write({ ...other, id: genId(), title: `${other.title} (other version)` });
    }
    await put(name, text);
    files.set(sheet.id, { name, text });
    if (before && before.name !== name) await take(before.name);
  }

  return {
    async read(): Promise<FolderScore[]> {
      const folder = await dir();
      const names: string[] = [];
      if (folder.keys) for await (const name of folder.keys()) if (/\.json$/i.test(name)) names.push(name);
      const latest = new Map<string, FolderScore>();
      files.clear();
      for (const name of names) {
        let file: Blob & { lastModified?: number };
        try {
          file = await (await folder.getFileHandle(name)).getFile();
        } catch (error) {
          if (isMissing(error) || (error instanceof Error && error.name === 'TypeMismatchError')) continue;
          throw error;
        }
        const text = await file.text();
        const sheet = scoreIn(text);
        const modified = file.lastModified ?? 0;
        if (!sheet || (latest.get(sheet.id)?.modified ?? -1) >= modified) continue;
        latest.set(sheet.id, { sheet, modified });
        files.set(sheet.id, { name, text });
      }
      return [...latest.values()];
    },
    write,
    has: (id: string) => files.has(id),
    async remove(id: string): Promise<void> {
      const file = files.get(id);
      if (!file) return;
      // Only when it still is that score: the user may have put something else there.
      const there = await textOf(file.name);
      if (there !== null && scoreIn(there)?.id === id) await take(file.name);
      files.delete(id);
    },
  };
}

export function createScoreFolder(dir: OpfsDirectory): ScoreFolder {
  const scores = scoreFiles(async () => dir);
  const bin = scoreFiles(() => dir.getDirectoryHandle(BIN_NAME, { create: true }));
  return {
    async read() {
      const found = await scores.read();
      await bin.read();
      return found;
    },
    async write(sheet) {
      await scores.write(sheet);
      if (bin.has(sheet.id)) await bin.remove(sheet.id); // brought back
    },
    async bin(sheet) {
      if (!scores.has(sheet.id)) return;
      await bin.write(sheet);
      await scores.remove(sheet.id);
    },
    forget: id => bin.remove(id),
  };
}

export interface FolderPlan {
  /** Scores to add to the library: those only the folder has, and its own newer version of others. */
  add: Sheet[];
  /** Scores of the library whose file is up to date. */
  same: Sheet[];
  /** Deleted in the app while the folder was away. */
  bin: Sheet[];
}

/** What to do with the scores found in the folder. Nothing in the library is replaced or removed. */
export function planFolder(found: FolderScore[], sheets: Sheet[], changed: Record<string, number>, deleted: ReadonlySet<string>): FolderPlan {
  const here = new Map(sheets.map(sheet => [sheet.id, sheet]));
  const plan: FolderPlan = { add: [], same: [], bin: [] };
  for (const { sheet, modified } of found) {
    const mine = here.get(sheet.id);
    if (!mine) (deleted.has(sheet.id) ? plan.bin : plan.add).push(sheet);
    else if (sameContent(mine, sheet)) plan.same.push(mine);
    // Older than ours: it is simply written again. Newer: changed elsewhere, both are kept.
    else if (modified > (changed[sheet.id] ?? 0)) plan.add.push({ ...sheet, id: genId(), title: `${sheet.title} (from the folder)` });
  }
  return plan;
}
