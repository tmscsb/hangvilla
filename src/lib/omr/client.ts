/**
 * The app's side of the note reader: hands page pictures to the worker (omr.worker.ts)
 * and reports how far it is.
 */
import type { OmrRequest } from './omr.worker';
import type { PageSymbols } from './reader';

export type OmrProgress =
  /** The one-time download of the reader's models. */
  | { phase: 'download'; loaded: number; total: number }
  /** Starting the engine (a few seconds). */
  | { phase: 'start' }
  /** Reading: staffs done of how many, and how much of the current one (0…1); then the lines of words. */
  | { phase: 'read'; staff: number; staffs: number; part: number; again: boolean; words?: boolean };

/** `scale`: the picture was read at this fraction of its size; positions are in that smaller picture. */
export type ReadPage = PageSymbols & { scale: number };

export class ReadingCancelled extends Error {
  constructor() { super('Reading was stopped'); }
}

type Reply = { id: number; progress?: OmrProgress; result?: unknown; error?: string };

let worker: Worker | null = null;
let nextId = 1;
const jobs = new Map<number, { resolve: (result: never) => void; reject: (error: Error) => void; onProgress?: (progress: OmrProgress) => void }>();

function getWorker(): Worker {
  if (worker) return worker;
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') throw new Error('This browser cannot read notes from a picture. Try a current Chrome, Edge, Firefox or Safari.');
  worker = new Worker(new URL('./omr.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (event: MessageEvent<Reply>) => {
    const job = jobs.get(event.data.id);
    if (!job) return;
    if (event.data.progress) { job.onProgress?.(event.data.progress); return; }
    jobs.delete(event.data.id);
    if (event.data.result !== undefined) job.resolve(event.data.result as never);
    else job.reject(event.data.error === 'cancelled' ? new ReadingCancelled() : new Error(event.data.error ?? 'Reading the page failed'));
  };
  worker.onerror = event => {
    // The worker itself broke (out of memory on a small phone, usually): fail what was waiting and start afresh next time.
    for (const job of jobs.values()) job.reject(new Error(event.message || 'The note reader stopped unexpectedly'));
    jobs.clear();
    worker?.terminate();
    worker = null;
  };
  return worker;
}

function ask<T>(message: Omit<OmrRequest, 'id'>, onProgress?: (progress: OmrProgress) => void): { id: number; done: Promise<T> } {
  const id = nextId++;
  const done = new Promise<T>((resolve, reject) => {
    try {
      const target = getWorker();
      jobs.set(id, { resolve: resolve as (result: never) => void, reject, onProgress });
      target.postMessage({ id, ...message });
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
  return { id, done };
}

/** Megabytes-to-be: how much the reader still has to download before it can read (0 when ready). */
export function readerDownloadSize(): Promise<number> {
  return ask<{ toDownload: number }>({ kind: 'status' } as never).done.then(status => status.toDownload);
}

/** Starts the engine now, so that the first reading need not wait for it. Never downloads the models. */
export function warmUpReader(): void {
  // Nothing to report: if it fails, the reading tries again and says why.
  ask({ kind: 'warm' } as never).done.catch(() => {});
}

/** Reads one page picture. `signal` stops it (the promise then rejects with ReadingCancelled). */
export function readPagePicture(blob: Blob, onProgress: (progress: OmrProgress) => void, signal?: AbortSignal): Promise<ReadPage> {
  const { id, done } = ask<ReadPage>({ kind: 'read', blob } as never, onProgress);
  signal?.addEventListener('abort', () => worker?.postMessage({ id, kind: 'cancel' }), { once: true });
  return done;
}
