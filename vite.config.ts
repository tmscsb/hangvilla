import { defineConfig, type Plugin } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'path';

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
  const lazy = (file: string) => file.endsWith('.wasm') || file.endsWith('.map') || file.startsWith('omr/') || /(^|\/)ort[.-]/.test(file);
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

export default defineConfig({
  plugins: [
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
