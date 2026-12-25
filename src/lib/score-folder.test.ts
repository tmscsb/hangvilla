import { describe, expect, test } from 'bun:test';
import { importScore } from './interchange';
import { createNewSheet, type Sheet } from './music';
import { createScoreFolder, fileNameOf, planFolder } from './score-folder';
import type { OpfsDirectory, OpfsFile } from './trace-storage';

let clock = 1000;
class Folder implements OpfsDirectory {
  dirs = new Map<string, Folder>();
  files = new Map<string, { text: string; at: number }>();
  put(name: string, text: string): void { this.files.set(name, { text, at: ++clock }); }
  async getDirectoryHandle(name: string): Promise<OpfsDirectory> {
    if (!this.dirs.has(name)) this.dirs.set(name, new Folder());
    return this.dirs.get(name)!;
  }
  async getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFile> {
    if (!this.files.has(name) && !options?.create) throw Object.assign(new Error('missing'), { name: 'NotFoundError' });
    return {
      getFile: async () => { const file = this.files.get(name)!; return new File([file.text], name, { lastModified: file.at }); },
      createWritable: async () => { let text = ''; return { write: async data => { text = String(data); }, close: async () => this.put(name, text) }; },
    };
  }
  async removeEntry(name: string): Promise<void> {
    if (!this.files.delete(name)) throw Object.assign(new Error('missing'), { name: 'NotFoundError' });
  }
  async *keys(): AsyncIterable<string> { yield* [...this.files.keys(), ...this.dirs.keys()]; }
}
const names = (dir: Folder) => [...dir.files.keys()].sort();
const retitle = (sheet: Sheet, title: string): Sheet => ({ ...sheet, title });

describe('scores in a folder', () => {
  test('a file per score, named after it, that opens by itself', async () => {
    const dir = new Folder();
    const folder = createScoreFolder(dir);
    const [a, b] = [createNewSheet('Csendes éj'), createNewSheet('87/a: Magasztaljuk?')];
    await folder.write(a);
    await folder.write(b);
    expect(names(dir)).toEqual(['87 a Magasztaljuk.json', 'Csendes éj.json']);
    expect(importScore(dir.files.get('Csendes éj.json')!.text).ok).toBe(true);
    // The browser's data is gone; the folder is chosen again.
    expect((await createScoreFolder(dir).read()).map(({ sheet }) => sheet)).toEqual([a, b]);
  });

  test('a new title renames the file; the same title twice gets a number', async () => {
    const dir = new Folder();
    const folder = createScoreFolder(dir);
    const [a, b] = [createNewSheet('Song'), createNewSheet('Song')];
    await folder.write(a);
    await folder.write(b);
    expect(names(dir)).toEqual(['Song (2).json', 'Song.json']);
    await folder.write(retitle(a, 'Other'));
    await folder.write({ ...b, tempo: 77 });
    expect(names(dir)).toEqual(['Other.json', 'Song.json']); // the plain name is free again
  });

  test("the user's own files are left alone", async () => {
    const dir = new Folder();
    dir.put('Song.json', '{"mine":true}');
    dir.put('broken.json', '{');
    dir.put('photo.jpg', 'x');
    const folder = createScoreFolder(dir);
    expect(await folder.read()).toEqual([]);
    const song = createNewSheet('Song');
    await folder.write(song);
    expect(names(dir)).toEqual(['Song (2).json', 'Song.json', 'broken.json', 'photo.jpg']);
    dir.put('Song (2).json', '{"mine":true}');
    await folder.bin(song);
    expect(dir.files.get('Song.json')!.text).toBe('{"mine":true}');
    expect(names(dir)).toContain('Song (2).json');
  });

  test('a deleted score moves to Deleted, and comes back or goes for good', async () => {
    const dir = new Folder();
    const folder = createScoreFolder(dir);
    const song = createNewSheet('Song');
    await folder.write(song);
    await folder.bin(song);
    expect(names(dir)).toEqual([]);
    expect(names(dir.dirs.get('Deleted')!)).toEqual(['Song.json']);
    await folder.write(song);
    expect(names(dir)).toEqual(['Song.json']);
    expect(names(dir.dirs.get('Deleted')!)).toEqual([]);
    await folder.bin(song);
    const later = createScoreFolder(dir);
    await later.read();
    await later.forget(song.id);
    expect(names(dir.dirs.get('Deleted')!)).toEqual([]);
  });

  test('a file changed by someone else is kept beside ours', async () => {
    const dir = new Folder();
    const folder = createScoreFolder(dir);
    const song = createNewSheet('Song');
    await folder.write(song);
    dir.put('Song.json', JSON.stringify({ ...song, tempo: 44 }));
    await folder.write({ ...song, tempo: 99 });
    const found = await createScoreFolder(dir).read();
    expect(found.map(({ sheet }) => [sheet.title, sheet.tempo]).sort()).toEqual([['Song (other version)', 44], ['Song', 99]]);
  });

  test('names every system accepts', () => {
    expect(fileNameOf('a\\b/c:*?"<>|d')).toBe('a b c d');
    expect(fileNameOf(' ..  ')).toBe('Score');
    expect(fileNameOf('CON')).toBe('Score CON');
    expect(fileNameOf('x'.repeat(300))).toHaveLength(80);
  });
});

describe('bringing folder and library together', () => {
  const song = createNewSheet('Song');
  const plan = (found: Sheet, modified: number, sheets: Sheet[], deleted: string[] = []) => planFolder([{ sheet: found, modified }], sheets, { [song.id]: 50 }, new Set(deleted));
  test('what only the folder has comes in, unless it was deleted here', () => {
    expect(plan(song, 1, []).add).toEqual([song]);
    expect(plan(song, 1, [], [song.id])).toEqual({ add: [], same: [], bin: [song] });
  });
  test('the same score is left as it is; an older file is written again; a newer one is kept beside', () => {
    expect(plan({ ...song }, 99, [song])).toEqual({ add: [], same: [song], bin: [] });
    expect(plan({ ...song, tempo: 44 }, 40, [song])).toEqual({ add: [], same: [], bin: [] });
    const { add: [copy] } = plan({ ...song, tempo: 44 }, 60, [song]);
    expect([copy.title, copy.tempo, copy.id === song.id]).toEqual(['Song (from the folder)', 44, false]);
  });
});
