/// <reference lib="webworker" />
/**
 * The note reader, off the main thread: a page picture comes in, its symbols go out
 * (reader.ts readPageSymbols). The engine (onnxruntime) and the models are loaded when
 * the photo dialog opens (once they are on the device) or a page is first read, and stay loaded.
 */
import { rgbaToGray } from '../page-enhance';
import { loadModels, modelsToDownload } from './models';
import { readPageSymbols } from './reader';
import type { TextReader } from './text';
import type { StaffReader } from './tromr';
/** The decoder's symbol loop: small, part of the app; its weights are the downloaded decoder's (omr-models/loop.py). */
import decoderLoop from '../../../omr-models/decoder-loop.onnx?url';

export type OmrRequest =
  | { id: number; kind: 'status' }
  /** Start the engine ahead of a reading; does nothing while the models are not on the device. */
  | { id: number; kind: 'warm' }
  | { id: number; kind: 'read'; blob: Blob }
  | { id: number; kind: 'cancel' };

/** Longer sides than this add nothing a staff picture (1280 wide) can show. */
const LONGEST_SIDE = 3400;

interface Reader {
  staff: StaffReader;
  /** Reads the words; missing when its models could not be downloaded (offline since before they existed). */
  text?: TextReader;
}

let reader: Promise<Reader> | null = null;
const cancelled = new Set<number>();
const post = (message: object) => (self as unknown as Worker).postMessage(message);

function startReader(id: number): Promise<Reader> {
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
    const decoder = await ort.InferenceSession.create(decoderLoop, { ...options, externalData: [{ path: 'decoder.onnx', data: models.decoder }] });
    // The engine keeps this worker busy without a break: let a waiting "cancel" in before each staff or line.
    const giveWay = (session: { run(feeds: never): Promise<unknown> }) => ({
      run: async (feeds: never) => { await new Promise(resolve => setTimeout(resolve)); return session.run(feeds) as never; },
    });
    let text: TextReader | undefined;
    if (models.text) {
      const finder = await ort.InferenceSession.create(models.text.finder, options);
      const letters = await ort.InferenceSession.create(models.text.letters, options);
      text = { ort: ort as never, finder: finder as never, letters: giveWay(letters) };
    }
    return { staff: { ort: ort as never, encoder: giveWay(encoder), decoder: decoder as never }, ...(text ? { text } : {}) };
  })();
  // Without the words' models, the next reading tries to get them again.
  reader.then(started => { if (!started.text) reader = null; }, () => { reader = null; });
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
    if (request.kind === 'warm') {
      if (!await modelsToDownload()) await startReader(id);
      post({ id, result: {} });
      return;
    }
    const started = await startReader(id);
    const bitmap = await createImageBitmap(request.blob);
    const scale = Math.min(1, LONGEST_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('No 2D canvas in this browser');
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const gray = rgbaToGray(context.getImageData(0, 0, canvas.width, canvas.height).data);
    const result = await readPageSymbols(started.staff, gray, canvas.width, canvas.height, progress => {
      post({ id, progress: { phase: 'read', ...progress } });
      return !cancelled.has(id);
    }, started.text);
    if (cancelled.delete(id)) post({ id, error: 'cancelled' });
    else post({ id, result: { ...result, scale } });
  } catch (error) {
    cancelled.delete(id);
    post({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
