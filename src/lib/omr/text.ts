/**
 * Reading the print on a page: words under the staffs, titles, "♩ = 56".
 *
 * Two small models of PaddleOCR (omr-models/README.md) do the seeing: the finder marks
 * where a page has text, the letter reader turns one straightened line into characters,
 * each with its place, so that a syllable can be given to the note it stands under.
 * What a line means (a verse, a tempo mark, the title) is decided in words.ts.
 *
 * Like tromr.ts, this runs in the browser and on the command line.
 */
import type { DetectedStaff } from '../page-detect';
import { TEXT_ALPHABET } from './alphabet';
import { topLineAt } from './staff-picture';
import type { Ort, OrtSession } from './tromr';

export interface TextReader {
  ort: Ort;
  /** `picture` (1×3×height×width, sides divisible by 32) → `found`: how likely each pixel is inside a line of text. */
  finder: OrtSession;
  /** `picture` (1×3×48×width) → `found`: for every 8 pixels, how likely each letter is. */
  letters: OrtSession;
}

export interface TextChar {
  text: string;
  /** Middle of the letter, in pixels of the page. */
  x: number;
  /** 0…1. */
  sure: number;
}

/** A line of print, left to right. Wide gaps are kept: a line of words follows the notes. */
export interface TextLine {
  chars: TextChar[];
  left: number;
  right: number;
  /** Height of the middle of the line at its left and right end. */
  yLeft: number;
  yRight: number;
  /** Height of the print (tall letter to descender), in pixels. */
  size: number;
  /** A metronome mark ("♩ = 56"): the note it counts, in quarter notes, and how many of them a minute. */
  metronome?: { beat: number; count: number };
}

/** Staff lines this far apart (pixels) are what the finder sees best. */
const FINDER_SPACING = 10;
const FINDER_LONGEST = 2000;
const FINDER_MEAN = [0.485, 0.456, 0.406];
const FINDER_SPREAD = [0.229, 0.224, 0.225];
const IS_TEXT = 0.3;
/** The finder marks the core of a line; the print is about this much taller. */
const CORE_TO_PRINT = 2.4;
const LETTER_HEIGHT = 48;
const STEP = 8;
/**
 * How much of the line's surroundings the letter reader sees, in print heights. Every line is
 * read twice, a little closer and a little looser: where one look is unsure of an accent or
 * misses a letter, the other often is not.
 */
const LOOKS = [1.2, 1.4];
/** A gap this wide (print heights) splits a line into pieces read one by one. */
const WIDE_GAP = 2.5;
const LONGEST_PIECE = 2400;

/** Letters and signs that songs are printed with; anything else the model offers is a misreading… */
const PRINTED = /^[ -~\u00c0-\u017fȘșȚț‘’“”„–—©]$/;
const NOT_PRINTED = /[×÷#$%@\\^`{|}~<>]/;
/** …of the letter it looks like: the double accents of ő and ű run together in small or worn print. */
const LOOKS_LIKE: Record<string, string> = {
  ō: 'öő', Ō: 'ÖŐ', õ: 'ő', Õ: 'Ő', ŏ: 'ő', Ŏ: 'Ő', ð: 'ő', ū: 'üű', Ū: 'ÜŰ', ũ: 'ű', Ũ: 'Ű', ŭ: 'ű', Ŭ: 'Ű',
  ā: 'á', Ā: 'Á', ē: 'é', Ē: 'É', ĕ: 'é', Ĕ: 'É', ī: 'í', Ī: 'Í', ĩ: 'í', Ĩ: 'Í', ĭ: 'í', Ĭ: 'Í', ı: 'i', ĳ: 'ij', ſ: 'f', þ: 'p', ŷ: 'ý', '—': '-', '–': '-',
};
/** Per output of the letter reader: the letters it speaks for ('' for none). */
const LETTERS = ['', ...TEXT_ALPHABET.map(letter => LOOKS_LIKE[letter] ?? (PRINTED.test(letter) && !NOT_PRINTED.test(letter) ? letter : '')), ' '];

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

interface Piece {
  left: number;
  right: number;
  /** The middle of the text along the piece. */
  middle: Array<{ x: number; y: number }>;
  size: number;
}

/** The marked areas of the finder's picture, in pixels of the page. */
export function textPieces(found: ArrayLike<number>, width: number, height: number, toPage: (x: number, y: number) => { x: number; y: number }, scale: number): Piece[] {
  const seen = new Uint8Array(width * height);
  const pieces: Piece[] = [];
  const stack: number[] = [];
  for (let start = 0; start < width * height; start++) {
    if (seen[start] || found[start] < IS_TEXT) continue;
    const top = new Map<number, number>();
    const bottom = new Map<number, number>();
    seen[start] = 1;
    stack.push(start);
    let area = 0;
    while (stack.length) {
      const at = stack.pop()!;
      const x = at % width, y = (at - x) / width;
      area++;
      if (y < (top.get(x) ?? Infinity)) top.set(x, y);
      if (y > (bottom.get(x) ?? -1)) bottom.set(x, y);
      for (const next of [x > 0 ? at - 1 : -1, x < width - 1 ? at + 1 : -1, at - width, at + width]) {
        if (next < 0 || next >= width * height || seen[next] || found[next] < IS_TEXT) continue;
        seen[next] = 1;
        stack.push(next);
      }
    }
    if (area < 12) continue;
    const columns = [...top.keys()].sort((a, b) => a - b);
    const thickness = median(columns.map(x => bottom.get(x)! - top.get(x)! + 1));
    if (thickness < 3) continue;
    const middle: Piece['middle'] = [];
    const stride = Math.max(4, Math.round(thickness));
    for (let from = 0; from < columns.length; from += stride) {
      const part = columns.slice(from, from + stride);
      if (part.length < stride / 2 && middle.length) break;
      middle.push(toPage(part[Math.floor(part.length / 2)] + 0.5, median(part.map(x => (top.get(x)! + bottom.get(x)! + 1) / 2))));
    }
    pieces.push({
      left: toPage(columns[0], 0).x,
      right: toPage(columns[columns.length - 1] + 1, 0).x,
      middle,
      size: thickness * CORE_TO_PRINT / scale,
    });
  }
  return pieces;
}

function heightAt(points: Array<{ x: number; y: number }>, x: number): number {
  if (x <= points[0].x) return points[0].y;
  for (let index = 1; index < points.length; index++) {
    const [a, b] = [points[index - 1], points[index]];
    if (x <= b.x) return a.y + (b.y - a.y) * (x - a.x) / Math.max(1e-6, b.x - a.x);
  }
  return points[points.length - 1].y;
}

/** Pieces that follow one another on one line. `level`: how much higher the paper's own lines are at x than at the left. */
export function joinPieces(pieces: Piece[], level: (x: number, y: number) => number, apart: (piece: Piece) => boolean = () => false): Piece[][] {
  const lines: Piece[][] = [];
  for (const piece of [...pieces].sort((a, b) => a.left - b.left)) {
    // (Two marks of one stretch of print can overlap a little: on the same height they are one line.)
    const start = { x: piece.middle[0].x, y: median(piece.middle.slice(0, 4).map(point => point.y)) };
    const startLevel = start.y - level(start.x, start.y);
    let best: Piece[] | undefined, bestOff = Infinity;
    for (const line of lines) {
      const last = line[line.length - 1];
      const size = Math.min(Math.max(last.size, piece.size), 1.5 * Math.min(last.size, piece.size));
      if (Math.max(last.size, piece.size) > 1.9 * Math.min(last.size, piece.size)) continue;
      if (apart(piece) && (piece.left - last.right > 3 * size || Math.max(last.size, piece.size) > 1.25 * Math.min(last.size, piece.size))) continue;
      const end = { x: last.right, y: median(last.middle.slice(-4).map(point => point.y)) };
      const off = Math.abs(startLevel - (end.y - level(end.x, end.y)));
      if (off < (piece.left < last.right - 0.3 * size ? 0.2 : 0.4) * size && off < bestOff) { best = line; bestOff = off; }
    }
    // One inside another says nothing new.
    if (best && piece.right <= best[best.length - 1].right) continue;
    if (best) best.push(piece);
    else lines.push([piece]);
  }
  // What was begun as two lines but runs on one height is one (a mark that started a little off).
  for (let a = 0; a < lines.length; a++) {
    for (let b = lines.length - 1; b > a; b--) {
      if (apart(lines[b][0]) || !sameHeight(lines[a], lines[b], level)) continue;
      lines[a] = [...lines[a], ...lines.splice(b, 1)[0]].sort((p, q) => p.left - q.left)
        .filter((piece, index, all) => !all.some((other, at) => at !== index && other.left <= piece.left && other.right >= piece.right && (other.right - other.left > piece.right - piece.left || at < index)));
    }
  }
  return lines;
}

/** Whether two lines of text run on one height where they overlap or come closest. */
function sameHeight(a: Piece[], b: Piece[], level: (x: number, y: number) => number): boolean {
  const points = (line: Piece[]) => line.flatMap(piece => piece.middle);
  const [p, q] = [points(a), points(b)];
  const from = Math.max(p[0].x, q[0].x), to = Math.min(p[p.length - 1].x, q[q.length - 1].x);
  const x = (from + to) / 2;
  const height = (line: Array<{ x: number; y: number }>) => {
    const y = heightAt(line, x);
    const end = x < line[0].x ? line[0].x : x > line[line.length - 1].x ? line[line.length - 1].x : x;
    return y - level(end, y);
  };
  // (The tallest piece: a line can also hold hyphens marked on their own.)
  const [sizeA, sizeB] = [a, b].map(line => Math.max(...line.map(piece => piece.size)));
  return Math.abs(height(p) - height(q)) < 0.3 * Math.min(sizeA, sizeB) && Math.max(sizeA, sizeB) < 1.5 * Math.min(sizeA, sizeB);
}

export interface ReadLetter {
  text: string;
  /** Where in the strip, in reader's steps. */
  at: number;
  sure: number;
  /** Everything it may be, with how likely each is. */
  maybe: Map<string, number>;
}

/** What the letter reader said, as letters with their place. */
export function decodeLetters(found: ArrayLike<number>, steps: number, outputs: number): ReadLetter[] {
  const out: ReadLetter[] = [];
  let last = '';
  for (let step = 0; step < steps; step++) {
    const maybe = new Map<string, number>();
    let all = 0;
    for (let output = 1; output < outputs; output++) {
      const value = found[step * outputs + output];
      if (value < 0.01) continue;
      const texts = LETTERS[output];
      for (const text of texts) maybe.set(text, (maybe.get(text) ?? 0) + value / texts.length);
      if (texts) all += value;
    }
    const [best, sure] = all < 0.5 ? ['', 0] : likeliest(maybe); // some letter, or none?
    if (best && best !== last) out.push({ text: best, at: step + 0.5, sure, maybe });
    else if (best && sure > out[out.length - 1].sure) out[out.length - 1] = { text: best, at: step + 0.5, sure, maybe };
    last = best;
  }
  return out;
}

/** A small ő looks half like ö (two marks) and half like ó (strokes): a reader torn between those two saw an ő. */
const TORN: Array<[string, string, string]> = [['ö', 'ó', 'ő'], ['ü', 'ú', 'ű'], ['Ö', 'Ó', 'Ő'], ['Ü', 'Ú', 'Ű']];

function likeliest(maybe: Map<string, number>): [string, number] {
  const [text, sure] = [...maybe].reduce((a, b) => (b[1] > a[1] ? b : a), ['', 0]);
  for (const [dots, stroke, both] of TORN) {
    const [a, b] = [maybe.get(dots) ?? 0, maybe.get(stroke) ?? 0];
    if ((text === dots || text === stroke) && Math.min(a, b) >= 0.15) return [both, Math.min(0.6, a + b + (maybe.get(both) ?? 0))];
  }
  return [text, sure];
}

/** Two looks at the same strip as one: letters both saw are weighed together, a letter only one saw counts when it was sure. */
export function mergeLooks(first: ReadLetter[], second: ReadLetter[]): ReadLetter[] {
  // Longest run of letters in the same places, by what they may be.
  const near = (a: ReadLetter, b: ReadLetter) => Math.abs(a.at - b.at) <= 1.6;
  const match = (a: ReadLetter, b: ReadLetter) => (!near(a, b) || (a.text === ' ') !== (b.text === ' ') ? 0 : a.text === b.text ? 3 : 1.5 + (a.maybe.get(b.text) ?? 0) + (b.maybe.get(a.text) ?? 0) - Math.abs(a.at - b.at) * 0.3);
  const n = first.length, m = second.length;
  const score = Array.from({ length: n + 1 }, () => new Float32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const both = match(first[i], second[j]);
      score[i][j] = Math.max(score[i + 1][j], score[i][j + 1], both ? both + score[i + 1][j + 1] : 0);
    }
  }
  const out: ReadLetter[] = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    const both = i < n && j < m ? match(first[i], second[j]) : 0;
    if (both && score[i][j] === Math.fround(both + score[i + 1][j + 1])) {
      const [a, b] = [first[i++], second[j++]];
      const maybe = new Map(a.maybe);
      for (const [text, value] of b.maybe) maybe.set(text, (maybe.get(text) ?? 0) + value);
      for (const [text, value] of maybe) maybe.set(text, value / 2);
      const [text, sure] = likeliest(maybe);
      out.push({ text, sure, at: (a.at + b.at) / 2, maybe });
    } else {
      const alone = j >= m || (i < n && score[i][j] === score[i + 1][j]) ? first[i++] : second[j++];
      if (alone.sure > 0.6) out.push({ ...alone, sure: alone.sure * 0.7 });
    }
  }
  return out;
}

/**
 * The lines of print of a page. `gray`: the page with its lighting evened out
 * (page-enhance.ts flattenLighting). `onLine` returning false stops the reading.
 */
export async function readPageText(
  reader: TextReader,
  gray: Uint8Array,
  width: number,
  height: number,
  staffs: DetectedStaff[],
  onLine?: (done: number, of: number) => boolean | void,
): Promise<TextLine[]> {
  if (!staffs.length) return [];
  const spacing = median(staffs.map(staff => staff.spacing));

  // The part of the picture with the music on it, and room for a title above.
  const left = Math.max(0, Math.min(...staffs.map(staff => staff.left)) - 8 * spacing);
  const right = Math.min(width, Math.max(...staffs.map(staff => staff.right)) + 8 * spacing);
  const tops = staffs.map(staff => Math.min(...staff.tops.map(point => point.y)));
  const top = Math.max(0, Math.min(...tops) - 26 * spacing);
  const bottom = Math.min(height, Math.max(...staffs.map(staff => Math.max(...staff.tops.map(point => point.y)) + 4 * staff.spacing)) + 14 * spacing);
  const scale = Math.min(FINDER_SPACING / spacing, FINDER_LONGEST / Math.max(right - left, bottom - top));
  const w = Math.max(32, Math.ceil((right - left) * scale / 32) * 32);
  const h = Math.max(32, Math.ceil((bottom - top) * scale / 32) * 32);
  const small = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) small[y * w + x] = averageAt(gray, width, height, left + (x + 0.5) / scale, top + (y + 0.5) / scale, 1 / scale);
  const input = new Float32Array(3 * w * h);
  for (let channel = 0; channel < 3; channel++) {
    for (let i = 0; i < w * h; i++) input[channel * w * h + i] = (small[i] / 255 - FINDER_MEAN[channel]) / FINDER_SPREAD[channel];
  }
  const { found } = await reader.finder.run({ picture: new reader.ort.Tensor('float32', input, [1, 3, h, w]) });
  const pieces = textPieces(found.data as ArrayLike<number>, w, h, (x, y) => ({ x: left + x / scale, y: top + y / scale }), scale)
    // Heads, clefs and accidentals can look like letters: nothing between the lines of a staff is text.
    .filter(piece => !staffs.some(staff => {
      const middle = piece.middle[Math.floor(piece.middle.length / 2)];
      const line = topLineAt(staff, middle.x);
      return middle.x > staff.left - spacing && middle.x < staff.right + spacing && middle.y > line - 0.4 * spacing && middle.y < line + 4.4 * spacing;
    }));

  // Lines of text run along the staffs, also on a tilted or curled page.
  const level = (x: number, y: number) => {
    const near = staffs.reduce((a, b) => (Math.abs(topLineAt(b, x) + 2 * b.spacing - y) < Math.abs(topLineAt(a, x) + 2 * a.spacing - y) ? b : a));
    return topLineAt(near, x) - topLineAt(near, near.left);
  };
  const firstLine = Math.min(...tops);
  // Above the music, a title and a name on one height are two things.
  const joined = joinPieces(pieces, level, piece => piece.middle[0].y < firstLine - 1.5 * spacing);
  const middles = joined.map(line => line.flatMap(piece => piece.middle));

  const lines: TextLine[] = [];
  for (let index = 0; index < joined.length; index++) {
    if (onLine?.(index, joined.length) === false) break;
    const line = joined[index];
    const size = median(line.flatMap(piece => piece.middle.map(() => piece.size)));
    const at = (x: number) => heightAt(middles[index], x);
    // Verses stand close: never look into the line above or below.
    const middle = (line[0].left + line[line.length - 1].right) / 2;
    const room = Math.min(...middles.filter((_, other) => other !== index).map(points => {
      const x = Math.max(points[0].x, Math.min(points[points.length - 1].x, middle));
      const off = Math.abs(heightAt(points, x) - at(x));
      return x >= line[0].left && x <= line[line.length - 1].right && off > 0.5 * size ? off : Infinity;
    }));
    const looks = LOOKS.map(look => Math.max(size, Math.min(size * look, room * 1.15)));
    const [tall] = looks;

    // Pieces close together are read in one go: the reader knows words better than bits.
    const groups: Piece[][] = [];
    for (const piece of line) {
      const group = groups[groups.length - 1];
      const before = group?.[group.length - 1];
      const step = before && Math.abs(piece.middle[0].y - before.middle[before.middle.length - 1].y);
      const close = before && (piece.left - before.right < WIDE_GAP * size || inkBetween(gray, width, height, before.right + 0.3 * size, piece.left - 0.3 * size, at, size).any);
      if (close && step! < 0.2 * size && (piece.right - group[0].left) * LETTER_HEIGHT / tall < LONGEST_PIECE) group.push(piece);
      else groups.push([piece]);
    }
    const chars: TextChar[] = [];
    for (let part = 0; part < groups.length; part++) {
      const group = groups[part];
      const before = groups[part - 1]?.at(-1)?.right ?? -Infinity;
      const after = groups[part + 1]?.[0].left ?? Infinity;
      const from = Math.max(group[0].left - 0.7 * size, (group[0].left + before) / 2);
      const to = Math.min(group[group.length - 1].right + 0.9 * size, (group[group.length - 1].right + after) / 2);
      const zoom = LETTER_HEIGHT / tall;
      const wide = Math.max(LETTER_HEIGHT, Math.ceil((to - from) * zoom / STEP) * STEP);
      const follow = group.flatMap(piece => piece.middle);
      const read: ReadLetter[][] = [];
      let steps = 1;
      for (const look of looks) {
        const strip = new Float32Array(3 * LETTER_HEIGHT * wide);
        for (let x = 0; x < wide; x++) {
          const pageX = from + (x + 0.5) / zoom;
          const pageY = heightAt(follow, pageX) - look / 2;
          for (let y = 0; y < LETTER_HEIGHT; y++) {
            const value = averageAt(gray, width, height, pageX, pageY + (y + 0.5) * look / LETTER_HEIGHT, 1 / zoom) / 127.5 - 1;
            for (let channel = 0; channel < 3; channel++) strip[(channel * LETTER_HEIGHT + y) * wide + x] = value;
          }
        }
        const { found: letters } = await reader.letters.run({ picture: new reader.ort.Tensor('float32', strip, [1, 3, LETTER_HEIGHT, wide]) });
        steps = letters.dims[1];
        read.push(decodeLetters(letters.data as ArrayLike<number>, steps, letters.dims[2]));
      }
      if (chars.length) {
        const { strokes } = inkBetween(gray, width, height, before + 0.1 * size, group[0].left - 0.1 * size, at, size);
        chars.push({ text: ' ', x: before, sure: 1 }, ...strokes, { text: ' ', x: group[0].left, sure: 1 });
      }
      for (const letter of mergeLooks(read[0], read[1])) chars.push({ text: letter.text, x: from + letter.at * wide / steps / zoom, sure: letter.sure });
    }
    if (!chars.some(char => char.text.trim())) continue;
    const ends = [line[0].left, line[line.length - 1].right];
    const metronome = readMetronome(gray, width, height, chars, at, size);
    lines.push({ chars, left: ends[0], right: ends[1], yLeft: at(ends[0]), yRight: at(ends[1]), size, ...(metronome ? { metronome } : {}) });
  }
  return lines;
}

/**
 * What stands between two far-apart syllables: "-" for a hyphen, "_" for the line that says
 * a syllable is held; `any`: those, or something taller, a letter the finder passed over.
 */
function inkBetween(gray: Uint8Array, width: number, height: number, from: number, to: number, middle: (x: number) => number, size: number): { strokes: TextChar[]; any: boolean } {
  const thin = Math.max(2, 0.22 * size);
  const strokes: TextChar[] = [];
  let start = -1, previous = 0, tall = 0;
  const close = (end: number) => {
    const long = end - start;
    if (start >= 0 && long >= 0.15 * size) strokes.push({ text: long > 1.1 * size ? '_' : '-', x: (start + end) / 2, sure: 1 });
    start = -1;
  };
  for (let x = Math.max(0, Math.ceil(from)); x < Math.min(width, to); x++) {
    let first = -1, last = -1;
    for (let y = Math.max(0, Math.round(middle(x) - 0.4 * size)); y <= Math.min(height - 1, middle(x) + 0.4 * size); y++) {
      if (gray[y * width + x] >= 150) continue;
      if (first < 0) first = y;
      last = y;
    }
    if (last - first >= thin) tall++;
    // One thin stroke in this column, going on from the column before.
    const stroke = first >= 0 && last - first < thin;
    if (stroke && start >= 0 && Math.abs((first + last) / 2 - previous) <= 2) { previous = (first + last) / 2; continue; }
    close(x);
    if (stroke) { start = x; previous = (first + last) / 2; }
  }
  close(Math.min(width, to));
  return { strokes, any: strokes.length > 0 || tall > 0.3 * size };
}

/** "♩ = 56": the number from the letters, the note from its shape on the page. */
function readMetronome(gray: Uint8Array, width: number, height: number, chars: TextChar[], middle: (x: number) => number, size: number): TextLine['metronome'] {
  const text = chars.map(char => char.text).join('');
  const match = /=\s*(?:c(?:a|irca)?\.?\s*)?(\d{2,3})(?!\d)/i.exec(text);
  if (!match || chars.some(char => char.text.length !== 1)) return undefined;
  const count = Number(match[1]);
  if (count < 20 || count > 300) return undefined;
  const beat = noteBefore(gray, width, height, chars[match.index].x - 0.25 * size, middle(chars[match.index].x), size);
  return { beat, count };
}

/** The length, in quarter notes, of the small note printed just left of `right`; a quarter when it cannot be made out. */
export function noteBefore(gray: Uint8Array, width: number, height: number, right: number, middle: number, size: number): number {
  const x0 = Math.max(0, Math.round(right - 2 * size)), x1 = Math.min(width, Math.round(right));
  const y0 = Math.max(0, Math.round(middle - 1.3 * size)), y1 = Math.min(height, Math.round(middle + 0.9 * size));
  const w = x1 - x0, h = y1 - y0;
  if (w < 4 || h < 4) return 1;
  const dark = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && gray[(y0 + y) * width + x0 + x] < 150;
  // The marks in that corner, right to left.
  const seen = new Uint8Array(w * h);
  const marks: Array<{ left: number; right: number; top: number; bottom: number; area: number }> = [];
  for (let start = 0; start < w * h; start++) {
    if (seen[start] || !dark(start % w, Math.floor(start / w))) continue;
    const mark = { left: w, right: 0, top: h, bottom: 0, area: 0 };
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const at = stack.pop()!;
      const x = at % w, y = (at - x) / w;
      mark.left = Math.min(mark.left, x); mark.right = Math.max(mark.right, x);
      mark.top = Math.min(mark.top, y); mark.bottom = Math.max(mark.bottom, y);
      mark.area++;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const next = (y + dy) * w + x + dx;
        if (dark(x + dx, y + dy) && !seen[next]) { seen[next] = 1; stack.push(next); }
      }
    }
    marks.push(mark);
  }
  marks.sort((a, b) => b.right - a.right);
  const note = marks.find(mark => mark.bottom - mark.top > 0.55 * size && mark.area > 0.04 * size * size);
  if (!note) return 1;
  const tall = note.bottom - note.top + 1;
  // The stem: the first ink of the rows above the head. (Rows are measured on their own: a stem may lean.)
  const rows = Array.from({ length: Math.round(0.6 * tall) }, (_, index) => {
    const y = note.top + index;
    let from = note.left;
    while (from <= note.right && !dark(from, y)) from++;
    let to = from;
    while (dark(to + 1, y)) to++;
    let last = note.right;
    while (last > to && !dark(last, y)) last--;
    return { to, stem: to - from + 1, reach: last - from + 1 };
  });
  const thin = [...rows].sort((a, b) => a.stem - b.stem).slice(0, Math.max(1, Math.round(rows.length * 0.3)));
  const stem = thin[thin.length >> 1].stem;
  // A flag: ink that reaches away from the stem.
  const flagged = rows.filter(row => row.reach > 2 * stem + 1).length;
  // The head is the lowest part, left of the stem (stem up); hollow when its middle is paper.
  const stemRight = Math.max(...thin.map(row => row.to));
  const headTop = note.bottom - 0.28 * tall;
  let headLeft = w, headRight = 0;
  for (let y = Math.round(headTop); y <= note.bottom; y++) for (let x = note.left; x <= Math.min(note.right, stemRight + 2); x++) if (dark(x, y)) { headLeft = Math.min(headLeft, x); headRight = Math.max(headRight, x); }
  let inside = 0, inked = 0;
  const [cx, cy] = [(headLeft + headRight) / 2, (headTop + note.bottom) / 2];
  const [rx, ry] = [(headRight - headLeft) * 0.2, (note.bottom - headTop) * 0.2];
  for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) { inside++; if (dark(x, y)) inked++; }
  const flag = flagged > 0.2 * tall;
  const dotted = marks.some(mark => mark !== note && mark.left > headRight && mark.right - mark.left < 0.25 * size
    && mark.bottom - mark.top < 0.25 * size && mark.area >= 4 && mark.top > note.top + tall * 0.5);
  // A flagged note always has a filled head, however the print came out.
  const hollow = !flag && inked < 0.6 * inside;
  const beat = hollow ? 2 : flag ? 0.5 : 1;
  return dotted ? beat * 1.5 : beat;
}

/** The brightness around a point, averaged over a square of `side` pixels; white outside the picture. */
function averageAt(gray: Uint8Array, width: number, height: number, x: number, y: number, side: number): number {
  const samples = Math.max(1, Math.min(4, Math.round(side)));
  let sum = 0;
  for (let i = 0; i < samples; i++) {
    for (let j = 0; j < samples; j++) {
      const px = x + ((i + 0.5) / samples - 0.5) * side - 0.5;
      const py = y + ((j + 0.5) / samples - 0.5) * side - 0.5;
      const x0 = Math.floor(px), y0 = Math.floor(py);
      if (x0 < 0 || y0 < 0 || x0 >= width - 1 || y0 >= height - 1) { sum += 255; continue; }
      const fx = px - x0, fy = py - y0;
      const at = y0 * width + x0;
      sum += (gray[at] * (1 - fx) + gray[at + 1] * fx) * (1 - fy) + (gray[at + width] * (1 - fx) + gray[at + width + 1] * fx) * fy;
    }
  }
  return sum / samples / samples;
}
