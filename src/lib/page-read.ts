/**
 * Reading a page: Auto-detect's findings (page-detect) as page text (score-text), with
 * where each bar sits on the picture so the bars worth checking can be cut out and shown.
 */
import { getMeasureCapacity, noteDurationBeats, staffStepToNote, type ChoirVoice, type Clef, type Duration, type TimeSignature } from './music';
import { detectionToRows, layoutVoices, staffsPerSystem, type DetectLayout, type DetectedRowPlan, type PageDetection } from './page-detect';
import { checkPage, type BarProblem, type PageText, type PageTextChange, type PageTextVoiceLine } from './score-text';

export interface BarBox {
  /** Bar number as on the page (0 = pickup). */
  bar: number;
  system: number;
  position: number;
  /** Pixels of the picture. */
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface PageReading {
  page: PageText;
  problems: BarProblem[];
  boxes: BarBox[];
}

export interface ReadOptions {
  title?: string;
  keySignature?: number;
  timeSignature?: TimeSignature;
  /** Where key or time change on this page, when that is known already. */
  changes?: PageTextChange[];
  layout?: DetectLayout;
  /** The voice of a one-voice page (layout `melody`); soprano when left out. */
  single?: ChoirVoice;
  /** The clefs the page prints, where they are known. */
  clefs?: Partial<Record<ChoirVoice, Clef>>;
}

/** For each staff found on the page: the bar of the page it starts with (0-based). */
export function staffFirstBars(reading: PageReading, layout: DetectLayout, staffs: number): number[] {
  const starts: number[] = [];
  let bar = 0;
  for (const system of reading.page.systems) {
    starts.push(bar);
    bar += Math.max(0, ...system.map(line => line.bars.length));
  }
  return Array.from({ length: staffs }, (_, staff) => starts[Math.floor(staff / staffsPerSystem(layout))] ?? 0);
}

const LETTER: Record<Duration, string> = { '1': 'w', '2': 'h', '4': 'q', '8': 'e', '16': 's' };

export function readDetection(detection: PageDetection, options: ReadOptions = {}): PageReading {
  const layout = options.layout ?? 'satb-2';
  const timeSignature = options.timeSignature === undefined ? [4, 4] as TimeSignature : options.timeSignature;
  // The clef a photographed page most likely prints, which can differ from the app's default
  // (choirVoiceClef): a tenor on a staff of its own is usually written in treble 8vb.
  const plans = detectionToRows(detection, layout, voice => (voice === 'tenor' ? 'treble8' : voice === 'bass' ? 'bass' : 'treble'), options.single)
    .map(plan => ({ ...plan, clef: options.clefs?.[plan.voice] ?? plan.clef }));
  const voices = layoutVoices(layout, options.single);
  const perSystem = voices.length;
  const systems: Array<{ plans: DetectedRowPlan[]; staffs: number[] }> = [];
  let from = 0;
  for (let staff = 0; staff < detection.staffs.length; staff += perSystem) {
    const staffs = Array.from({ length: Math.min(perSystem, detection.staffs.length - staff) }, (_, i) => staff + i);
    const rows = voices.slice(0, staffs.length).flat().length; // voices sharing a staff have a row each
    systems.push({ plans: plans.slice(from, from + rows), staffs });
    from += rows;
  }

  const W = detection.width;
  const page: PageText = {
    title: options.title ?? 'Read page',
    keySignature: options.keySignature ?? 0,
    timeSignature,
    ...(options.changes?.length ? { changes: options.changes } : {}),
    clefs: {},
    systems: [],
    lyrics: {},
  };
  for (const plan of plans) page.clefs[plan.voice] ??= plan.clef;
  const rawBoxes: Array<Omit<BarBox, 'bar'>> = [];

  systems.forEach((system, systemIndex) => {
    const notesOf = (plan: DetectedRowPlan) => plan.marks.filter(mark => !mark.barline).sort((a, b) => a.x - b.x);
    // Bars: the system's barlines (merged), keeping only stretches with notes.
    const xs = system.plans.flatMap(plan => plan.marks.filter(mark => mark.barline).map(mark => mark.x)).sort((a, b) => a - b);
    const bars: number[] = [];
    for (const x of xs) if (!bars.length || x - bars[bars.length - 1] > 0.012) bars.push(x);
    const start = Math.min(...system.plans.map(plan => plan.x));
    const end = Math.max(...system.plans.map(plan => plan.x + plan.width));
    const edges = [start, ...bars.filter(x => x > start + 0.01 && x < end - 0.01), end];
    const segments: Array<[number, number]> = [];
    for (let i = 0; i + 1 < edges.length; i++) {
      const [a, b] = [edges[i], edges[i + 1]];
      if (system.plans.some(plan => notesOf(plan).some(mark => mark.x > a && mark.x < b))) segments.push([a, b]);
    }
    const lines: PageTextVoiceLine[] = system.plans.map(plan => ({
      voice: plan.voice,
      bars: segments.map(([a, b]) => notesOf(plan)
        .filter(mark => mark.x > a && mark.x < b)
        .map(mark => {
          const pitch = staffStepToNote(mark.staffStep, plan.clef);
          return `${pitch.name}${pitch.octave}:${LETTER[mark.duration]}${mark.dotted ? '.' : ''}`;
        })
        .join(' ')),
    }));
    page.systems.push(lines);
    const staffs = system.staffs.map(index => detection.staffs[index]);
    const top = Math.min(...staffs.map(staff => Math.min(...staff.tops.map(point => point.y)))) - 3.5 * staffs[0].spacing;
    const bottom = Math.max(...staffs.map(staff => Math.max(...staff.tops.map(point => point.y)) + 4 * staff.spacing)) + 3.5 * staffs[0].spacing;
    segments.forEach(([a, b], position) => rawBoxes.push({
      system: systemIndex + 1,
      position: position + 1,
      left: Math.max(0, a * W - staffs[0].spacing),
      right: Math.min(W, b * W + staffs[0].spacing),
      top: Math.max(0, top),
      bottom: Math.min(detection.height, bottom),
    }));
  });

  // A short first bar in every voice: the page starts with a pickup.
  const full = getMeasureCapacity(timeSignature);
  const firstBeats = (page.systems[0] ?? []).map(line => beatsOf(line.bars[0] ?? ''));
  const longest = Math.max(0, ...firstBeats);
  if (timeSignature && firstBeats.length && longest > 0 && longest < full && firstBeats.every(beats => beats <= longest)) page.pickup = longest;

  const boxes = rawBoxes.map((box, index) => ({ ...box, bar: page.pickup ? index : index + 1 }));
  return { page, problems: checkPage(page), boxes };
}

function beatsOf(bar: string): number {
  return bar.split(/\s+/).filter(Boolean).reduce((sum, token) => {
    const [, length = 'q'] = token.split(':');
    const duration = ({ w: '1', h: '2', q: '4', e: '8', s: '16' } as Record<string, Duration>)[length.replace('.', '')] ?? '4';
    return sum + noteDurationBeats({ duration, dotted: length.endsWith('.') });
  }, 0);
}

export type { ChoirVoice };

/**
 * Bars where a second reading (Auto-detect) does not confirm the main one (homr): a pitch
 * the main reading has in a bar that the second sees nowhere on that staff in that bar.
 * Extra marks in the second reading are ignored (stray dots, flags), as is rhythm.
 * Systems whose bar counts differ are skipped. `staffs`: the voices on each staff (layoutVoices).
 */
export function compareReadings(main: PageText, other: PageText, label = 'the second reading', staffs = layoutVoices('satb-2')): BarProblem[] {
  const problems: BarProblem[] = [];
  let bar = main.pickup ? 0 : 1;
  main.systems.forEach((system, systemIndex) => {
    const otherSystem = other.systems[systemIndex] ?? [];
    const count = Math.max(0, ...system.map(line => line.bars.length));
    const otherCount = Math.max(0, ...otherSystem.map(line => line.bars.length));
    if (otherCount === count) {
      for (let position = 0; position < count; position++) {
        for (const staff of staffs) {
          const seen = new Set(otherSystem.filter(line => staff.includes(line.voice)).flatMap(line => pitches(line.bars[position] ?? '')).map(plain));
          const lines = system.filter(line => staff.includes(line.voice));
          const missing = [...new Set(lines.flatMap(line => pitches(line.bars[position] ?? '')))].filter(pitch => !seen.has(plain(pitch)));
          if (missing.length) problems.push({ bar: bar + position, system: systemIndex + 1, position: position + 1, voice: lines[0]?.voice, message: `${label} does not see ${missing.join(' ')} here` });
        }
      }
    }
    bar += count;
  });
  return problems;
}

/** The line or space a pitch stands on: Auto-detect does not see accidentals. */
const plain = (pitch: string): string => pitch.replace(/[#bn]+(?=-?\d)/, '');

/** The pitches of a bar, as written, without lengths or rests. */
function pitches(bar: string): string[] {
  return bar.split(/\s+/).filter(token => token && !/^r(:|$)/i.test(token)).flatMap(token => token.split(':')[0].split('+'));
}
