/// <reference lib="webworker" />
/**
 * The note reader, off the main thread: a page picture comes in, its symbols go out
 * (reader.ts readPageSymbols). The engine (onnxruntime) and the models are loaded the
 * first time a page is read and stay loaded for the next ones.
 */
import { rgbaToGray } from '../page-enhance';
import { loadModels, modelsToDownload } from './models';
import { readPageSymbols } from './reader';
import type { StaffReader } from './tromr';

export type OmrRequest =
  | { id: number; kind: 'status' }
  | { id: number; kind: 'read'; blob: Blob }
  | { id: number; kind: 'cancel' };

/** Longer sides than this add nothing a staff picture (1280 wide) can show. */
const LONGEST_SIDE = 3400;

let reader: Promise<StaffReader> | null = null;
const cancelled = new Set<number>();
const post = (message: object) => (self as unknown as Worker).postMessage(message);

function startReader(id: number): Promise<StaffReader> {
  reader ??= (async () => {
    const models = await loadModels(progress => post({ id, progress: { phase: 'download', ...progress } }));
    post({ id, progress: { phase: 'start' } });
    // The engine is the site's own copy of onnxruntime-web, loaded as it is (scripts/omr-models.ts).
    const ort = await import(/* @vite-ignore */ `${models.engine}ort.wasm.min.mjs`) as typeof import('onnxruntime-web');
    ort.env.wasm.wasmPaths = models.engine;
    // Several threads only where the page is allowed shared memory; never all cores (phones get hot).
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1)) : 1;
    const options = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' } as const;
    const encoder = await ort.InferenceSession.create(models.encoder, options);
    const decoder = await ort.InferenceSession.create(models.decoder, options);
    return { ort: ort as never, encoder: encoder as never, decoder: decoder as never };
  })();
  reader.catch(() => { reader = null; });
  return reader;
}

self.onmessage = async (event: MessageEvent<OmrRequest>) => {
  const request = event.data;
  const { id } = request;
  try {
    if (request.kind === 'cancel') {
      cancelled.add(id);
      return;
    }
    if (request.kind === 'status') {
      post({ id, result: { toDownload: await modelsToDownload() } });
      return;
    }
    const staffReader = await startReader(id);
    const bitmap = await createImageBitmap(request.blob);
    const scale = Math.min(1, LONGEST_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('No 2D canvas in this browser');
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const gray = rgbaToGray(context.getImageData(0, 0, canvas.width, canvas.height).data);
    const result = await readPageSymbols(staffReader, gray, canvas.width, canvas.height, progress => {
      post({ id, progress: { phase: 'read', ...progress } });
      return !cancelled.has(id);
    });
    if (cancelled.delete(id)) post({ id, error: 'cancelled' });
    else post({ id, result: { ...result, scale } });
  } catch (error) {
    cancelled.delete(id);
    post({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
