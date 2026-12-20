import { enhanceGray, grayIntoRgba, rgbaToGray, type EnhanceOptions } from './page-enhance';
import { detectPage, type DetectOptions, type PageDetection } from './page-detect';

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (result: never) => void; reject: (error: Error) => void }>();

function getWorker(): Worker | null {
  if (worker) return worker;
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return null;
  try {
    worker = new Worker(new URL('./page-enhance.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }
  worker.onmessage = (event: MessageEvent<{ id: number; result?: never; error?: string }>) => {
    const job = pending.get(event.data.id);
    if (!job) return;
    pending.delete(event.data.id);
    if (event.data.result !== undefined) job.resolve(event.data.result);
    else job.reject(new Error(event.data.error ?? 'Reading the picture failed'));
  };
  return worker;
}

function inWorker<T>(message: object): Promise<T> | null {
  const target = getWorker();
  if (!target) return null;
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (result: never) => void, reject });
    target.postMessage({ id, ...message });
  });
}

/** The picture as a canvas on the main thread, for browsers without workers or OffscreenCanvas. */
async function canvasHere(blob: Blob) {
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No 2D canvas in this browser');
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  return { canvas, context, image: context.getImageData(0, 0, canvas.width, canvas.height) };
}

/** An enhanced, display-only copy of a page picture (see page-enhance), made off the main thread. */
export async function enhancePageBlob(blob: Blob, options: EnhanceOptions): Promise<Blob> {
  const job = inWorker<Blob>({ kind: 'enhance', blob, options });
  if (job) return job;
  const { canvas, context, image } = await canvasHere(blob);
  grayIntoRgba(enhanceGray(rgbaToGray(image.data), canvas.width, canvas.height, options), image.data);
  context.putImageData(image, 0, 0);
  return new Promise((resolve, reject) => canvas.toBlob(result => result ? resolve(result) : reject(new Error('Enhancing failed')), 'image/png'));
}

/** Staffs, note heads and barlines found in a page picture (see page-detect), off the main thread. */
export async function detectPageBlob(blob: Blob, options: DetectOptions): Promise<PageDetection> {
  const job = inWorker<PageDetection>({ kind: 'detect', blob, options });
  if (job) return job;
  const { canvas, image } = await canvasHere(blob);
  return detectPage(rgbaToGray(image.data), canvas.width, canvas.height, options);
}
