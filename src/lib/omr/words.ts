/**
 * What the print on a page means (text.ts reads it): which lines are words to sing, for
 * which voices and verses, and which note each syllable stands under; the tempo mark, the
 * title and who wrote it.
 *
 * Words are placed by where they are printed, not by counting: a syllable goes to the note
 * it stands under, so a missed syllable or a wrong note spoils one place, not the rest of the
 * song. Where two lines could be a voice's words (one above the staff and one below), the
 * voice takes, bar by bar, the line that fits its own notes.
 */
import { voiceEvents, type OmrEvent, type PartMeasure, type StaffVoice } from '../omr-musicxml';
import type { DetectedHead, DetectedStaff } from '../page-detect';
import type { ChoirVoice } from '../music';
import { topLineAt } from './staff-picture';
import type { TextChar, TextLine } from './text';

export interface WordDoubt {
  /** 0-based bar of the page. */
  measure: number;
  voice: ChoirVoice;
  message: string;
}

export interface PageWords {
  /**
   * Per voice and verse: a syllable for every note the voice sings on this page, in order
   * ('' for none; tied notes are counted too). A syllable a word goes on after ends in "-".
   */
  verses: Partial<Record<ChoirVoice, string[][]>>;
  doubts: WordDoubt[];
  /** Metronome marks, in quarter notes a minute, on the bar they stand over. */
  tempos: Array<{ measure: number; tempo: number }>;
  title?: string;
  composer?: string;
}

export interface WordsInput {
  lines: TextLine[];
  staffs: DetectedStaff[];
  heads: DetectedHead[];
  /** Whose notes are on each staff of a system. */
  voices: ReadonlyArray<readonly ChoirVoice[]>;
  /** Per staff of a system, all its bars on this page. */
  parts: PartMeasure[][];
  /** Per system: the index of its first staff, and its bars. */
  /** …`uneven`: its staffs were read with different numbers of bars, so their bars do not go together. */
  systems: Array<{ staff: number; from: number; to: number; uneven?: boolean }>;
}

/** A syllable as printed. */
export interface Syllable {
  text: string;
  left: number;
  right: number;
  sure: number;
  /** A hyphen follows: the word goes on. */
  continues: boolean;
  /** A hyphen stands before it and no syllable before that: at the start of a line, or where one could not be read. */
  continued: boolean;
  /** A line follows: the syllable is held. */
  held: boolean;
}

interface Column {
  /** 0-based bar of the page, and when in the bar. */
  measure: number;
  at: number;
  x: number;
}

interface SungNote {
  measure: number;
  x: number;
  /** Goes on from the note before: takes no syllable. */
  tied: boolean;
  /** Which of the voice's sounding notes on this page. */
  index: number;
}

/** A vowel. The y of gy, ly, ny and ty is none, unless it is all there is ("my", "only" is rare enough in one piece). */
const VOWEL = /[aeiouáéíóöőúüűàâäãåæèêëìîïòôõøœùûýÿăąęėěůı]|(?<![glnt])y|(?<=^[^aeiouáéíóöőúüű]*[glnt])y$/i;
const VOWELS = new RegExp(VOWEL.source, 'gi');
const VOWEL_GROUPS = new RegExp(`(?:${VOWEL.source})+`, 'gi');
const count = (text: string, what: RegExp) => text.match(what)?.length ?? 0;
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
const lastIndex = <T>(values: T[], fits: (value: T) => unknown) => {
  for (let index = values.length - 1; index >= 0; index--) if (fits(values[index])) return index;
  return -1;
};
const lastOf = <T>(values: T[]): T | undefined => values[values.length - 1];
const bare = (text: string) => text.toLowerCase().normalize('NFD').replace(/[^a-z]/g, '');

/** Words printed over and under music that nobody sings. */
const DIRECTIONS = new Set(('a accel accelerando ad adagio agitato al alla allargando allegretto allegro andante andantino animato assai att attacca ben cantabile canterellando capo '
  + 'chorus coda coro con cresc crescendo da dal dc decresc decrescendo dim diminuendo divisi dolce dolcissimo ds e elszolo espr espress espressivo fff ff f fine forte fp grave kar '
  + 'larghetto largo legato leggiero lento lh lib libitum maestoso marcato meno mezza mf misterioso moderato molto morendo mosso mp non p pesante piano piu pizz poco pp ppp presto '
  + 'quasi rall rallentando refr refrain refren rh rit ritard ritardando ritenuto rubato segno semplice sempre senza sf sfz simile smorz solo soli sost sostenuto sotto staccato string '
  + 'stringendo subito ten tempo teneramente tenuto tranquillo troppo tutti unis vers verse vivace vivo voce').split(' '));
/** Of those, the ones that are no word in a song either, however they stand. */
const NEVER_SUNG = /^(tr[aä]ll?ern?d?\.?|p{1,4}|m[pf]|f{2,4}|s?fz?|sfz|dim\.|cresc\.|decresc\.|rit\.|rall\.|accel\.)$/i;

// ─────────────────────────────────────────────────────────── lines → syllables

/** A line of print as syllables, without what is not sung: numbers, remarks in brackets, dynamics. */
export function lineSyllables(line: Pick<TextLine, 'chars' | 'size'>, over = false): Syllable[] {
  const out: Syllable[] = [];
  let word: TextChar[] = [];
  let hyphen = false;
  const close = () => {
    if (word.length) {
      const letters = word.filter(char => /[\p{L}\d]/u.test(char.text));
      out.push({
        text: word.map(char => char.text).join(''),
        left: word[0].x - 0.25 * line.size,
        right: word[word.length - 1].x + 0.25 * line.size,
        sure: Math.min(...(letters.length ? letters : word).map(char => char.sure)),
        continues: false,
        continued: hyphen,
        held: false,
      });
    }
    word = [];
    hyphen = false;
  };
  for (const char of line.chars) {
    const before = word[word.length - 1];
    if (char.text === ' ') { if (before) close(); continue; }
    if (char.text === '-' || char.text === '_') {
      if (before) close();
      if (!out.length || (char.text === '-' && /[.,;:!?]$/.test(out[out.length - 1].text))) hyphen = char.text === '-';
      else if (char.text === '-') out[out.length - 1].continues = true;
      else out[out.length - 1].held = true;
      continue;
    }
    // A space the reader left out: a wide step, or a capital inside a word.
    if (before && (char.x - before.x > 1.1 * line.size || (/[\p{Ll}.,;:!?)]/u.test(before.text) && /\p{Lu}/u.test(char.text))
      || (/[,;:!?)]/.test(before.text) && /\p{L}/u.test(char.text)) || (char.text === '(' && /[\p{L}.,;:!?-]/u.test(before.text)))) close();
    word.push(char);
  }
  close();

  // Remarks in brackets, unless they are sung (syllables with hyphens).
  let kept: Syllable[] = [];
  for (let index = 0; index < out.length; index++) {
    const here = out[index];
    if (here.text.startsWith('(')) {
      const end = out.findIndex((other, at) => at >= index && /\)[.,;:!?]*$/.test(other.text));
      const inside = out.slice(index, end + 1);
      if (end >= 0 && !inside.some(other => other.continues)) { index = end; continue; }
    }
    if (/\p{L}{4,}\)$/u.test(here.text) && !here.text.includes('(')) continue; // the opening bracket was not seen
    kept.push({ ...here, text: here.text.replace(/[()[\]*=/©]/g, '') });
  }
  kept = kept.filter(here => /\p{L}/u.test(here.text) && !/\d/.test(here.text) && !NEVER_SUNG.test(here.text) && !/^\p{Lu}\.$/u.test(here.text));
  if (over && kept.some(here => !here.continues && DIRECTIONS.has(bare(here.text)) && bare(here.text).length > 2)) kept = kept.filter(here => !DIRECTIONS.has(bare(here.text)));
  if (!kept.some(here => VOWEL.test(here.text))) return [];
  return kept;
}

/** Parts of a word printed in one piece over several notes: "mennybe" → "menny-", "be". */
export function splitWord(text: string, notes: number): string[] {
  const nuclei = [...text.matchAll(VOWELS)].map(match => match.index!);
  if (notes < 2 || nuclei.length < 2) return [text];
  const cuts: number[] = [];
  for (let index = 1; index < nuclei.length; index++) {
    const from = nuclei[index - 1] + 1, to = nuclei[index];
    const between = text.slice(from, to).toLowerCase();
    // One consonant goes with the next syllable; letters that write one sound stay together.
    const last = /(dzs|cs|dz|gy|ly|ny|sz|ty|zs|ch|sch|ph|th|qu|.)$/.exec(between)?.[0].length ?? 0;
    cuts.push(to - last);
  }
  while (cuts.length > notes - 1) cuts.pop();
  const parts: string[] = [];
  let from = 0;
  for (const cut of [...cuts, text.length]) { parts.push(text.slice(from, cut)); from = cut; }
  return parts.map((part, index) => (index < parts.length - 1 ? `${part}-` : part));
}

// ─────────────────────────────────────────────────────────── where the notes stand

/**
 * Where on the page every moment of a system is. The note reader only knows roughly where
 * it was looking; the note heads Auto-detect found are exact, but some are missing and some
 * are no heads. All staffs of the system together tell which is which.
 */
export function noteColumns(parts: PartMeasure[][], from: number, to: number, heads: Array<{ part: number; x: number }>, spacing: number): Column[] {
  interface Moment { measure: number; at: number; xs: number[]; parts: Set<number> }
  const moments: Moment[] = [];
  for (let measure = from; measure < to; measure++) {
    const here = new Map<number, Moment>();
    parts.forEach((part, index) => {
      for (const event of part[measure]?.events ?? []) {
        if (event.rest || event.x === undefined) continue;
        const moment = here.get(event.at) ?? { measure, at: event.at, xs: [], parts: new Set<number>() };
        moment.xs.push(event.x);
        moment.parts.add(index);
        here.set(event.at, moment);
      }
    });
    moments.push(...[...here.values()].sort((a, b) => a.at - b.at));
  }
  const columns: Array<{ x: number; parts: Set<number> }> = [];
  for (const head of [...heads].sort((a, b) => a.x - b.x)) {
    const last = columns[columns.length - 1];
    if (last && head.x - last.x < 1.1 * spacing) last.parts.add(head.part);
    else columns.push({ x: head.x, parts: new Set([head.part]) });
  }
  const guess = moments.map(moment => median(moment.xs));
  const fit = (moment: Moment, x: number, column: { x: number; parts: Set<number> }) => {
    let off = 0;
    for (let part = 0; part < parts.length; part++) if (moment.parts.has(part) !== column.parts.has(part)) off += 0.5;
    return Math.min(3, 0.2 * Math.abs(column.x - x) / spacing) + off;
  };
  const n = moments.length, m = columns.length;
  const cost = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(Infinity));
  const step = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1));
  cost[0][0] = 0;
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= m; j++) {
      // A head nothing was read for costs more when two staffs have it; well before the first note it is a sharp or flat.
      const signs = !i && j && columns[j - 1].x < guess[0] - 1.5 * spacing;
      const tries: Array<[number, number]> = [];
      if (i && j) tries.push([cost[i - 1][j - 1] + fit(moments[i - 1], guess[i - 1], columns[j - 1]), 1]);
      if (i) tries.push([cost[i - 1][j] + 2.2, 2]);
      if (j) tries.push([cost[i][j - 1] + (signs ? 0.2 : columns[j - 1].parts.size > 1 ? 1.8 : 0.6), 3]);
      for (const [value, move] of tries) if (value < cost[i][j]) { cost[i][j] = value; step[i][j] = move; }
    }
  }
  const xs = moments.map((): number | undefined => undefined);
  for (let i = n, j = m; i || j;) {
    const move = step[i][j];
    if (move === 1) xs[--i] = columns[--j].x;
    else if (move === 2) i--;
    else j--;
  }
  // No head for a moment: where the note reader looked, kept between its neighbours.
  return moments.map((moment, index) => {
    let x = xs[index] ?? guess[index];
    if (xs[index] === undefined) {
      const before = xs.slice(0, index).reverse().find(value => value !== undefined);
      const after = xs.slice(index + 1).find(value => value !== undefined);
      if (before !== undefined && after !== undefined && (x <= before + 0.5 * spacing || x >= after - 0.5 * spacing)) x = (before + after) / 2;
      else if (before !== undefined && x <= before) x = before + 2 * spacing;
      else if (after !== undefined && x >= after) x = after - 2 * spacing;
      xs[index] = x;
    }
    return { measure: moment.measure, at: moment.at, x };
  });
}

// ─────────────────────────────────────────────────────────── syllables on notes

interface Placed {
  cost: number;
  /** Per note (without the tied ones): which syllable starts there, and which part of it. */
  notes: Array<{ syllable: number; part: number; of: number } | undefined>;
  /** Syllables that found no note. */
  left: number[];
}

/** How far a syllable is from standing under a note, in staff spacings. */
function distance(syllable: Syllable, x: number, spacing: number, part = 0, of = 1): number {
  const width = syllable.right - syllable.left;
  const from = syllable.left + width * part / of, to = syllable.left + width * (part + 1) / of;
  const outside = Math.max(0, from - x, x - to);
  // A held syllable stands under the first of its notes: rather the note to its left.
  const off = x - (from + to) / 2;
  return (outside + (off > 0 ? 0.45 : 0.2) * Math.abs(off)) / spacing;
}

const LOST = 4;
const EMPTY = 0.45;

/** Give the syllables of a line, in order, to the notes of a voice, in order. */
export function placeSyllables(syllables: Syllable[], notes: number[], spacing: number): Placed {
  const n = syllables.length, m = notes.length;
  const cost = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(Infinity));
  const move = Array.from({ length: n + 1 }, () => new Int8Array(m + 1));
  cost[0][0] = 0;
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= m; j++) {
      const relax = (value: number, how: number) => { if (value < cost[i][j]) { cost[i][j] = value; move[i][j] = how; } };
      if (j) relax(cost[i][j - 1] + EMPTY, -1);
      if (!i) continue;
      const syllable = syllables[i - 1];
      const vowels = count(syllable.text, VOWELS);
      // "s", "'s": no vowel, no note of its own.
      relax(cost[i - 1][j] + (vowels ? LOST : 0.1), -2);
      const groups = Math.max(1, count(syllable.text, VOWEL_GROUPS));
      for (let of = 1; of <= Math.min(Math.max(1, vowels), j, 4); of++) {
        let value = cost[i - 1][j - of] + (of > groups ? 0.6 * (of - groups) : 2.6 * (groups - of)) + (vowels ? 0 : 1.5) + (of > 1 ? 0.3 : 0);
        for (let part = 0; part < of; part++) value += Math.min(6, distance(syllable, notes[j - of + part], spacing, part, of));
        relax(value, of);
      }
    }
  }
  const placed: Placed = { cost: cost[n][m], notes: notes.map(() => undefined), left: [] };
  for (let i = n, j = m; i || j;) {
    const how = move[i][j];
    if (how === -1) { j--; continue; }
    if (how === -2) { placed.left.unshift(--i); continue; }
    for (let part = 0; part < how; part++) placed.notes[j - how + part] = { syllable: i - 1, part, of: how };
    i--;
    j -= how;
  }
  return placed;
}

// ─────────────────────────────────────────────────────────── the page

interface Row {
  syllables: Syllable[];
  y: number;
  size: number;
  left: number;
  right: number;
  spacing: number;
}

/** How far, on average, the syllables of a row stand from the notes they would go to. */
function looseness(row: Row, notes: SungNote[]): number {
  if (!notes.length) return Infinity;
  const placed = placeSyllables(row.syllables, notes.map(note => note.x), row.spacing);
  const used = placed.notes.filter(Boolean).length;
  return (placed.cost - EMPTY * (notes.length - used)) / row.syllables.length;
}

/** Lines on one height are one row; a line inside another is a second look at the same print. */
function rowsOf(lines: Array<{ line: TextLine; y: number }>, over: boolean, spacing: number): Row[] {
  const rows: Row[] = [];
  for (const { line, y } of [...lines].sort((a, b) => a.y - b.y)) {
    const syllables = lineSyllables(line, over);
    if (!syllables.length) continue;
    const row: Row = { syllables, y, size: line.size, left: line.left, right: line.right, spacing };
    const same = rows.find(other => Math.abs(other.y - y) < 0.5 * Math.min(other.size, row.size));
    if (!same) { rows.push(row); continue; }
    const overlap = Math.min(same.right, row.right) - Math.max(same.left, row.left);
    if (overlap > row.size) {
      // Two looks at one stretch: the fuller one, and what only the other has.
      const [full, other] = row.syllables.length > same.syllables.length ? [row, same] : [same, row];
      const all = [...full.syllables];
      for (const syllable of other.syllables) {
        const twin = full.syllables.find(mine => mine.left < syllable.right && syllable.left < mine.right);
        if (!twin) all.push(syllable);
        else if (syllable.continues && twin.text === syllable.text) twin.continues = true;
      }
      Object.assign(same, full, { syllables: all.sort((a, b) => a.left - b.left), left: Math.min(same.left, row.left), right: Math.max(same.right, row.right) });
      continue;
    }
    const [a, b] = same.left < row.left ? [same, row] : [row, same];
    Object.assign(same, { syllables: [...a.syllables, ...b.syllables], left: a.left, right: b.right });
  }
  return rows;
}

/** Verses of a row stack: words that only a row in the middle has, behind the others' ends, belong to every verse (hymn books put a brace there). */
function shareEnding(rows: Row[]): void {
  if (rows.length < 3) return;
  const longest = rows.reduce((a, b) => (b.right > a.right ? b : a));
  const at = rows.indexOf(longest);
  if (at === 0 || at === rows.length - 1) return;
  const others = Math.max(...rows.filter(row => row !== longest).map(row => row.syllables[row.syllables.length - 1].right));
  const ending = longest.syllables.filter(syllable => syllable.left > others);
  if (!ending.length) return;
  for (const row of rows) if (row !== longest) row.syllables.push(...ending);
  // A line of its own between two verses is only that ending.
  const own = longest.syllables.length === ending.length;
  if (own) rows.splice(at, 1);
}

/**
 * Hungarian words never end in a short ö or ü: what looks like one is ő or ű. And "-ről",
 * "-ből", "-től" sound like the word before them: "földről", "napról".
 */
function endings(text: string, before: string): string {
  const suffix = /^([rbt])[öőóo](l[.,;:!?]*)$/i.exec(text);
  const front = /[eéiíöőüű]/i.test(before), back = /[aáoóuú]/i.test(before);
  if (suffix && front !== back) return `${suffix[1]}${front ? 'ő' : 'ó'}${suffix[2]}`;
  return text.replace(/([öü])(?=[.,;:!?"”»']*$)/i, letter => ({ ö: 'ő', ü: 'ű', Ö: 'Ő', Ü: 'Ű' })[letter]!);
}

export function readWords(input: WordsInput): PageWords {
  const { staffs, heads, voices, parts, systems } = input;
  const words: PageWords = { verses: {}, doubts: [], tempos: [] };
  if (!input.lines.length || !systems.length) return words;
  const perSystem = parts.length;
  const spacing = median(staffs.map(staff => staff.spacing));

  // Note heads and flags in a row can look like letters, but not like clear ones, and no print stands on a staff.
  const usualSize = median(input.lines.filter(line => line.chars.length > 8).map(line => line.size));
  const lines = input.lines.filter(line => {
    if (line.size < 0.6 * usualSize) return false; // a speck
    const x = (line.left + line.right) / 2, y = (line.yLeft + line.yRight) / 2;
    return median(line.chars.filter(char => /[\p{L}\d]/u.test(char.text)).map(char => char.sure)) > 0.7
      && (line.metronome || /\p{Ll}|^[\d\s.)]+$/u.test(line.chars.map(char => char.text).join('')))
      && !staffs.some(staff => x > staff.left && x < staff.right && y > topLineAt(staff, x) && y < topLineAt(staff, x) + 4 * staff.spacing);
  });

  const letters = lines.flatMap(line => line.chars.map(char => char.text)).join('');
  const hungarian = /[őűŐŰ]/.test(letters) && !/[ßşșțţăčšžñç]/i.test(letters);

  // The notes of every voice on this page.
  const sung = new Map<ChoirVoice, SungNote[]>();
  const columns = systems.map(({ staff, from, to, uneven }) => {
    const here = heads.filter(head => head.staff >= staff && head.staff < staff + perSystem).map(head => ({ part: head.staff - staff, x: head.x }));
    if (!uneven) return Array<Column[]>(perSystem).fill(noteColumns(parts, from, to, here, spacing));
    return parts.map((part, index) => noteColumns([part], from, to, here.filter(head => head.part === index).map(({ x }) => ({ part: 0, x })), spacing));
  });
  voices.slice(0, perSystem).forEach((names, part) => names.forEach((voice, order) => {
    const which: StaffVoice = names.length === 1 ? 'only' : order === 0 ? 'upper' : 'lower';
    const notes: SungNote[] = [];
    let tie = false;
    systems.forEach(({ from, to }, system) => {
      for (let measure = from; measure < to; measure++) {
        for (const event of voiceEvents(parts[part][measure], which)) {
          if (event.rest || !event.pitches.length) { tie = false; continue; }
          const column = columns[system][part].find(entry => entry.measure === measure && entry.at === event.at);
          notes.push({ measure, x: column?.x ?? event.x ?? 0, tied: tie, index: notes.length });
          tie = tiedOn(event, which);
        }
      }
    });
    sung.set(voice, notes);
  }));

  const notesIn = (voice: ChoirVoice, system: number) => sung.get(voice)!
    .filter(note => note.measure >= systems[system].from && note.measure < systems[system].to && !note.tied);

  // Which staffs a line stands between.
  const under = new Map<number, Array<{ line: TextLine; y: number }>>();
  const over = new Map<number, Array<{ line: TextLine; y: number }>>();
  const put = (map: typeof under, staff: number, line: TextLine, y: number) => map.set(staff, [...(map.get(staff) ?? []), { line, y }]);
  const first = systems[0].staff;
  const header: TextLine[] = [];
  let last: { staff: number; y: number; size: number; left: number; right: number } | undefined;
  // A worn staff may be found from its middle on: it is as wide as the others of its system.
  const ends = staffs.map((staff, index) => {
    const system = systems.find(entry => index >= entry.staff && index < entry.staff + perSystem);
    const all = system ? staffs.slice(system.staff, system.staff + perSystem) : [staff];
    return { left: Math.min(...all.map(other => other.left)), right: Math.max(...all.map(other => other.right)) };
  });
  const middleOf = (line: TextLine) => ({ x: (line.left + line.right) / 2, y: (line.yLeft + line.yRight) / 2 });
  for (const line of [...lines].sort((a, b) => middleOf(a).y - middleOf(b).y)) {
    const { x, y } = middleOf(line);
    const beside = staffs.map((staff, index) => ({ index, top: topLineAt(staff, x), bottom: topLineAt(staff, x) + 4 * staff.spacing, staff }))
      .filter(({ index }) => line.right > ends[index].left && line.left < ends[index].right);
    const upper = lastOf(beside.filter(entry => entry.bottom <= y));
    const lower = beside.find(entry => entry.top >= y);
    if (line.metronome && lower) {
      const system = systems.findIndex(({ staff }) => lower.index >= staff && lower.index < staff + perSystem);
      if (system >= 0) words.tempos.push({ measure: systems[system].from, tempo: Math.round(line.metronome.beat * line.metronome.count), ...{ x: line.left, system } });
      continue;
    }
    if (!upper && lower?.index === first && y < lower.top - 2 * spacing) header.push(line);
    const below = upper ? (y - upper.bottom) / spacing : Infinity;
    const above = lower ? (lower.top - y) / spacing : Infinity;
    const inSystem = upper && lower && systems.some(({ staff }) => upper.index >= staff && lower.index < staff + perSystem);
    // Verses hang together, however near the last one comes to the next system.
    const stacked = last && upper?.index === last.staff && y - last.y < 1.5 * last.size && line.right > last.left && line.left < last.right;
    // Between two systems: words for the staff above, or for a voice of the staff below? Where they stand under the notes.
    let up = below <= above;
    if (!inSystem && !stacked && below < 8 && above < 8) {
      const [row] = rowsOf([{ line, y }], true, spacing);
      const fit = (staff: number) => {
        const system = systems.findIndex(entry => staff >= entry.staff && staff < entry.staff + perSystem);
        return system < 0 ? Infinity : Math.min(...(voices[staff - systems[system].staff] ?? []).map(voice => looseness(row, notesIn(voice, system))));
      };
      if (row) up = fit(upper!.index) + 0.05 * below <= fit(lower!.index) + 0.05 * above;
    }
    if (inSystem || stacked || (up && below < 8)) {
      put(under, upper!.index, line, y - topLineAt(upper!.staff, x));
      if (line.chars.length > 6) last = { staff: upper!.index, y, size: line.size, left: line.left, right: line.right };
    } else if (above < 8) put(over, lower!.index, line, y - topLineAt(lower!.staff, x));
  }

  const said = new Map<string, WordDoubt>();
  const doubt = (measure: number, voice: ChoirVoice, message: string) => {
    const key = `${measure} ${message}`;
    if (!said.has(key)) { said.set(key, { measure, voice, message }); words.doubts.push(said.get(key)!); }
  };

  const everyRow: Row[] = [];
  const rowsUnder = systems.map(({ staff }) => Array.from({ length: perSystem }, (_, part) => {
    const rows = rowsOf(under.get(staff + part) ?? [], false, spacing);
    shareEnding(rows);
    return rows;
  }));
  const rowsOver = systems.map(({ staff }) => rowsOf(over.get(staff) ?? [], true, spacing));
  for (const rows of [...rowsUnder.flat(), ...rowsOver]) everyRow.push(...rows);
  agree(everyRow, hungarian);

  systems.forEach(({ from, to }, system) => {
    voices.slice(0, perSystem).forEach((names, part) => names.forEach((voice, order) => {
      const barEnds = barEndsOf(columns[system][part], from, to);
      const notes = notesIn(voice, system);
      if (!notes.length) return;
      const fits = (row: Row) => {
        const inside = trimStart(row.syllables, columns[system][part], spacing);
        const placed = placeSyllables(inside, notes.map(note => note.x), spacing);
        const lost = placed.left.filter(index => VOWEL.test(inside[index].text)).length;
        const whole = inside.filter(syllable => count(syllable.text, VOWELS) > 2 && !syllable.continues).length;
        return { lost: lost / inside.length, whole: whole / inside.length, cost: placed.cost / inside.length };
      };
      // The line under its own staff, else the nearest one it can sing: hymn books print one line for all.
      const own = rowsUnder[system][part];
      const between = [...rowsUnder[system].slice(0, part)].reverse().find(rows => rows.length) ?? [];
      const singable = (rows: Row[]) => rows.filter(row => { const fit = fits(row); return fit.lost <= 0.4 && fit.whole <= 0.4; });
      const shared = names.length > 1 && part > 0 && part === perSystem - 1 && between.length > 0; // T+B under S+A
      let main = shared ? between : own;
      let special: Row | undefined;
      let taste = 0; // below 0: the voice's usual place is the special line
      if (shared) {
        special = singable(own)[0];
        taste = order === names.length - 1 ? -0.3 : 0.1;
      } else if (part === 0) {
        const usual = median(rowsUnder.flat(2).map(row => row.size)) || Infinity;
        special = lastOf(rowsOver[system].filter(row => {
          if (row.syllables.some(syllable => !syllable.continues && count(syllable.text, VOWELS) > 2)) return false;
          const fit = Math.min(...names.map(name => looseness(row, notesIn(name, system))));
          // Over the first line there are also the title and the names.
          const hyphens = row.syllables.some(syllable => syllable.continues || syllable.continued);
          return fit < (hyphens ? 2 : 1) && (system > 0 || hyphens || !own.length || (row.syllables.length > 2 && row.size < 1.2 * usual));
        }));
        taste = order === 0 ? -0.3 : 0.3;
      }
      if (!main.length && !special) main = singable(between.length ? between : rowsUnder[system].slice(part + 1).find(rows => rows.length) ?? []);
      else if (part === perSystem - 1 && !shared) main = singable(main);

      const verses = Math.max(main.length, special ? 1 : 0);
      for (let verse = 0; verse < verses; verse++) {
        let syllables = main[verse] ? trimStart(main[verse].syllables, columns[system][part], spacing) : [];
        if (special && (verse === 0 || shared)) syllables = mixLines(syllables, verse === 0 ? special.syllables : [], notes, barEnds, from, taste, spacing);
        const placed = placeSyllables(syllables, notes.map(note => note.x), spacing);
        const line = ((words.verses[voice] ??= [])[verse] ??= []);
        placed.notes.forEach((place, index) => {
          if (!place) return;
          const syllable = syllables[place.syllable];
          const pieces = splitWord(syllable.text, place.of);
          const text = pieces[place.part] ?? '';
          const lastPart = place.part >= pieces.length - 1;
          line[notes[index].index] = text ? `${text.replace(/-$/, '')}${!lastPart || syllable.continues ? '-' : ''}` : '';
          if (place.part === 0 && place.syllable > 0 && syllable.continued) doubt(notes[index].measure, voice, `a syllable before “${syllable.text}” could not be read`);
          if (place.part === 0 && syllable.sure < 0.65) doubt(notes[index].measure, voice, `the word “${syllable.text}” is hard to read here`);
          else if (place.part === 0 && place.of > 1) doubt(notes[index].measure, voice, `“${syllable.text}” is printed as one word over ${place.of} notes`);
        });
        // What found no note: a single consonant is said with its neighbour; anything else is worth a look.
        for (const index of placed.left) {
          const syllable = syllables[index];
          const near = notes.reduce((a, b) => (Math.abs(b.x - (syllable.left + syllable.right) / 2) < Math.abs(a.x - (syllable.left + syllable.right) / 2) ? b : a));
          if (VOWEL.test(syllable.text)) { doubt(near.measure, voice, `the word “${syllable.text}” found no note`); continue; }
          const next = placed.notes.findIndex(place => place && place.syllable > index);
          const before = lastIndex(placed.notes, place => place && place.syllable < index);
          const target = before >= 0 && (next < 0 || syllable.left - syllables[placed.notes[before]!.syllable].right <= syllables[placed.notes[next]!.syllable].left - syllable.right) ? before : next;
          if (target < 0) continue;
          const at = notes[target].index;
          line[at] = target === before ? `${line[at].replace(/-$/, '')}‿${syllable.text}` : `${syllable.text}‿${line[at]}`;
        }
        // A word that goes on at the start of the next line.
        if (syllables[0]?.continued) {
          const before = lastIndex(line.slice(0, notes[0].index), Boolean);
          if (before >= 0 && !line[before].endsWith('-') && !/[.,;:!?]$/.test(line[before])) line[before] += '-';
        }
      }
    }));
  });

  // Every verse as long as the voice has notes, empty where nothing was printed.
  for (const [voice, verses] of Object.entries(words.verses) as Array<[ChoirVoice, string[][]]>) {
    words.verses[voice] = Array.from(verses, verse => Array.from({ length: sung.get(voice)!.length }, (_, index) => verse?.[index] ?? ''));
  }

  // A mark over the middle of a line counts from the bar it stands over.
  words.tempos = (words.tempos as Array<{ measure: number; tempo: number; x: number; system: number }>).map(({ measure, tempo, x, system }) => {
    const ends = barEndsOf(columns[system][0], systems[system].from, systems[system].to);
    const bar = ends.findIndex(end => x < end);
    return { measure: measure + Math.max(0, bar), tempo };
  });
  Object.assign(words, readHeader(header, staffs[first], everyRow));
  return words;
}

function tiedOn(event: OmrEvent, which: StaffVoice): boolean {
  if (which === 'only') return event.pitches.some(pitch => pitch.tie);
  return !!(which === 'upper' ? event.pitches[event.pitches.length - 1] : event.pitches[0]).tie;
}

/** Where each bar of a system ends: between its last note and the first of the next. */
function barEndsOf(columns: Column[], from: number, to: number): number[] {
  return Array.from({ length: to - from }, (_, index) => {
    const last = lastOf(columns.filter(column => column.measure <= from + index))?.x ?? 0;
    const next = columns.find(column => column.measure > from + index)?.x ?? Infinity;
    return next === Infinity ? Infinity : last + (next - last) * 0.6;
  });
}

/** Without a verse number ("1.", often read as "i." or "l.") standing before the first note. */
function trimStart(syllables: Syllable[], columns: Column[], spacing: number): Syllable[] {
  const [head] = syllables;
  if (head && syllables.length > 1 && /^[\p{L}]{1,2}\.$/u.test(head.text) && !head.continues && head.right < (columns[0]?.x ?? 0) - 0.5 * spacing) return syllables.slice(1);
  return syllables;
}

/**
 * The words of a voice that has two lines to choose from: in each bar the one that fits its
 * notes better. The special line only counts as far as it has words: a bar can begin
 * with the common words and go on with the voice's own.
 */
function mixLines(main: Syllable[], special: Syllable[], notes: SungNote[], barEnds: number[], from: number, taste: number, spacing: number): Syllable[] {
  const middle = (syllable: Syllable) => (syllable.left + syllable.right) / 2;
  const barOf = (syllable: Syllable) => barEnds.findIndex(end => middle(syllable) < end);
  const out: Syllable[] = [];
  let before = 0;
  barEnds.forEach((_, bar) => {
    const usual = main.filter(syllable => barOf(syllable) === bar);
    const own = special.filter(syllable => barOf(syllable) === bar);
    const here = notes.filter(note => note.measure === from + bar);
    if (!own.length) { out.push(...usual); return; }
    const xs = here.map(note => note.x);
    const placed = placeSyllables(own, xs, spacing);
    const lastNote = lastIndex(placed.notes, Boolean);
    const end = lastNote >= 0 ? xs[lastNote + 1] ?? Infinity : Infinity;
    // From the first of the voice's own words to the note after the last one the common words are the others'.
    const mixed = [...usual.filter(syllable => middle(syllable) < own[0].left), ...own, ...usual.filter(syllable => middle(syllable) > end - 0.5 * spacing)];
    const costs = [usual, mixed].map(syllables => placeSyllables(syllables, xs, spacing).cost / Math.max(1, xs.length));
    const choice = costs[1] + taste + (before === 1 ? -0.15 : before === -1 ? 0.15 : 0) <= costs[0] ? 1 : -1;
    before = choice;
    out.push(...(choice === 1 ? mixed : usual));
  });
  return out;
}

/** Letters one line is unsure of, taken from where the same word was read clearly. */
function agree(rows: Row[], hungarian: boolean): void {
  const every = rows.flatMap(row => row.syllables);
  if (hungarian) for (const { syllables } of rows) {
    let word = '';
    for (const syllable of syllables) {
      if (!syllable.continues) syllable.text = endings(syllable.text, word);
      word = syllable.continues ? word + syllable.text : '';
    }
  }
  const clear = new Map<string, Syllable>();
  for (const syllable of every) {
    const key = bare(syllable.text);
    if (key.length > 1 && syllable.sure > (clear.get(key)?.sure ?? 0)) clear.set(key, syllable);
  }
  // ő or ö, ű or ü: small print hardly tells, so the same syllable is written one way all through.
  const long = (text: string) => text.replace(/[öü]/gi, letter => ({ ö: 'ő', ü: 'ű', Ö: 'Ő', Ü: 'Ű' })[letter]!);
  const votes = new Map<string, Map<string, number>>();
  const word = (text: string) => text.replace(/[^\p{L}]/gu, '');
  if (hungarian) for (const syllable of every) {
    if (!/[öőüű]/i.test(syllable.text)) continue;
    const key = long(word(syllable.text).toLowerCase());
    const mine = votes.get(key) ?? new Map<string, number>();
    const text = word(syllable.text).toLowerCase();
    mine.set(text, (mine.get(text) ?? 0) + syllable.sure * (/[őű]/.test(text) ? 1.5 : 1));
    votes.set(key, mine);
  }
  for (const syllable of every) {
    const mine = votes.get(long(word(syllable.text).toLowerCase()));
    if (!mine || mine.size < 2 || !/[öőüű]/i.test(syllable.text)) continue;
    const winner = [...mine].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
    let at = 0;
    syllable.text = [...syllable.text].map(letter => {
      if (!/\p{L}/u.test(letter)) return letter;
      const other = winner[at++];
      return letter === letter.toLowerCase() ? other : other.toUpperCase();
    }).join('');
  }
  for (const syllable of every) {
    const best = clear.get(bare(syllable.text));
    if (!best || best === syllable || syllable.sure >= 0.7 || best.sure < 0.85) continue;
    // Same letters, clearer accents; the punctuation stays its own.
    const core = (text: string) => /^([^\p{L}]*)(.*?)([^\p{L}]*)$/u.exec(text)!;
    const [, open, mine, close] = core(syllable.text);
    let clearer = core(best.text)[2];
    if (clearer.length !== mine.length) continue;
    if (/^\p{Lu}/u.test(mine)) clearer = clearer[0].toUpperCase() + clearer.slice(1);
    else clearer = clearer[0].toLowerCase() + clearer.slice(1);
    syllable.text = open + clearer + close;
    syllable.sure = Math.max(syllable.sure, 0.7);
  }
}

/** Title and composer from the lines above the music. */
function readHeader(lines: TextLine[], staff: DetectedStaff, rows: Row[]): Pick<PageWords, 'title' | 'composer'> {
  const textOf = (line: TextLine) => line.chars.map(char => char.text).join('').replace(/\s+/g, ' ').trim();
  const sure = (line: TextLine) => median(line.chars.filter(char => char.text !== ' ').map(char => char.sure)) > 0.8;
  const named = lines.filter(line => !line.metronome && sure(line) && /\p{L}{3}/u.test(textOf(line))
    && !textOf(line).split(' ').every(word => DIRECTIONS.has(bare(word))));
  if (!named.length) return {};
  const main = named.reduce((a, b) => (b.size > 1.1 * a.size ? b : a));
  const middle = (line: TextLine) => (line.yLeft + line.yRight) / 2;
  const out: Pick<PageWords, 'title' | 'composer'> = {};
  // A title is printed larger than the words, or stands in the middle.
  const usual = median(rows.map(row => row.size)) || Infinity;
  const centred = Math.abs((main.left + main.right) / 2 - (staff.left + staff.right) / 2) < 0.12 * (staff.right - staff.left);
  if (main.size > 1.2 * usual || centred) {
    const number = lines.find(line => line !== main && line.right < main.left && Math.abs(middle(line) - middle(main)) < 0.4 * main.size && /^\d{1,4}\s?[.)]?$/.test(textOf(line)));
    const title = clearTitle(textOf(main).replace(/([^.])\.$/, '$1'), rows);
    out.title = number && !/^\d/.test(title) ? `${textOf(number).replace(/[.)]?$/, '.')} ${title}` : title;
  }
  const composer = named.find(line => line !== main && line.right > staff.right - 0.12 * (staff.right - staff.left) && line.left > (staff.left + staff.right) / 2);
  const name = composer && textOf(composer).replace(/\s*\([^)]*\)?\s*$/, '');
  if (name) out.composer = name;
  return out;
}

/** A title is usually the song's first words: a letter the print damaged there is read from the words. */
function clearTitle(title: string, rows: Row[]): string {
  const sungWords: string[] = [];
  for (const row of rows.slice(0, 6)) {
    let word = '';
    for (const syllable of row.syllables) {
      word += syllable.text.replace(/[^\p{L}]/gu, '');
      if (!syllable.continues) { sungWords.push(word); word = ''; }
    }
  }
  return title.split(' ').map(word => {
    if (word.length < 6 || sungWords.some(other => other.toLowerCase() === word.toLowerCase())) return word;
    const close = sungWords.find(other => other.length === word.length && [...other.toLowerCase()].filter((letter, index) => letter !== word.toLowerCase()[index]).length === 1);
    return close ? (/^\p{Lu}/u.test(word) ? close[0].toUpperCase() : close[0].toLowerCase()) + close.slice(1) : word;
  }).join(' ');
}

/**
 * The words of a voice as the page text writes them ("Csen- _ des éj,"), one entry for every
 * note that takes a syllable. `notes`: the voice's bars as note text, ties and all.
 */
export function lyricsLine(syllables: string[], notes: string[]): string {
  const out: string[] = [];
  let tied = false, index = 0;
  for (const note of notes.flatMap(bar => bar.split(/\s+/)).filter(Boolean)) {
    if (/^r(:|$)/.test(note)) { tied = false; continue; }
    const syllable = syllables[index++] ?? '';
    if (!tied) out.push(syllable || '_');
    else if (syllable && out[out.length - 1] === '_') out[out.length - 1] = syllable;
    tied = note.endsWith('~');
  }
  while (out[out.length - 1] === '_') out.pop();
  return out.join(' ');
}
