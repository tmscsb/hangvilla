#!/usr/bin/env bun
/**
 * Read a photographed or scanned page of a choir score into Hangvilla, cheaply.
 *
 *   bun scripts/read-page.ts PHOTO [--key -5] [--time 4/4] [--layout satb-2|sa-t-b|s-a-tb|s-a-b|one-per-staff|melody] [--title "…"] [--out DIR] [--no-reader]
 *     Reads the page with the app's note reader (src/lib/omr: homr's model, see
 *     omr-models/README.md), cross-checked by Hangvilla's own Auto-detect, and writes to DIR:
 *       page.txt     every voice as short note text, bar by bar, plus the bars to check
 *       bar-N.png    a small picture of each bar to check, detected notes boxed in red
 *       score.json   the score, ready for Hangvilla's Import
 *       link.txt     a hangvilla.pages.dev link that opens the score
 *
 *   bun scripts/read-page.ts crop DIR N [M …]
 *     A picture of any bar (bar-N.png), e.g. one that sounds wrong but was not listed.
 *
 *   bun scripts/read-page.ts apply DIR/page.txt
 *     After correcting page.txt (notes and "lyrics S: …" lines): re-checks every bar and
 *     rewrites score.json and link.txt next to it.
 *
 * Needs ImageMagick (`magick`) to open the picture. See docs/reading-a-page.md.
 */
import { mkdirSync, existsSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DETECT_LAYOUTS, detectPage } from '../src/lib/page-detect';
import { compareReadings, readDetection, type BarBox } from '../src/lib/page-read';
import { buildPageReading, readPageSymbols, type PageSymbols } from '../src/lib/omr/reader';
import type { TextReader } from '../src/lib/omr/text';
import type { StaffReader } from '../src/lib/omr/tromr';
import { checkPage, formatPageText, pageTextToSheet, parsePageText, type BarProblem } from '../src/lib/score-text';
import { linkCodeOf } from '../src/lib/sheet-url';
import { flattenLighting } from '../src/lib/page-enhance';
import { encodePngRgb } from './png';

const SITE = 'https://hangvilla.pages.dev';

function arg(args: string[], name: string): string | undefined {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function loadGray(path: string): Promise<{ gray: Uint8Array; width: number; height: number }> {
  const size = Bun.spawnSync(['magick', path, '-auto-orient', '-format', '%w %h\n', 'info:']);
  if (size.exitCode !== 0) fail(`Could not open ${path} with ImageMagick: ${size.stderr.toString().trim() || 'is "magick" installed?'}`);
  const [width, height] = size.stdout.toString().trim().split('\n')[0].split(' ').map(Number);
  const pixels = Bun.spawnSync(['magick', path, '-auto-orient', '-colorspace', 'Gray', '-depth', '8', 'gray:-']);
  if (pixels.exitCode !== 0) fail(`Could not read ${path}: ${pixels.stderr.toString().trim()}`);
  return { gray: new Uint8Array(pixels.stdout), width, height };
}

async function writeOutputs(dir: string, text: string): Promise<{ problems: BarProblem[] }> {
  const parsed = parsePageText(text);
  if (!parsed.ok) fail(`page.txt: ${parsed.error}`);
  const problems = checkPage(parsed.page);
  const sheet = pageTextToSheet(parsed.page);
  await Bun.write(join(dir, 'score.json'), JSON.stringify(sheet, null, 1));
  await Bun.write(join(dir, 'link.txt'), `${SITE}/?s=${linkCodeOf(sheet)}\n`);
  return { problems };
}

async function read(args: string[]): Promise<void> {
  const photo = args.find(value => !value.startsWith('--') && !args[args.indexOf(value) - 1]?.startsWith('--'));
  if (!photo) fail(`Usage: bun scripts/read-page.ts PHOTO [--key -5] [--time 4/4] [--layout ${DETECT_LAYOUTS.join('|')}] [--title "…"] [--out DIR]`);
  const key = Number(arg(args, 'key') ?? 0);
  const [beats, unit] = (arg(args, 'time') ?? '4/4').split('/').map(Number);
  const time: [number, number] = [beats || 4, unit || 4];
  const layout = DETECT_LAYOUTS.find(choice => choice === arg(args, 'layout')) ?? 'satb-2';
  const out = resolve(arg(args, 'out') ?? join(dirname(photo), `${basename(photo).replace(/\.[^.]+$/, '')}-read`));
  mkdirSync(out, { recursive: true });

  const { gray, width, height } = await loadGray(photo);
  const detection = detectPage(gray, width, height, { keyAccidentals: Math.abs(key) });
  if (!detection.staffs.length) fail('No staffs found. Try a straighter, sharper photo with even light.');
  const title = arg(args, 'title') ?? basename(photo).replace(/\.[^.]+$/, '');
  const auto = readDetection(detection, { title, keySignature: key, timeSignature: time, layout });
  let reading: { page: typeof auto.page; problems: typeof auto.problems; boxes: BarBox[] } = auto;
  let reader = 'Auto-detect';

  if (!args.includes('--no-reader')) {
    const symbolsPath = join(out, 'symbols.json');
    // Same photo read before into this folder: reuse the reading.
    const fresh = existsSync(symbolsPath) && statSync(symbolsPath).mtimeMs > statSync(photo).mtimeMs && !args.includes('--fresh');
    try {
      let symbols: PageSymbols;
      if (fresh) {
        console.log('Reusing the earlier reading (--fresh to read again).');
        symbols = await Bun.file(symbolsPath).json();
      } else {
        console.log('Reading the notes and words (some seconds per staff)…');
        symbols = await readPageSymbols(await staffReader(), gray, width, height, undefined, await textReader());
        await Bun.write(symbolsPath, JSON.stringify(symbols));
      }
      const result = buildPageReading(symbols, {
        title, layout: arg(args, 'layout') ? layout : undefined,
        keySignature: args.includes('--key') ? key : undefined,
        timeSignature: args.includes('--time') ? time : undefined,
      });
      reading = { page: result.page, problems: [...result.problems, ...result.slurs], boxes: result.boxes };
      if (result.words?.title && !arg(args, 'title')) reading.page.title = result.words.title;
      reader = 'the note reader (homr\'s model), checked by Auto-detect';
    } catch (error) {
      console.log(`The note reader is not available, using Auto-detect alone: ${error instanceof Error ? error.message : error}`);
    }
  }
  await Bun.write(join(out, 'page.txt'), formatPageText(reading.page, reading.problems));
  await writeOutputs(out, formatPageText(reading.page));

  await Bun.write(join(out, 'boxes.json'), JSON.stringify({ photo: resolve(photo), boxes: reading.boxes, heads: detection.heads.map(head => ({ x: Math.round(head.x), y: Math.round(head.y) })) }));
  // A picture of each bar to check, lighting flattened, detected heads boxed.
  const flat = flattenLighting(gray, width, height);
  const bars = [...new Set(reading.problems.map(problem => problem.bar))];
  for (const bar of bars) {
    const box = reading.boxes.find(candidate => candidate.bar === bar);
    if (box) await Bun.write(join(out, `bar-${bar}.png`), cropPng(flat, width, box, detection.heads.filter(head => head.x >= box.left && head.x <= box.right && head.y >= box.top && head.y <= box.bottom)));
  }

  const notes = reading.page.systems.flat().reduce((sum, line) => sum + line.bars.join(' ').split(/\s+/).filter(Boolean).length, 0);
  console.log(`Read with ${reader}: ${reading.page.systems.length} systems, ${notes} notes → ${out}`);
  console.log(bars.length
    ? `Check ${bars.length} bar(s): ${bars.join(', ')} — pictures bar-N.png; fix them in page.txt, then: bun scripts/read-page.ts apply ${join(out, 'page.txt')}`
    : 'Every bar adds up. Listen to it, and compare the lyrics lines with the page.');
}

function cropPng(flat: Uint8Array, width: number, box: { left: number; right: number; top: number; bottom: number }, heads: Array<{ x: number; y: number }>): Uint8Array {
  const x0 = Math.round(box.left), y0 = Math.round(box.top);
  const w0 = Math.round(box.right) - x0, h0 = Math.round(box.bottom) - y0;
  // Small enough to look at cheaply, large enough to tell lines apart.
  const scale = Math.max(1, Math.ceil(w0 / 520));
  const w = Math.floor(w0 / scale), h = Math.floor(h0 / scale);
  const rgb = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) sum += flat[(y0 + y * scale + dy) * width + x0 + x * scale + dx];
      const value = sum / (scale * scale);
      rgb.set([value, value, value], (y * w + x) * 3);
    }
  }
  for (const head of heads) {
    const cx = (head.x - x0) / scale, cy = (head.y - y0) / scale, r = Math.max(4, 12 / scale);
    for (let t = -r; t <= r; t++) {
      for (const [px, py] of [[cx + t, cy - r], [cx + t, cy + r], [cx - r, cy + t], [cx + r, cy + t]]) {
        const xi = Math.round(px), yi = Math.round(py);
        if (xi >= 0 && yi >= 0 && xi < w && yi < h) rgb.set([220, 30, 30], (yi * w + xi) * 3);
      }
    }
  }
  return encodePngRgb(rgb, w, h);
}

/** The note reader's models, as scripts/omr-models.ts keeps them (omr-models/README.md). */
async function staffReader(): Promise<StaffReader> {
  const models = join(import.meta.dir, '..', 'omr-models');
  if (!existsSync(join(models, 'decoder.onnx'))) Bun.spawnSync(['bun', join(import.meta.dir, 'omr-models.ts'), '--force'], { stdout: 'inherit', stderr: 'inherit' });
  if (!existsSync(join(models, 'decoder.onnx'))) throw new Error('its models could not be downloaded');
  const ort = await import('onnxruntime-node');
  const encoder = await ort.InferenceSession.create(join(models, 'encoder-q8.onnx'));
  const decoder = await ort.InferenceSession.create(join(models, 'decoder-loop.onnx'));
  return { ort: ort as never, encoder: encoder as never, decoder: decoder as never };
}

/** The two models that read the words. */
async function textReader(): Promise<TextReader> {
  const models = join(import.meta.dir, '..', 'omr-models');
  const ort = await import('onnxruntime-node');
  const options = { logSeverityLevel: 3 } as const;
  const finder = await ort.InferenceSession.create(join(models, 'text-finder.onnx'), options);
  const letters = await ort.InferenceSession.create(join(models, 'text-letters.onnx'), options);
  return { ort: ort as never, finder: finder as never, letters: letters as never };
}

async function apply(args: string[]): Promise<void> {
  const file = args[0];
  if (!file || !existsSync(file)) fail('Usage: bun scripts/read-page.ts apply DIR/page.txt');
  const { problems } = await writeOutputs(dirname(resolve(file)), await Bun.file(file).text());
  for (const problem of problems) console.log(`bar ${problem.bar}${problem.voice ? ` ${problem.voice}` : ''}: ${problem.message}`);
  console.log(problems.length ? `${problems.length} thing(s) still to check. score.json and link.txt written anyway.` : 'Every bar adds up. score.json and link.txt written.');
}

async function crop(args: string[]): Promise<void> {
  const [dir, ...bars] = args;
  const file = join(dir ?? '', 'boxes.json');
  if (!dir || !bars.length || !existsSync(file)) fail('Usage: bun scripts/read-page.ts crop DIR N [M …]   (DIR from an earlier read)');
  const saved = await Bun.file(file).json() as { photo: string; boxes: BarBox[]; heads: Array<{ x: number; y: number }> };
  const { gray, width, height } = await loadGray(saved.photo);
  const flat = flattenLighting(gray, width, height);
  for (const bar of bars.map(Number)) {
    const box = saved.boxes.find(candidate => candidate.bar === bar);
    if (!box) { console.log(`No bar ${bar} on this page.`); continue; }
    const path = join(dir, `bar-${bar}.png`);
    await Bun.write(path, cropPng(flat, width, box, saved.heads.filter(head => head.x >= box.left && head.x <= box.right && head.y >= box.top && head.y <= box.bottom)));
    console.log(path);
  }
}

const [command, ...rest] = process.argv.slice(2);
if (command === 'apply') await apply(rest);
else if (command === 'crop') await crop(rest);
else await read(process.argv.slice(2));
