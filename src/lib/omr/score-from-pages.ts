/**
 * From read pages to one score: the pages of a piece, read one by one (reader.ts), are
 * joined in order, and every bar remembers where it is on its picture, so the bars worth
 * checking can be shown next to the photo.
 */
import { BEAT_EPS, getMeasureCapacity, type ChoirVoice, type TimeSignature } from '../music';
import type { DetectLayout } from '../page-detect';
import { barBeats, type PageText } from '../score-text';
import { buildPageReading, putWords, type PageReadingResult, type PageSymbols } from './reader';
import type { PageWords } from './words';

export interface ScoreReadingOptions {
  title: string;
  /** Left out: as the first page looks. */
  layout?: DetectLayout;
  keySignature?: number;
  timeSignature?: TimeSignature;
}

/** Something to compare with the picture, on the bar with this index (0-based, pickup included). */
export interface BarCheck {
  measure: number;
  voice?: ChoirVoice;
  message: string;
}

/** Where a bar is on its page picture, as fractions of the picture's width and height. */
export interface BarPlace {
  measure: number;
  /** 0-based index of the page picture. */
  page: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface ScoreReading {
  page: PageText;
  checks: BarCheck[];
  places: BarPlace[];
  bars: number;
  /** Per page picture: how many staffs and bars were found on it. */
  pages: Array<{ staffs: number; bars: number }>;
  /** The title printed on the first page, when it was read. */
  title?: string;
  /** What the first page itself says, to show next to what was chosen. */
  found: { keySignature: number; timeSignature: [number, number]; layout: DetectLayout };
  layout: DetectLayout;
}

const barsOf = (system: PageText['systems'][number]) => Math.max(0, ...system.map(line => line.bars.length));

/**
 * A bar that starts at the end of one line and ends at the start of the next (every line
 * of a hymn with a pickup ends like that) is read as two short bars: they are put together
 * again, in place, when in every voice the two add up to exactly one bar. Returns how many
 * bars that removed.
 */
function joinSplitBars(page: PageText, checks: BarCheck[], places: BarPlace[]): number {
  const full = getMeasureCapacity(page.timeSignature);
  const systems = page.systems.map(system => system.map(line => ({ ...line, bars: [...line.bars] })));
  let joined = 0;
  let first = 0; // index of the current system's first bar in the score
  for (let index = 0; index + 1 < systems.length; index++) {
    const system = systems[index];
    const next = systems[index + 1];
    const count = barsOf(system);
    const last = first + count - 1;
    const fits = count > 0 && barsOf(next) > 0 && last > 0
      && system.every(line => line.bars.length === count)
      && system.length === next.length
      && system.every(line => {
        const other = next.find(candidate => candidate.voice === line.voice);
        if (!other?.bars.length) return false;
        const head = barBeats(line.bars[count - 1]);
        const tail = barBeats(other.bars[0]);
        return head > BEAT_EPS && tail > BEAT_EPS && Math.abs(head + tail - full) < BEAT_EPS;
      });
    if (fits) {
      for (const line of system) {
        const other = next.find(candidate => candidate.voice === line.voice)!;
        line.bars[count - 1] = `${line.bars[count - 1]} ${other.bars.shift()}`;
      }
      // The second half was bar `last + 1`: what was said about either half now belongs to the whole bar.
      const beats = /beats, the bar needs/;
      for (let at = checks.length - 1; at >= 0; at--) {
        const check = checks[at];
        if ((check.measure === last || check.measure === last + 1) && beats.test(check.message)) checks.splice(at, 1);
        else if (check.measure > last) check.measure--;
      }
      for (let at = places.length - 1; at >= 0; at--) {
        if (places[at].measure === last + 1) places.splice(at, 1); // the photo shows the half at the end of the line
        else if (places[at].measure > last) places[at].measure--;
      }
      page.changes = page.changes?.map(change => (change.measure > last ? { ...change, measure: change.measure - 1 } : change));
      joined++;
    }
    first += count;
  }
  page.systems = systems.filter(system => barsOf(system) > 0);
  return joined;
}

/** One page as read (reader.ts buildPageReading), with the size of its picture. */
export interface ReadPageResult {
  width: number;
  height: number;
  staffs: number;
  /** Left out when no staffs were found on the picture. */
  result?: Pick<PageReadingResult, 'page' | 'problems' | 'boxes' | 'found' | 'layout'> & Partial<Pick<PageReadingResult, 'runOn' | 'words'>>;
}

/** How many notes (tied ones too, no rests) a voice has in these systems: one syllable place each. */
const notesOf = (systems: PageText['systems'], voice: ChoirVoice) => systems
  .flatMap(system => system.find(line => line.voice === voice)?.bars ?? [])
  .flatMap(bar => bar.split(/\s+/)).filter(note => note && !/^r(:|$)/.test(note)).length;

/** The words of the pages one after the other, still a place for every note. */
function joinWords(before: PageText['systems'], words: PageWords['verses'], page: PageText['systems'], more: PageWords['verses']): PageWords['verses'] {
  const out: PageWords['verses'] = {};
  for (const voice of new Set([...Object.keys(words), ...Object.keys(more)] as ChoirVoice[])) {
    const [had, has] = [words[voice] ?? [], more[voice] ?? []];
    const none = (systems: PageText['systems']) => Array<string>(notesOf(systems, voice)).fill('');
    out[voice] = Array.from({ length: Math.max(had.length, has.length) }, (_, verse) => [...(had[verse] ?? none(before)), ...(has[verse] ?? none(page))]);
  }
  return out;
}

/** Notes at the end of a page with a tie running on (`voices`), tied to the same note at the start of the next. */
function tieOverPages(before: PageText['systems'], after: PageText['systems'], voices: readonly ChoirVoice[]): void {
  const pitchOf = (note: string) => /^([A-G])([#bn]*)(-?\d):/.exec(note);
  for (const voice of voices) {
    const from = before.at(-1)?.find(line => line.voice === voice);
    const to = after[0]?.find(line => line.voice === voice);
    if (!from?.bars.length || !to?.bars.length) continue;
    const last = from.bars.at(-1)!.split(' ');
    const next = to.bars[0].split(' ');
    const [a, b] = [pitchOf(last.at(-1)!), pitchOf(next[0])];
    if (!a || !b || a[1] !== b[1] || a[3] !== b[3]) continue; // a slur to another note
    from.bars[from.bars.length - 1] = `${last.join(' ')}~`;
    // An accidental holds on through the tie and is not printed again.
    to.bars[0] = [`${a[0]}${next[0].slice(b[0].length)}`, ...next.slice(1)].join(' ');
  }
}

export function buildScoreReading(pages: PageSymbols[], options: ScoreReadingOptions): ScoreReading {
  let first: PageReadingResult | null = null;
  const read: ReadPageResult[] = pages.map(symbols => {
    const size = { width: symbols.width, height: symbols.height, staffs: symbols.staffs.length };
    if (!symbols.staffs.length) return size;
    // Later pages follow the first: a piece keeps its key, metre and layout, and only its first page prints them all.
    const result = buildPageReading(symbols, {
      title: options.title,
      layout: options.layout ?? first?.found.layout,
      keySignature: options.keySignature ?? first?.found.keySignature,
      timeSignature: options.timeSignature === undefined ? first?.found.timeSignature : options.timeSignature,
    });
    first ??= result;
    return { ...size, result };
  });
  return joinPages(read, options.title);
}

/** The pages of a piece, in order, as one score. */
export function joinPages(pages: ReadPageResult[], title: string): ScoreReading {
  let combined: PageText | null = null;
  let found: ScoreReading['found'] | null = null;
  let layout: DetectLayout = 'satb-2';
  const checks: BarCheck[] = [];
  const places: BarPlace[] = [];
  const summary: ScoreReading['pages'] = [];
  let bars = 0;
  let runOn: readonly ChoirVoice[] = [];
  let verses: PageWords['verses'] = {};
  let printedTitle: string | undefined;

  pages.forEach(({ width, height, staffs, result }, pageIndex) => {
    if (!result) {
      summary.push({ staffs, bars: 0 });
      return;
    }
    if (!found) {
      found = result.found;
      layout = result.layout;
    }
    // (system, position) on this page → the bar's index in the whole score.
    const firstOfSystem: number[] = [];
    let count = 0;
    for (const system of result.page.systems) {
      firstOfSystem.push(bars + count);
      count += barsOf(system);
    }
    const measureAt = (system: number, position: number) => (firstOfSystem[system - 1] ?? bars) + position - 1;

    for (const problem of result.problems) {
      checks.push({ measure: measureAt(problem.system, problem.position), ...(problem.voice ? { voice: problem.voice } : {}), message: problem.message.replace(/ \(a pickup bar\?.*\)$/, '') });
    }
    for (const box of result.boxes) {
      places.push({
        measure: measureAt(box.system, box.position),
        page: pageIndex,
        left: Math.max(0, box.left / width),
        right: Math.min(1, box.right / width),
        top: Math.max(0, box.top / height),
        bottom: Math.min(1, box.bottom / height),
      });
    }
    summary.push({ staffs, bars: count });
    bars += count;

    // A short first bar on a later page is the other half of a bar split by the page turn, not a pickup.
    verses = joinWords(combined?.systems ?? [], verses, result.page.systems, result.words?.verses ?? {});
    if (pageIndex === 0) printedTitle = result.words?.title;
    // A tempo mark further on is a change from its bar.
    const changes = (result.words?.tempos ?? []).map(({ measure, tempo }) => ({ measure: measure + bars - count, tempoChange: tempo }))
      .filter(({ measure }) => measure > 0);
    if (combined) tieOverPages(combined.systems, result.page.systems, runOn);
    runOn = result.runOn ?? [];
    if (changes.length) result.page.changes = [...(result.page.changes ?? []), ...changes];
    combined = combined ? { ...combined, ...(result.page.changes ? { changes: [...(combined.changes ?? []), ...result.page.changes] } : {}), systems: [...combined.systems, ...result.page.systems] } : { ...result.page, title };
  });

  if (combined) {
    bars -= joinSplitBars(combined, checks, places);
    putWords(combined, verses);
  }
  const page: PageText = combined ?? { title, keySignature: 0, timeSignature: [4, 4], clefs: {}, systems: [], lyrics: {} };
  checks.sort((a, b) => a.measure - b.measure);
  return {
    page,
    checks,
    places,
    bars,
    pages: summary,
    ...(printedTitle ? { title: printedTitle } : {}),
    found: found ?? { keySignature: 0, timeSignature: [4, 4], layout: 'satb-2' },
    layout,
  };
}
