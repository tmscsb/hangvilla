/**
 * Checking a score that was read from photos: next to the bar the cursor is in, the same
 * bar cut out of the photo, and what the reader was unsure about there.
 *
 * What is kept per score (in the app's own files, beside the page pictures the tracer
 * also uses): where every bar is on the pictures, and the list of things to check, each
 * with whether it has been looked at. Bars are remembered by the id of the top staff's
 * measure, so adding or removing bars elsewhere does not shift them.
 */
import type { ChoirVoice, Sheet } from './music';
import type { BarCheck, BarPlace } from './omr/score-from-pages';
import { traceStorage } from './trace-storage';

export interface StoredCheck {
  measureId: string;
  voice?: ChoirVoice;
  message: string;
  done: boolean;
}

export interface StoredPlace {
  measureId: string;
  /** The page picture (a trace asset). */
  assetId: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface ReadingCheck {
  sheetId: string;
  checks: StoredCheck[];
  places: StoredPlace[];
}

const KEY = (sheetId: string) => `hangvilla-check-${sheetId}`;
const FOLDER = 'checks';

async function folder(): Promise<FileSystemDirectoryHandle | null> {
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(FOLDER, { create: true });
    return 'createWritable' in FileSystemFileHandle.prototype ? dir : null;
  } catch {
    return null;
  }
}

async function write(check: ReadingCheck): Promise<void> {
  const text = JSON.stringify(check);
  const dir = await folder();
  if (dir) {
    const writable = await (await dir.getFileHandle(`${check.sheetId}.json`, { create: true })).createWritable();
    await writable.write(text);
    await writable.close();
    return;
  }
  try { localStorage.setItem(KEY(check.sheetId), text); } catch { /* full: the score itself is safe, only the photo links are lost */ }
}

async function read(sheetId: string): Promise<ReadingCheck | null> {
  try {
    const dir = await folder();
    const text = dir
      ? await (await (await dir.getFileHandle(`${sheetId}.json`)).getFile()).text()
      : localStorage.getItem(KEY(sheetId));
    const value = text ? JSON.parse(text) as ReadingCheck : null;
    return value && Array.isArray(value.checks) && Array.isArray(value.places) ? value : null;
  } catch {
    return null;
  }
}

export async function deleteReadingCheck(sheetId: string): Promise<void> {
  try { localStorage.removeItem(KEY(sheetId)); } catch { /* nothing stored */ }
  try { await (await folder())?.removeEntry(`${sheetId}.json`); } catch { /* nothing stored */ }
}

/** Ties what the reader found (bars by index) to the finished score (bars by id). */
export function toReadingCheck(sheet: Sheet, checks: BarCheck[], places: BarPlace[], assetIds: string[]): ReadingCheck {
  const ids = sheet.staves[0]?.measures.map(measure => measure.id) ?? [];
  return {
    sheetId: sheet.id,
    checks: checks.filter(check => ids[check.measure]).map(check => ({ measureId: ids[check.measure], ...(check.voice ? { voice: check.voice } : {}), message: check.message, done: false })),
    places: places.filter(place => ids[place.measure] && assetIds[place.page]).map(({ measure, page, ...box }) => ({ measureId: ids[measure], assetId: assetIds[page], ...box })),
  };
}

class ReadingCheckState {
  /** The current score's check, when it was read from photos. */
  current = $state.raw<ReadingCheck | null>(null);
  /** The strip with the photo is showing. */
  open = $state(false);
  private loadedFor: string | null = null;
  private pictures = new Map<string, Promise<ImageBitmap | null>>();

  /** Called when another score is opened. */
  async load(sheetId: string): Promise<void> {
    if (this.loadedFor === sheetId) return;
    this.loadedFor = sheetId;
    this.current = null;
    this.open = false;
    this.forgetPictures();
    const check = await read(sheetId);
    if (this.loadedFor === sheetId) this.current = check;
  }

  /** A score that was just read: keep its check and show the strip. */
  async start(check: ReadingCheck, pictures: Array<{ id: string; blob: Blob }> = []): Promise<void> {
    this.loadedFor = check.sheetId;
    this.forgetPictures();
    // The pictures are at hand (they are still being written to the device's files).
    for (const { id, blob } of pictures) this.pictures.set(id, createImageBitmap(blob).catch(() => null));
    this.current = check;
    this.open = true;
    await write(check);
  }

  get remaining(): number {
    return new Set((this.current?.checks ?? []).filter(check => !check.done).map(check => check.measureId)).size;
  }

  checksOf(measureId: string | undefined): StoredCheck[] {
    return (this.current?.checks ?? []).filter(check => check.measureId === measureId);
  }

  placeOf(measureId: string | undefined): StoredPlace | null {
    return this.current?.places.find(place => place.measureId === measureId) ?? null;
  }

  /** The bar has been compared with the photo. */
  setDone(measureId: string, done: boolean): void {
    if (!this.current) return;
    this.current = { ...this.current, checks: this.current.checks.map(check => check.measureId === measureId ? { ...check, done } : check) };
    void write(this.current);
  }

  /** The page picture, decoded once and shared by every bar on it. */
  picture(assetId: string): Promise<ImageBitmap | null> {
    let picture = this.pictures.get(assetId);
    if (!picture) {
      picture = traceStorage.loadAsset(assetId).then(blob => blob ? createImageBitmap(blob) : null).catch(() => null);
      this.pictures.set(assetId, picture);
    }
    return picture;
  }

  private forgetPictures(): void {
    for (const picture of this.pictures.values()) void picture.then(bitmap => bitmap?.close());
    this.pictures.clear();
  }
}

export const readingCheck = new ReadingCheckState();
