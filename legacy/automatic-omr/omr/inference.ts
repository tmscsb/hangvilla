// ONNX Runtime Web inference for OMR models.
// Mirrors oemer/inference.py but in browser.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type OrtModule = any;

let ortModule: OrtModule | null = null;

async function getOrt(): Promise<OrtModule> {
  if (!ortModule) {
    ortModule = await import('onnxruntime-web');
  }
  return ortModule;
}

const CHECKPOINT_URLS = {
  unet: 'https://github.com/BreezeWhite/oemer/releases/download/checkpoints/1st_model.onnx',
  segnet: 'https://github.com/BreezeWhite/oemer/releases/download/checkpoints/2nd_model.onnx',
};

const WIN_SIZE = 512;
const STEP_SIZE = 256;
const BATCH_SIZE = 8;

// ---- IndexedDB model cache ----

function openCache(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('omr-models', 1);
    req.onupgradeneeded = () => { req.result.createObjectStore('models'); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function loadCachedModel(key: string): Promise<ArrayBuffer | null> {
  try {
    const db = await openCache();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('models', 'readonly');
      const req = tx.objectStore('models').get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch { return null; }
}

async function cacheModel(key: string, data: ArrayBuffer): Promise<void> {
  try {
    const db = await openCache();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('models', 'readwrite');
      tx.objectStore('models').put(data, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch { /* unavailable */ }
}

async function downloadModel(url: string, cacheKey: string): Promise<ArrayBuffer> {
  const cached = await loadCachedModel(cacheKey);
  if (cached) return cached;
  const response = await fetch(url, { mode: 'cors' });
  if (!response.ok) throw new Error(`Failed to download model: ${response.status}`);
  const data = await response.arrayBuffer();
  cacheModel(cacheKey, data).catch(() => {});
  return data;
}

const sessionCache = new Map<string, any>();

async function getSession(modelUrl: string, cacheKey: string): Promise<any> {
  const cached = sessionCache.get(cacheKey);
  if (cached) return cached;
  const modelData = await downloadModel(modelUrl, cacheKey);
  const ort = await getOrt();
  // eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access
  const session = await ort.InferenceSession.create(modelData, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  sessionCache.set(cacheKey, session);
  return session;
}

// ---- Tiled Inference ----

export async function runUnetModel(
  imageData: ImageData,
): Promise<{ staffSymbolsMap: Float32Array }> {
  const ort = await getOrt();
  const session = await getSession(CHECKPOINT_URLS.unet, 'unet');
  const { width, height } = imageData;
  const numChannels = 3;

  const outMap = new Float32Array(height * width * numChannels);
  const countMap = new Float32Array(height * width);

  const tiles: Array<{ x: number; y: number }> = [];
  for (let y = 0; y < height; y += STEP_SIZE) {
    const ty = Math.min(y, height - WIN_SIZE);
    for (let x = 0; x < width; x += STEP_SIZE) {
      const tx = Math.min(x, width - WIN_SIZE);
      tiles.push({ x: tx, y: ty });
    }
  }

  for (let bi = 0; bi < tiles.length; bi += BATCH_SIZE) {
    const batch = tiles.slice(bi, bi + BATCH_SIZE);
    const batchSize = batch.length;
    const batchData = new Float32Array(batchSize * 3 * WIN_SIZE * WIN_SIZE);

    for (let b = 0; b < batchSize; b++) {
      const { x, y } = batch[b];
      const off = b * 3 * WIN_SIZE * WIN_SIZE;
      for (let cy = 0; cy < WIN_SIZE; cy++) {
        for (let cx = 0; cx < WIN_SIZE; cx++) {
          const si = ((y + cy) * width + (x + cx)) * 4;
          batchData[off + 0 * WIN_SIZE * WIN_SIZE + cy * WIN_SIZE + cx] =
            (imageData.data[si] ?? 255) / 255.0;
          batchData[off + 1 * WIN_SIZE * WIN_SIZE + cy * WIN_SIZE + cx] =
            (imageData.data[si + 1] ?? 255) / 255.0;
          batchData[off + 2 * WIN_SIZE * WIN_SIZE + cy * WIN_SIZE + cx] =
            (imageData.data[si + 2] ?? 255) / 255.0;
        }
      }
    }

    // eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access
    const inputTensor = new ort.Tensor('float32', batchData, [batchSize, 3, WIN_SIZE, WIN_SIZE]);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment
    const inputName: string = session.inputNames[0];
    // eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment
    const results: Record<string, any> = await session.run({ [inputName]: inputTensor });
    // eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment
    const outputName: string = session.outputNames[0];
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const output = results[outputName];

    for (let b = 0; b < batchSize; b++) {
      const { x, y } = batch[b];
      const start = b * WIN_SIZE * WIN_SIZE * numChannels;
      for (let cy = 0; cy < WIN_SIZE; cy++) {
        for (let cx = 0; cx < WIN_SIZE; cx++) {
          const oi = ((y + cy) * width + (x + cx));
          for (let c = 0; c < numChannels; c++) {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
            outMap[oi * numChannels + c] += output.data[start + c * (WIN_SIZE * WIN_SIZE) + cy * WIN_SIZE + cx] as number;
          }
          countMap[oi]++;
        }
      }
    }
  }

  for (let i = 0; i < height * width; i++) {
    const cnt = countMap[i] || 1;
    for (let c = 0; c < numChannels; c++) {
      outMap[i * numChannels + c] /= cnt;
    }
  }

  return { staffSymbolsMap: outMap };
}

export async function runSegNetModel(
  imageData: ImageData,
): Promise<{ segMap: Float32Array }> {
  const ort = await getOrt();
  const session = await getSession(CHECKPOINT_URLS.segnet, 'segnet');
  const { width, height } = imageData;
  const numChannels = 4;

  const outMap = new Float32Array(height * width * numChannels);
  const countMap = new Float32Array(height * width);

  const tiles: Array<{ x: number; y: number }> = [];
  for (let y = 0; y < height; y += STEP_SIZE) {
    const ty = Math.min(y, height - WIN_SIZE);
    for (let x = 0; x < width; x += STEP_SIZE) {
      const tx = Math.min(x, width - WIN_SIZE);
      tiles.push({ x: tx, y: ty });
    }
  }

  for (let bi = 0; bi < tiles.length; bi += BATCH_SIZE) {
    const batch = tiles.slice(bi, bi + BATCH_SIZE);
    const batchSize = batch.length;
    const batchData = new Float32Array(batchSize * 3 * WIN_SIZE * WIN_SIZE);

    for (let b = 0; b < batchSize; b++) {
      const { x, y } = batch[b];
      const off = b * 3 * WIN_SIZE * WIN_SIZE;
      for (let cy = 0; cy < WIN_SIZE; cy++) {
        for (let cx = 0; cx < WIN_SIZE; cx++) {
          const si = ((y + cy) * width + (x + cx)) * 4;
          batchData[off + 0 * WIN_SIZE * WIN_SIZE + cy * WIN_SIZE + cx] =
            (imageData.data[si] ?? 255) / 255.0;
          batchData[off + 1 * WIN_SIZE * WIN_SIZE + cy * WIN_SIZE + cx] =
            (imageData.data[si + 1] ?? 255) / 255.0;
          batchData[off + 2 * WIN_SIZE * WIN_SIZE + cy * WIN_SIZE + cx] =
            (imageData.data[si + 2] ?? 255) / 255.0;
        }
      }
    }

    // eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access
    const inputTensor = new ort.Tensor('float32', batchData, [batchSize, 3, WIN_SIZE, WIN_SIZE]);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment
    const inputName: string = session.inputNames[0];
    // eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment
    const results: Record<string, any> = await session.run({ [inputName]: inputTensor });
    // eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment
    const outputName: string = session.outputNames[0];
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const output = results[outputName];

    for (let b = 0; b < batchSize; b++) {
      const { x, y } = batch[b];
      const start = b * WIN_SIZE * WIN_SIZE * numChannels;
      for (let cy = 0; cy < WIN_SIZE; cy++) {
        for (let cx = 0; cx < WIN_SIZE; cx++) {
          const oi = ((y + cy) * width + (x + cx));
          for (let c = 0; c < numChannels; c++) {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
            outMap[oi * numChannels + c] += output.data[start + c * (WIN_SIZE * WIN_SIZE) + cy * WIN_SIZE + cx] as number;
          }
          countMap[oi]++;
        }
      }
    }
  }

  for (let i = 0; i < height * width; i++) {
    const cnt = countMap[i] || 1;
    for (let c = 0; c < numChannels; c++) {
      outMap[i * numChannels + c] /= cnt;
    }
  }

  return { segMap: outMap };
}

export function classifyRegion(region: Uint8Array, modelName: string): string {
  const pixelCount = region.reduce((sum, v) => sum + (v > 128 ? 1 : 0), 0) / region.length;

  if (modelName === 'clef') return pixelCount > 0.25 ? 'gclef' : 'fclef';
  if (modelName === 'sfn') return pixelCount > 0.3 ? 'sharp' : pixelCount > 0.2 ? 'natural' : 'flat';
  if (modelName === 'rests') {
    if (pixelCount < 0.15) return 'rest_quarter';
    if (pixelCount < 0.25) return 'rest_8th';
    return 'rest_16th';
  }
  if (modelName === 'rests_above8') return pixelCount > 0.2 ? 'rest_16th' : 'rest_32nd';
  return 'rest_quarter';
}
