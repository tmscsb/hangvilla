/**
 * Reading a whole page: a photo or scan of a choir score becomes page text (score-text.ts)
 * and the list of bars worth checking against the picture.
 *
 * 1. Auto-detect (page-detect.ts) finds the staffs, however tilted or curled.
 * 2. Each staff is cut out and straightened (staff-picture.ts) and read by homr's
 *    transformer (tromr.ts): notes, rests, accidentals, ties, clef, key, time.
 * 3. The staffs are put together as systems of a hymn (S+A over T+B) or one voice per
 *    staff, and split into the four voices (omr-musicxml.ts).
 * 4. Bars that do not add up, and pitches Auto-detect's own note heads do not confirm,
 *    are listed for checking (page-read.ts).
 *
 * Step 2 is the slow part (under a second per staff on a laptop, more on a phone), so it
 * is separate from step 3: choosing another layout or key afterwards re-does only 3 and 4.
 */
import { getMeasureCapacity, type Clef, type TimeSignature } from '../music';
import { keyAlter, partsToReading, type PartMeasure } from '../omr-musicxml';
import { detectPage, melodyVoice, staffsPerSystem, type DetectLayout, type PageDetection } from '../page-detect';
import { compareReadings, readDetection, type BarBox } from '../page-read';
import { checkPage, type BarProblem, type PageText } from '../score-text';
import { flattenLighting } from '../page-enhance';
import { STAFF_VIEWS, cutStaffPicture, extendStaffs, staffRooms, type StaffView } from './staff-picture';
import { DIVISIONS, readStaffSymbols, shiftStaff, type StaffReading } from './symbols';
import { readStaffPicture, staffPictureToInput, type StaffReader, type StaffSymbol } from './tromr';

/** What the slow part found: enough to build the score in any layout without reading again. */
export interface PageSymbols {
  width: number;
  height: number;
  detection: PageDetection;
  /** Per staff, top to bottom: its symbols, with positions already in page pixels. */
  staffs: StaffSymbol[][];
}

export interface PageReadingOptions {
  title?: string;
  layout?: DetectLayout;
  /** Sharps (+) or flats (−); read from the page when left out. */
  keySignature?: number;
  /** Read from the page (from how long the bars are) when left out. */
  timeSignature?: TimeSignature;
}

export interface PageReadingResult {
  page: PageText;
  problems: BarProblem[];
  /** Slurs seen: nothing to correct in the notes, but they say where a syllable is held when the words are typed. */
  slurs: BarProblem[];
  boxes: BarBox[];
  layout: DetectLayout;
  /** What the page itself says, for showing next to what was chosen. */
  found: { keySignature: number; timeSignature: [number, number]; layout: DetectLayout };
}

export interface ReadProgress {
  /** Staffs read so far, of how many. */
  staff: number;
  staffs: number;
  /** How much of the staff being read is done, 0…1. */
  part: number;
  /** A second look at a staff whose bars did not add up. */
  again: boolean;
}

/**
 * Bars of a staff that were read as long as they should be (`lengths`, in symbols.ts
 * divisions): `full`, or, for the first and last bar, as short as the same bar on a staff
 * joined to this one (`beside`). Two staffs are read separately, so a pickup, or a bar that
 * goes on in the next line, is really that short when both say so.
 */
export function barsThatAddUp(lengths: number[], full: number, beside: number[][] = []): number {
  return lengths.filter((length, bar) => length === full
    || ((bar === 0 || bar === lengths.length - 1) && length < full
      && beside.some(other => other.length === lengths.length && other[bar] === length))).length;
}

function barLengths(symbols: StaffSymbol[]): number[] {
  return readStaffSymbols(symbols, 0, (x, y) => ({ x, y })).measures
    .map(measure => Math.max(0, ...measure.events.filter(event => event.voice === 1).map(event => event.at + event.length)));
}

/** Steps 1 and 2. `gray`: the page as gray values, lighting as photographed. */
export async function readPageSymbols(
  reader: StaffReader,
  gray: Uint8Array,
  width: number,
  height: number,
  onProgress?: (progress: ReadProgress) => boolean | void,
): Promise<PageSymbols> {
  const detection = detectPage(gray, width, height, {});
  const whole = extendStaffs(flattenLighting(gray, width, height), width, height, detection.staffs);
  const rooms = staffRooms(whole);
  const pictures = whole.map((staff, index) => cutStaffPicture(gray, width, height, staff, rooms[index].above, rooms[index].below));
  let stopped = false;
  const read = async (index: number, view: StaffView, done: number, again: boolean): Promise<StaffSymbol[]> => {
    const symbols = await readStaffPicture(reader, staffPictureToInput(STAFF_VIEWS[view](pictures[index].gray)), () => {
      if (onProgress?.({ staff: done, staffs: whole.length, part: 0.5, again }) === false) stopped = true;
      return !stopped;
    });
    return symbols;
  };

  // First every staff once, mended (the view that reads most staffs right).
  const staffs: StaffSymbol[][] = [];
  for (let index = 0; index < whole.length && !stopped; index++) {
    if (onProgress?.({ staff: index, staffs: whole.length, part: 0, again: false }) === false) break;
    staffs.push(await read(index, 'mended', index, false));
  }
  // How long a bar is on this page: the length most bars were read with.
  const full = mostCommon(staffs.flatMap(barLengths).filter(length => length > 0));
  // Then a second and third look at the staffs with bars that do not add up.
  if (full !== undefined) {
    for (let index = 0; index < staffs.length && !stopped; index++) {
      const beside = [index - 1, index + 1]
        .filter(other => staffs[other] && detection.joined?.[Math.min(index, other)])
        .map(other => barLengths(staffs[other]));
      let best = barsThatAddUp(barLengths(staffs[index]), full, beside);
      for (const view of ['darkened', 'plain'] as const) {
        if (stopped || best >= barLengths(staffs[index]).length) break;
        const again = await read(index, view, index, true);
        if (stopped) break;
        const score = barsThatAddUp(barLengths(again), full, beside);
        if (score > best) { best = score; staffs[index] = again; }
      }
    }
  }
  onProgress?.({ staff: staffs.length, staffs: whole.length, part: 0, again: false });
  return {
    width,
    height,
    detection,
    staffs: staffs.map((symbols, index) => symbols.map(symbol => ({ ...symbol, ...pictures[index].toPage(symbol.x, symbol.y) }))),
  };
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

function mostCommon<T>(values: T[]): T | undefined {
  const counts = new Map<T, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
}

/**
 * One voice when no two staffs are joined and none stands in another clef than the rest (a
 * song sheet: every staff goes on where the one above ended); hymn style when the first
 * staffs alternate treble and bass clef; else one voice per staff.
 */
function guessLayout(clefs: Array<Clef | undefined>, joined: boolean[] = []): DetectLayout {
  const [first, second, third] = clefs;
  const bass = clefs.filter(clef => clef === 'bass').length;
  if (!joined.some(Boolean) && (!bass || bass === clefs.length)) return 'melody';
  if (first === 'treble' && second === 'bass') return 'satb-2';
  if (clefs.length >= 4 && first === 'treble' && second === 'treble' && third !== undefined) return 'one-per-staff';
  return 'satb-2';
}

/** Steps 3 and 4. */
export function buildPageReading(read: PageSymbols, options: PageReadingOptions = {}): PageReadingResult {
  const identity = (x: number, y: number) => ({ x, y });
  // The key the page prints at its top; later systems often leave it to the reader.
  const foundKey = read.staffs.map(symbols => readStaffSymbols(symbols, 0, identity).keySignature).find(key => key !== undefined) ?? 0;
  const keySignature = options.keySignature ?? foundKey;
  const staffs: StaffReading[] = read.staffs.map(symbols => readStaffSymbols(symbols, keySignature, identity));

  const foundLayout = guessLayout(staffs.map(staff => staff.clef), read.detection.joined);
  const layout = options.layout ?? foundLayout;
  const perSystem = staffsPerSystem(layout);
  const single = melodyVoice(staffs[0]?.clef);

  // A staff of a later system that shows another clef than the same staff of the first
  // system: hymns print clefs once, so that is the reader's guess for a staff without one.
  for (let part = 0; part < perSystem; part++) {
    const first = staffs[part]?.clefBottom;
    if (first === undefined) continue;
    for (let index = part + perSystem; index < staffs.length; index += perSystem) {
      const clef = staffs[index].clefBottom;
      if (clef !== undefined && clef !== first) shiftStaff(staffs[index].measures, first - clef, keySignature);
    }
  }

  // Systems: every staff of one must have the same number of bars.
  const parts: PartMeasure[][] = Array.from({ length: Math.min(perSystem, staffs.length) }, () => []);
  const uneven: Array<{ system: number; counts: number[] }> = [];
  const rough: Array<{ system: number; position: number }> = [];
  let systemCount = 0;
  for (let from = 0; from < staffs.length; from += perSystem) {
    const system = staffs.slice(from, from + perSystem);
    if (system.length < parts.length) break; // a cut-off system at the bottom of the photo
    const count = Math.max(...system.map(staff => staff.measures.length));
    if (!count) continue;
    systemCount++;
    if (system.some(staff => staff.measures.length !== count)) uneven.push({ system: systemCount, counts: system.map(staff => staff.measures.length) });
    system.forEach((staff, part) => {
      for (let index = 0; index < count; index++) {
        const measure = staff.measures[index] ?? { events: [], newSystem: false, divisions: DIVISIONS };
        parts[part].push({ ...measure, newSystem: index === 0 });
      }
      for (const index of new Set(staff.approximated)) rough.push({ system: systemCount, position: index + 1 });
    });
  }

  // The time signature: the printed lower number, the upper one from how long the bars are.
  const lengths = parts.flatMap(part => part.map(measure => Math.max(0, ...measure.events.filter(event => event.voice === 1).map(event => event.at + event.length)))).filter(length => length > 0);
  const beatUnit = mostCommon(staffs.map(staff => staff.beatUnit).filter((unit): unit is number => unit !== undefined)) ?? 4;
  const typical = lengths.length ? median(lengths) / (DIVISIONS * 4) : 1; // in whole notes
  let foundTime: [number, number] = [4, 4];
  for (const unit of [beatUnit, beatUnit * 2]) {
    const beats = typical * unit;
    if (Number.isInteger(beats) && beats >= 1 && beats <= 12 && [2, 4, 8, 16].includes(unit)) { foundTime = [beats, unit]; break; }
  }
  const timeSignature = options.timeSignature === undefined ? foundTime : options.timeSignature;

  const reading = partsToReading({ parts, keySignature, timeSignature, title: options.title }, { layout, single, title: options.title, height: read.height });
  const clefOf = (part: number) => staffs[part]?.clef;
  reading.page.clefs = layout === 'melody' ? { [single]: clefOf(0) ?? 'treble' } : layout === 'satb-2'
    ? { soprano: clefOf(0) ?? 'treble', alto: clefOf(0) ?? 'treble', tenor: clefOf(1) ?? 'bass', bass: clefOf(1) ?? 'bass' }
    : { soprano: clefOf(0) ?? 'treble', alto: clefOf(1) ?? 'treble', tenor: clefOf(2) ?? 'treble8', bass: clefOf(3) ?? 'bass' };
  // A pickup only counts when the bar really is short (the time signature may have been chosen).
  if (reading.page.pickup !== undefined && reading.page.pickup >= getMeasureCapacity(timeSignature)) delete reading.page.pickup;

  const firstBarOf = (system: number) => reading.boxes.find(box => box.system === system)?.bar ?? 1;
  const barAt = (system: number, position: number) => firstBarOf(system) + position - 1;
  const second = readDetection(read.detection, { keySignature, timeSignature, layout, single });
  const problems: BarProblem[] = [
    ...uneven.map(({ system, counts }) => ({
      bar: firstBarOf(system), system, position: 1,
      message: `the staffs of this system were read with ${counts.join(' and ')} bars: a barline was missed or seen twice, compare the whole line`,
    })),
    ...checkPage(reading.page),
    ...compareReadings(reading.page, second.page, 'Auto-detect'),
    ...rough.map(({ system, position }) => ({ bar: barAt(system, position), system, position, message: 'a triplet or a very short note was read here: written as the nearest plain note' })),
  ];
  return {
    page: reading.page,
    problems,
    slurs: reading.slurs,
    // Auto-detect's bar positions are exact where it saw the same bars; the reader's are rough.
    boxes: second.boxes.length === reading.boxes.length ? second.boxes : reading.boxes,
    layout,
    found: { keySignature: foundKey, timeSignature: foundTime, layout: foundLayout },
  };
}

export { keyAlter };
