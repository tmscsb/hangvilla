#!/usr/bin/env bun
/**
 * Puts the note reader's models where the app can download them: public/omr/, in pieces of
 * at most 20 MB, with models.json listing them. See omr-models/README.md.
 *
 *   bun scripts/omr-models.ts          does nothing when public/omr is already complete
 *   bun scripts/omr-models.ts --force  rebuilds it
 *
 * The two small models that read the words (text-finder, text-letters) go with them.
 *
 * The decoder (47 MB) is not in the repository: it is taken from an installed homr when
 * there is one (docs/reading-a-page.md), else downloaded from homr's release.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';

const HOMR_MODEL = 'pytorch_model_617-b37c78a93962ecd3b4d64c17c1e4e9452e695497';
/** The decoder that omr-models/decoder-loop.onnx points into: with any other, its weights would be read from the wrong places. */
const DECODER_SHA256 = 'a9ec701ded132e720807b1d0910bc6ee0677cba1c2807a4d4c82cdf5ba48c691';
const RELEASE = 'https://github.com/liebharc/homr/releases/download/onnx_checkpoints';
const PIECE = 20 * 1024 * 1024;
const OUT = 'public/omr';
const CACHE = 'omr-models';

/** The one file inside a zip (as homr's release packs each model). */
function unzipSingle(zip: Uint8Array): Uint8Array {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let end = zip.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('not a zip file');
  const directory = view.getUint32(end + 16, true);
  if (view.getUint32(directory, true) !== 0x02014b50) throw new Error('zip directory not found');
  const method = view.getUint16(directory + 10, true);
  const packed = view.getUint32(directory + 20, true);
  const local = view.getUint32(directory + 42, true);
  const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
  const data = zip.subarray(start, start + packed);
  if (method === 0) return data;
  if (method === 8) return new Uint8Array(inflateRawSync(data));
  throw new Error(`zip compression ${method} is not supported`);
}

async function decoder(): Promise<Uint8Array> {
  const cached = join(CACHE, 'decoder.onnx');
  if (existsSync(cached)) return new Uint8Array(await Bun.file(cached).arrayBuffer());
  const name = `decoder_${HOMR_MODEL}`;
  const installed = [process.env.HANGVILLA_HOMR_MODELS, join(homedir(), '.local/share/hangvilla-omr/venv/lib')]
    .filter((dir): dir is string => !!dir && existsSync(dir))
    .flatMap(dir => [...new Bun.Glob(`**/${name}.onnx`).scanSync({ cwd: dir, absolute: true })]);
  let bytes: Uint8Array;
  if (installed[0]) {
    console.log(`Decoder: from ${installed[0]}`);
    bytes = new Uint8Array(await Bun.file(installed[0]).arrayBuffer());
  } else {
    console.log(`Decoder: downloading ${RELEASE}/${name}.zip (about 45 MB, once)…`);
    const response = await fetch(`${RELEASE}/${name}.zip`);
    if (!response.ok) throw new Error(`could not download the decoder: ${response.status} ${response.statusText}`);
    bytes = unzipSingle(new Uint8Array(await response.arrayBuffer()));
  }
  await Bun.write(cached, bytes);
  return bytes;
}

async function publish(name: string, bytes: Uint8Array): Promise<{ bytes: number; sha256: string; pieces: string[] }> {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const pieces: string[] = [];
  for (let from = 0, index = 0; from < bytes.length; from += PIECE, index++) {
    // The hash in the name: a changed model is a new address, so old copies are never served for it.
    const piece = `${name}-${sha256.slice(0, 12)}.${index}.bin`;
    await Bun.write(join(OUT, piece), bytes.subarray(from, from + PIECE));
    pieces.push(piece);
  }
  return { bytes: bytes.length, sha256, pieces };
}

/**
 * The engine that runs the models (onnxruntime-web), served as its own untouched files:
 * it starts its threads by loading itself again, which does not survive being bundled.
 */
const ORT = 'node_modules/onnxruntime-web';
const ENGINE_FILES = ['ort.wasm.min.mjs', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm'];
const engine = `ort-${(await Bun.file(join(ORT, 'package.json')).json()).version}`;

const manifest = join(OUT, 'models.json');
if (existsSync(manifest) && !process.argv.includes('--force')) {
  const listed = await Bun.file(manifest).json() as { engine?: string; models: Record<string, { pieces: string[] }> };
  if (listed.engine === engine
    && listed.models.finder && listed.models.letters
    && ENGINE_FILES.every(file => existsSync(join(OUT, engine, file)))
    && Object.values(listed.models).every(model => model.pieces.every(piece => existsSync(join(OUT, piece))))) process.exit(0);
}
try {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(join(OUT, engine), { recursive: true });
  for (const file of ENGINE_FILES) await Bun.write(join(OUT, engine, file), Bun.file(join(ORT, 'dist', file)));
  const encoder = new Uint8Array(await Bun.file(join(CACHE, 'encoder-q8.onnx')).arrayBuffer());
  const decoderBytes = await decoder();
  if (createHash('sha256').update(decoderBytes).digest('hex') !== DECODER_SHA256) throw new Error('decoder.onnx is not the one decoder-loop.onnx was made for: run omr-models/loop.py and update DECODER_SHA256');
  const own = async (file: string) => new Uint8Array(await Bun.file(join(CACHE, file)).arrayBuffer());
  const models = {
    encoder: await publish('encoder', encoder),
    decoder: await publish('decoder', decoderBytes),
    finder: await publish('finder', await own('text-finder.onnx')),
    letters: await publish('letters', await own('text-letters.onnx')),
  };
  await Bun.write(manifest, JSON.stringify({ reader: 'homr 1.0.0 (AGPL-3.0), https://github.com/liebharc/homr', text: 'PaddleOCR PP-OCRv6 and PP-OCRv5 (Apache-2.0), https://github.com/PaddlePaddle/PaddleOCR', engine, models }, null, 1));
  console.log(`Note reader models ready in ${OUT}: ${Object.entries(models).map(([name, model]) => `${name} ${(model.bytes / 1e6).toFixed(0)} MB`).join(', ')}`);
} catch (error) {
  // The app works without the reader ("From a photo" then says it is unavailable): never fail the build for it.
  console.warn(`Note reader models are not available: ${error instanceof Error ? error.message : error}`);
  if (existsSync(manifest)) rmSync(manifest);
}
