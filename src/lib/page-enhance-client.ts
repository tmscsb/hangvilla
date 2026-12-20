import { enhanceGray, grayIntoRgba, rgbaToGray, type EnhanceOptions } from './page-enhance';

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (blob: Blob) => void; reject: (error: Error) => void }>();

function getWorker(): Worker | null {
  if (worker) return worker;
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return null;
  try {
    worker = new Worker(new URL('./page-enhance.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }
  worker.onmessage = (event: MessageEvent<{ id: number; blob?: Blob; error?: string }>) => {
    const job = pending.get(event.data.id);
    if (!job) return;
    pending.delete(event.data.id);
    if (event.data.blob) job.resolve(event.data.blob);
    else job.reject(new Error(event.data.error ?? 'Enhancing failed'));
  };
  return worker;
}

/** Same work on the main thread, for browsers without workers or OffscreenCanvas. */
async function enhanceHere(blob: Blob, options: EnhanceOptions): Promise<Blob> {
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No 2D canvas in this browser');
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  grayIntoRgba(enhanceGray(rgbaToGray(image.data), canvas.width, canvas.height, options), image.data);
  context.putImageData(image, 0, 0);
  return new Promise((resolve, reject) => canvas.toBlob(result => result ? resolve(result) : reject(new Error('Enhancing failed')), 'image/png'));
}

/** An enhanced, display-only copy of a page picture (see page-enhance), made off the main thread. */
export function enhancePageBlob(blob: Blob, options: EnhanceOptions): Promise<Blob> {
  const target = getWorker();
  if (!target) return enhanceHere(blob, options);
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    target.postMessage({ id, blob, options });
  });
}
