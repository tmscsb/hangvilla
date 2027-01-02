/*
 * Hangvilla's service worker: the app opens and works without a connection.
 *
 * The build (vite.config.ts) puts two lines before this file: VERSION, which changes
 * whenever any app file does, and PRECACHE_URLS, the files of the app itself.
 *
 * - The app's files are fetched once when the worker installs, and served from there.
 * - A new version installs beside the running one and takes over when the app asks
 *   (as the app opens, or at the first pause, see src/lib/pwa.svelte.ts) or when every Hangvilla tab has been closed.
 * - Big files only some people need (the note reader's engine) are kept the first time
 *   they are fetched. The reader's models are not cached here: the app keeps them in its
 *   own files (see src/lib/omr/models.ts).
 * - What "New score from a hum" downloads, its models and its engine, is kept by the package
 *   melody-from-audio in a cache of its own. This worker neither keeps a second copy nor clears
 *   that cache: the user sees and deletes those files in the app.
 * - The piano's sounds come from another site, and are kept too: music without a connection.
 * - Photos or PDFs shared to Hangvilla from another app are parked for the app to pick up.
 */
/* global VERSION, PRECACHE_URLS */
const PRECACHE = `hangvilla-app-${VERSION}`;
const RUNTIME = 'hangvilla-runtime-v1';
const SHARED = 'hangvilla-shared-v1';
const PIANO = 'https://tonejs.github.io/audio/';
const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(PRECACHE);
    await Promise.all(PRECACHE_URLS.map(async url => {
      const response = await fetch(new Request(url, { cache: 'reload' }));
      if (!response.ok) throw new Error(`${url}: ${response.status}`);
      await refuseMixture(url, response.clone());
      await cache.put(url, await withoutRedirect(response));
    }));
  })());
});

/**
 * For a moment while the site is being replaced, the server has files of two versions, and answers
 * for a missing one with the app's page. Kept, that would be an app that never opens again: the
 * installation fails instead, and is tried again at the next look for a new version.
 */
async function refuseMixture(url, response) {
  const page = (response.headers.get('Content-Type') || '').includes('text/html');
  if (url !== '/index.html') {
    if (page) throw new Error(`${url}: not there yet`);
    return;
  }
  for (const [file] of (await response.text()).matchAll(/\/assets\/[^"']+\.(?:js|css)/g)) {
    if (!PRECACHE_URLS.includes(file)) throw new Error(`The page is of another version: ${file}`);
  }
}

/**
 * Hosts that answer /index.html with a redirect to / hand back a "redirected" response,
 * and a browser refuses to open a page from one: the app would open once and never again.
 * The same content in a fresh response opens.
 */
async function withoutRedirect(response) {
  if (!response.redirected) return response;
  return new Response(await response.blob(), { status: response.status, statusText: response.statusText, headers: response.headers });
}

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('hangvilla-app-') && name !== PRECACHE) await caches.delete(name);
    }
    // Build files of earlier versions kept on first use: this version will not ask for them.
    const runtime = await caches.open(RUNTIME);
    for (const request of await runtime.keys()) {
      if (new URL(request.url).pathname.startsWith('/assets/')) await runtime.delete(request);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});

// A file is found by its address alone: servers that answer with "Vary" (Origin, encoding)
// must not make the copy kept here invisible to a request with other headers.
const BY_ADDRESS = { ignoreSearch: true, ignoreVary: true };

async function fromPrecache(request) {
  const cache = await caches.open(PRECACHE);
  return cache.match(request, BY_ADDRESS);
}

async function keepFirstFetch(request) {
  const cache = await caches.open(RUNTIME);
  const hit = await cache.match(request, BY_ADDRESS);
  if (hit) return hit;
  const response = await fetch(request);
  // A build file that no longer exists is answered with the app's page: never keep that as a script.
  const page = (response.headers.get('Content-Type') || '').includes('text/html');
  if (response.ok && !page) cache.put(request, response.clone()).catch(() => {});
  return response;
}

async function freshenInBackground(request) {
  const cache = await caches.open(RUNTIME);
  const hit = await cache.match(request);
  const network = fetch(request).then(response => {
    if (response.ok || response.type === 'opaque') cache.put(request, response.clone()).catch(() => {});
    return response;
  });
  if (hit) {
    network.catch(() => {});
    return hit;
  }
  return network;
}

/** Files shared from another app (the manifest's share_target): parked, then the app opens. */
async function receiveShare(request) {
  try {
    const form = await request.formData();
    const files = form.getAll('pages').filter(entry => entry instanceof File);
    const cache = await caches.open(SHARED);
    for (const key of await cache.keys()) await cache.delete(key);
    let index = 0;
    for (const file of files) {
      await cache.put(`/shared/${index++}`, new Response(file, {
        headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name || `page-${index}`) },
      }));
    }
    return Response.redirect(files.length ? '/?shared=1' : '/', 303);
  } catch {
    return Response.redirect('/', 303);
  }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);

  if (request.method === 'POST' && url.origin === self.location.origin && url.pathname === '/share-target') {
    event.respondWith(receiveShare(request));
    return;
  }
  if (request.method !== 'GET') return;

  if (FONT_HOSTS.includes(url.hostname)) {
    event.respondWith(freshenInBackground(request));
    return;
  }
  if (url.href.startsWith(PIANO)) {
    event.respondWith(keepFirstFetch(request));
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/omr/ort-')) {
    // The note reader's engine: its folder is named after its version, so a kept copy is never stale.
    event.respondWith(keepFirstFetch(request));
    return;
  }
  if (url.pathname.startsWith('/omr/')) return; // the app stores the models itself
  if (/^\/assets\/ort-wasm[^/]*\.wasm$/.test(url.pathname)) return; // melody-from-audio stores its engine itself

  // Opening the app (any address without a file name); a file such as /llms.txt is itself.
  if (request.mode === 'navigate' && !/\.[a-z0-9]+$/i.test(url.pathname)) {
    event.respondWith((async () => {
      const page = await fromPrecache('/index.html');
      // A copy kept by an earlier worker may still be a redirected one.
      return page ? withoutRedirect(page) : fetch(request);
    })());
    return;
  }
  event.respondWith((async () => {
    const hit = await fromPrecache(request);
    if (hit) return hit;
    // Hashed build files that are not part of the first download (e.g. the reader's engine).
    if (url.pathname.startsWith('/assets/')) return keepFirstFetch(request);
    return fetch(request);
  })());
});
