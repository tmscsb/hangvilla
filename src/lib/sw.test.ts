import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

/** The service worker (pwa/sw.js) run with caches and a network of the test's own. */
function startWorker(existing: Record<string, string[]> = {}, site: Record<string, string> = {}) {
  const listeners: Record<string, (event: unknown) => void> = {};
  const stores = new Map(Object.entries(existing).map(([name, urls]) => [name, new Map(urls.map(url => [url, new Response('kept')]))]));
  const urlOf = (request: Request | string) => new URL(typeof request === 'string' ? request : request.url, 'https://app.example').href;
  const open = async (name: string) => {
    const store = stores.get(name) ?? new Map<string, Response>();
    stores.set(name, store);
    return {
      match: async (request: Request) => store.get(urlOf(request))?.clone(),
      put: async (request: Request, response: Response) => { store.set(urlOf(request), response); },
      delete: async (request: Request) => store.delete(urlOf(request)),
      keys: async () => [...store.keys()].map(url => new Request(url)),
    };
  };
  const caches = { open, keys: async () => [...stores.keys()], delete: async (name: string) => stores.delete(name) };
  const self = {
    location: { origin: 'https://app.example' },
    clients: { claim: async () => {} },
    addEventListener: (type: string, listener: (event: unknown) => void) => { listeners[type] = listener; },
  };
  const fetched: string[] = [];
  const fetch = async (request: Request) => { fetched.push(urlOf(request));
    const body = site[new URL(urlOf(request)).pathname] ?? 'file';
    return new Response(body, { headers: { 'Content-Type': body.startsWith('<') ? 'text/html' : 'application/octet-stream' } });
  };
  class AppRequest extends Request {
    constructor(url: string, init?: RequestInit) { super(urlOf(url), init); }
  }
  new Function('self', 'caches', 'fetch', 'Request', 'VERSION', 'PRECACHE_URLS', readFileSync(`${import.meta.dir}/../../pwa/sw.js`, 'utf8'))(self, caches, fetch, AppRequest, 'new', Object.keys(site));
  return {
    stores,
    async install() {
      let work!: Promise<unknown>;
      listeners.install({ waitUntil: (given: Promise<unknown>) => { work = given; } });
      await work;
    },
    async activate() {
      const waits: Promise<unknown>[] = [];
      listeners.activate({ waitUntil: (work: Promise<unknown>) => waits.push(work) });
      await Promise.all(waits);
    },
    /** Whether the worker answers this address itself; otherwise the browser fetches it as if there were none. */
    async answers(url: string) {
      let answer: Promise<Response> | null = null;
      listeners.fetch({ request: new Request(url), respondWith: (given: Promise<Response>) => { answer = given; } });
      await answer;
      return answer !== null;
    },
  };
}

describe('what the hum listener downloads (melody-from-audio) is its own to keep and delete', () => {
  const MODELS = 'melody-from-audio';

  test('a new version of the app leaves the models where they are', async () => {
    const worker = startWorker({ [MODELS]: ['https://huggingface.co/model.onnx'], 'hangvilla-app-old': ['https://app.example/index.html'] });
    await worker.activate();
    expect(worker.stores.get(MODELS)?.size).toBe(1);
    expect(worker.stores.has('hangvilla-app-old')).toBe(false);
  });

  test('the models and the engine are fetched past the worker, so no second copy stays behind', async () => {
    const worker = startWorker();
    expect(await worker.answers('https://huggingface.co/some/model.onnx')).toBe(false);
    expect(await worker.answers('https://app.example/assets/ort-wasm-simd-threaded-qh98TCA_.wasm')).toBe(false);
    expect([...worker.stores.values()].every(store => store.size === 0)).toBe(true);
  });

  test('other build files are still kept when they are first fetched, and so is the note reader’s engine', async () => {
    const worker = startWorker();
    expect(await worker.answers('https://app.example/assets/tuning-abc123.wasm')).toBe(true);
    expect(await worker.answers('https://app.example/omr/ort-1.31.1/ort-wasm.wasm')).toBe(true);
    expect(worker.stores.get('hangvilla-runtime-v1')?.size).toBe(2);
  });
});

test('a site caught while it is being replaced is not installed: that app would never open again', async () => {
  const page = '<script src="/assets/index-new.js"></script>';
  await startWorker({}, { '/index.html': page, '/assets/index-new.js': 'code' }).install();
  // The page comes back for a script that is not there yet; or the page is still the old one.
  await expect(startWorker({}, { '/index.html': page, '/assets/index-new.js': page }).install()).rejects.toThrow('not there yet');
  await expect(startWorker({}, { '/index.html': page.replace('new', 'old'), '/assets/index-new.js': 'code' }).install()).rejects.toThrow('another version');
});
