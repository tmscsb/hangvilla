import { defineConfig, type Plugin } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'path';
import { melodyFromAudio } from 'melody-from-audio/vite';
import { AI_PAGE_GUIDE } from './src/lib/assistant-guide';

/** Every file under `dir`, as paths relative to it. */
function filesIn(dir: string, prefix = ''): string[] {
  return readdirSync(dir).flatMap(name => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? filesIn(full, `${prefix}${name}/`) : [`${prefix}${name}`];
  });
}

/**
 * Writes `sw.js` (pwa/sw.js) with the list of the app's own files, so the app opens
 * without a connection. Left out of that first download: files only some people need,
 * which the worker keeps when they are first fetched (the note reader's engine and
 * models, see pwa/sw.js).
 */
function serviceWorker(): Plugin {
  const lazy = (file: string) => file.startsWith('_') || file.endsWith('.wasm') || file.endsWith('.map') || file.startsWith('omr/') || /(^|\/)ort[.-]/.test(file);
  return {
    name: 'hangvilla-service-worker',
    apply: 'build',
    generateBundle(_options, bundle) {
      const built = Object.values(bundle).map(file => ({ name: file.fileName, body: file.type === 'asset' ? file.source : file.code }));
      const copied = filesIn('public').map(name => ({ name, body: readFileSync(path.join('public', name)) }));
      const files = [...built, ...copied].filter(file => !lazy(file.name)).sort((a, b) => a.name.localeCompare(b.name));
      const hash = createHash('sha256');
      for (const file of files) hash.update(file.name).update(file.body);
      hash.update(readFileSync('index.html'));
      // index.html is written after this hook; its content only changes with the files it names.
      const urls = ['/index.html', ...files.filter(file => file.name !== 'index.html').map(file => `/${file.name}`)];
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: `const VERSION = ${JSON.stringify(hash.digest('hex').slice(0, 16))};\nconst PRECACHE_URLS = ${JSON.stringify(urls)};\n${readFileSync('pwa/sw.js', 'utf8')}`,
      });
    },
  };
}

/**
 * Puts the note reader's engine and models into public/omr before the app is served or
 * built (scripts/omr-models.ts, omr-models/README.md). Without them the app still works;
 * only "New score from a photo" says it is not available.
 */
function noteReaderModels(): Plugin {
  const prepare = () => {
    try {
      execFileSync('bun', ['scripts/omr-models.ts'], { stdio: 'inherit' });
    } catch (error) {
      console.warn(`Note reader models were not prepared: ${error instanceof Error ? error.message : error}`);
    }
  };
  return { name: 'hangvilla-note-reader-models', config: prepare };
}

/**
 * /llms.txt: how a chat assistant writes a Hangvilla score from a photo. The text is the
 * one the app itself copies (score-text.ts AI_PAGE_GUIDE), so the two cannot drift apart.
 */
function assistantGuide(): Plugin {
  return {
    name: 'hangvilla-assistant-guide',
    configureServer(server) {
      server.middlewares.use('/llms.txt', (_request, response) => {
        response.setHeader('Content-Type', 'text/plain; charset=utf-8');
        response.end(AI_PAGE_GUIDE);
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'llms.txt', source: AI_PAGE_GUIDE });
    },
  };
}

/**
 * Which build this is, shown at the foot of the scores drawer: the date and time of its
 * commit and the commit's short hash (from git, or from the host's build environment).
 */
function buildStamp(): { date: string; commit: string } {
  const git = (...args: string[]) => {
    try { return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; }
  };
  const commit = git('rev-parse', '--short=7', 'HEAD') || (process.env.CF_PAGES_COMMIT_SHA ?? '').slice(0, 7) || 'unknown';
  const committed = git('log', '-1', '--format=%cI');
  const when = committed ? new Date(committed) : new Date();
  return { date: when.toISOString().slice(0, 16).replace('T', ' '), commit };
}

/**
 * Lets the note reader use several processor cores (shared memory between its threads),
 * which browsers only allow on pages shut off from other sites like this. The same headers
 * are in public/_headers for the published site.
 */
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
};

export default defineConfig({
  define: { __BUILD__: JSON.stringify(buildStamp()) },
  server: { headers: isolation },
  preview: { headers: isolation },
  plugins: [
    noteReaderModels(),
    assistantGuide(),
    melodyFromAudio(),
    tailwindcss(),
    svelte(),
    serviceWorker(),
  ],
  resolve: {
    alias: {
      '$lib': path.resolve('./src/lib'),
    }
  },
  build: {
    target: 'esnext',
  },
});
