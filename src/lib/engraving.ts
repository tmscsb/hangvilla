/**
 * Engraving: from a score to drawn music and back.
 *
 * This module owns everything between the score model and the pixels:
 * - the OSMD configuration for each place the score is drawn (a sheet of paper, on
 *   screen and in print; the width of the screen; the tracer preview), so beaming and
 *   layout rules match everywhere;
 * - drawing a score (MusicXML generation + OSMD render);
 * - turning the drawn SVG into a plain **layout**: measure boxes, note boxes
 *   keyed by note id, and the staff-position ↔ pitch mapping (in the clef that
 *   was actually drawn);
 * - pure queries over a layout (hit-testing, caret position, ghost-note pitch).
 *
 * The ordering contract between the MusicXML writer and the drawn SVG (events
 * appear voice 1 then voice 2, padding rests included; chord heads lowest
 * first) is private to this module and pinned by its tests.
 */
import { ABOVE_LINE, buildScoreMusicXml, type MusicXmlOptions, type RenderedGroup } from './musicxml';
import { keyAt, midiToNoteInKey, notePitchLabel, noteToMidiInKey, staffStepToNote, type NoteName, type Sheet } from './music';
import { pageRules, pageZoom, type PageLayout, type PaperSize } from './page-layout';
import { drawnClef, type Voice } from './parts';

// ─────────────────────────────────────────────── OSMD profiles

/** `page`: a sheet of paper (on screen, PDF, print). `screen`: music that fills the width. `preview`: one traced staff. */
export type EngravingProfile = 'page' | 'screen' | 'preview';

export interface ProfileOptions {
  /** Page only: the paper; omitted means one endless page. */
  paper?: PaperSize;
}

const BASE_OPTIONS = {
  autoResize: false,
  backend: 'svg',
  autoBeam: false, // beams are written into the MusicXML (see notation.ts)
  drawSubtitle: false,
  drawLyricist: false,
  drawMeasureNumbers: true,
} as const;

/** The OSMD constructor options and engraving rules for a profile. */
export function profileSettings(profile: EngravingProfile, extra: ProfileOptions = {}): {
  options: Record<string, unknown>;
  rules: Record<string, number | boolean>;
} {
  const common = { RenderSingleHorizontalStaffline: false };
  if (profile === 'page') {
    return {
      options: {
        ...BASE_OPTIONS,
        drawTitle: true,
        drawComposer: true, // only when the score names one
        drawLyricist: true,
        drawCredits: true,
        drawPartNames: true,
        drawPartAbbreviations: true,
        pageFormat: extra.paper ? (extra.paper === 'letter' ? 'Letter_P' : 'A4_P') : 'Endless',
        pageBackgroundColor: 'transparent', // the paper is coloured by whoever shows it
        disableCursor: true,
        newSystemFromXML: false,
      },
      rules: { ...common },
    };
  }
  const screen = profile === 'screen';
  return {
    options: {
      ...BASE_OPTIONS,
      drawTitle: false,
      drawComposer: false,
      drawCredits: false,
      drawPartNames: screen,
      drawPartAbbreviations: screen,
      pageFormat: 'Endless',
      pageBackgroundColor: 'transparent',
      followCursor: false,
      disableCursor: true,
    },
    rules: {
      ...common,
      StretchLastSystemLine: false,
      PageLeftMargin: screen ? 2 : 1,
      PageRightMargin: screen ? 2 : 1,
      PageTopMargin: screen ? 2 : 1,
      ...(screen ? { MeasureNumberLabelOffset: 3 } : {}),
    },
  };
}

/** An OSMD instance configured for a profile. */
export interface ScoreDisplay {
  /** Draw a score; returns the order in which events were written, for layout reading. */
  draw(sheet: Sheet, options?: MusicXmlOptions & { zoom?: number; rules?: Record<string, number> }): Promise<RenderedGroup[][][]>;
  /** The underlying OSMD object (for reading graphic positions). */
  readonly osmd: any;
}

export async function createScoreDisplay(host: HTMLElement, profile: EngravingProfile, extra: ProfileOptions = {}): Promise<ScoreDisplay> {
  const { OpenSheetMusicDisplay } = await import('opensheetmusicdisplay');
  const { options, rules } = profileSettings(profile, extra);
  const osmd: any = new OpenSheetMusicDisplay(host, options as any);
  Object.assign(osmd.EngravingRules, rules);
  let version = 0;
  return {
    osmd,
    async draw(sheet, drawOptions = {}) {
      const current = ++version;
      const { zoom, rules: drawRules, ...xmlOptions } = drawOptions;
      // No voice names: OSMD would print a placeholder ("Instr. P1") for an empty name, so switch the names off.
      const hideNames = xmlOptions.partNames === 'none';
      osmd.setOptions({
        drawPartNames: hideNames ? false : options.drawPartNames,
        drawPartAbbreviations: hideNames ? false : options.drawPartAbbreviations,
      });
      const data = buildScoreMusicXml(sheet, { ...xmlOptions, forDrawing: true });
      // Before load: OSMD measures the words while loading.
      if (drawRules) Object.assign(osmd.EngravingRules, drawRules);
      osmd.EngravingRules.MetronomeMarkXShift = opensWithWords(sheet) ? METRONOME_SHIFT_BESIDE_WORDS : METRONOME_SHIFT;
      try {
        await osmd.load(data.xml);
      } catch (error) {
        // OSMD rejects a load that a newer one overtook.
        throw current !== version ? new SupersededDraw() : error;
      }
      if (current !== version) throw new SupersededDraw();
      if (zoom !== undefined) osmd.Zoom = zoom;
      placeLyricLines(osmd);
      osmd.render();
      return data.groups;
    },
  };
}

/** How far left of the first note the tempo is printed, in staff spaces (OSMD's own value, and one that leaves room for words). */
const METRONOME_SHIFT = -6;
const METRONOME_SHIFT_BESIDE_WORDS = -7.5;

/** Words such as "Lassan" over the first note, next to the tempo. */
function opensWithWords(sheet: Sheet): boolean {
  return Boolean(sheet.staves[0]?.measures[0]?.notes[0]?.text);
}

/**
 * OSMD prints every lyric line below its staff. Take the lines numbered "above-…" out of
 * its way while it places the others, and set them above the staff, clear of whatever is
 * drawn there. Hyphens follow their syllables. The calculator is new after every load.
 */
function placeLyricLines(osmd: any): void {
  const calculator = osmd.GraphicSheet?.GetCalculator;
  if (!calculator) return;
  const rules = osmd.EngravingRules;
  const placeBelow = calculator.calculateSingleStaffLineLyricsPosition.bind(calculator);
  const isAbove = (entry: any): boolean => entry.LyricsEntry.VerseNumber.startsWith(ABOVE_LINE);
  calculator.calculateSingleStaffLineLyricsPosition = (staffLine: any, verses: string[]): any[] => {
    const withWords = staffLine.Measures.flatMap((measure: any) => measure.staffEntries).filter((entry: any) => entry.LyricsEntries.length);
    const lifted: Array<{ staffEntry: any; all: any[]; above: any[] }> = [];
    for (const staffEntry of withWords) {
      const all = [...staffEntry.LyricsEntries];
      const above = all.filter(isAbove);
      if (!above.length) continue;
      lifted.push({ staffEntry, all, above });
      staffEntry.LyricsEntries.splice(0, all.length, ...all.filter(entry => !isAbove(entry)));
    }
    const skyline = staffLine.SkyBottomLineCalculator;
    // OSMD draws a word one unit left of where it looks for room: a stem there would cross the word.
    const lowestDrawn = skyline.getBottomLineMaxInRange;
    skyline.getBottomLineMaxInRange = (left: number, right: number) => lowestDrawn.call(skyline, Math.max(0, left - 1), right);
    placeBelow(staffLine, verses.filter(verse => !verse.startsWith(ABOVE_LINE)));
    delete skyline.getBottomLineMaxInRange;
    if (!lifted.length) return withWords;

    const lineHeight = rules.LyricsHeight + rules.VerticalBetweenLyricsDistance;
    let top = 0; // the top staff line
    let from = Infinity;
    let to = 0;
    for (const { staffEntry, above } of lifted) {
      const x = staffEntry.parentMeasure.PositionAndShape.RelativePosition.x + staffEntry.PositionAndShape.RelativePosition.x;
      for (const { GraphicalLabel: label } of above) {
        const shape = label.PositionAndShape;
        const left = Math.max(0, x + shape.RelativePosition.x + shape.BorderMarginLeft);
        const right = Math.min(staffLine.PositionAndShape.Size.width, x + shape.RelativePosition.x + shape.BorderMarginRight);
        top = Math.min(top, skyline.getSkyLineMinInRange(left, right));
        from = Math.min(from, left);
        to = Math.max(to, right);
      }
    }
    // Verse 1 on top, the last verse next to the staff.
    const lines = verses.filter(verse => verse.startsWith(ABOVE_LINE)).sort((a, b) => verseOf(a) - verseOf(b));
    const lowest = top - rules.LyricsYMarginToBottomLine - rules.VerticalBetweenLyricsDistance;
    for (const { staffEntry, all, above } of lifted) {
      for (const entry of above) {
        entry.GraphicalLabel.PositionAndShape.RelativePosition.y = lowest - lineHeight * (lines.length - 1 - lines.indexOf(entry.LyricsEntry.VerseNumber));
      }
      staffEntry.LyricsEntries.splice(0, staffEntry.LyricsEntries.length, ...all);
    }
    skyline.updateSkyLineInRange(from, to, lowest - lineHeight * (lines.length - 1) - rules.LyricsHeight);
    return withWords;
  };
}

function verseOf(line: string): number {
  return Number(line.slice(ABOVE_LINE.length));
}

/**
 * Engrave a score on paper. The one way pages are made: what is on screen, in the PDF and
 * on the printer comes from here. `host` must be `pageWidthPx(layout.paper)` wide.
 */
export function drawPage(display: ScoreDisplay, sheet: Sheet, layout: PageLayout, options: Pick<MusicXmlOptions, 'title' | 'composer' | 'partNames'> = {}): Promise<RenderedGroup[][][]> {
  return display.draw(sheet, { ...options, zoom: pageZoom(layout), rules: pageRules(layout) });
}

/** Thrown by `draw` when a newer draw started before this one finished. */
export class SupersededDraw extends Error {
  constructor() {
    super('Superseded by a newer draw');
  }
}

// ─────────────────────────────────────────────── layout

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface MeasureGeo {
  staffIndex: number;
  staffId: string;
  measureIndex: number;
  left: number;
  width: number;
  /** y of the top staff line. */
  topLine: number;
  /** Distance between staff lines. */
  spacing: number;
  /** x where the first note can sit (after clef/key/time signature). */
  contentLeft: number;
  hitTop: number;
  hitBottom: number;
}

export interface NoteGeo {
  noteId: string;
  staffIndex: number;
  measureIndex: number;
  voice: Voice;
  isRest: boolean;
  cx: number;
  cy: number;
  box: Box;
  /** What is drawn for the note (heads, stem, flag, dots; a chord's notes share it), when read from a live drawing. */
  els?: Element[];
}

export interface ScoreLayout {
  measures: MeasureGeo[];
  notes: NoteGeo[];
}

export const EMPTY_LAYOUT: ScoreLayout = { measures: [], notes: [] };

/** What is read from the drawn SVG for one measure of one staff (all in wrapper pixels). */
export interface DrawnMeasure {
  staffIndex: number;
  measureIndex: number;
  left: number;
  width: number;
  topLine: number;
  spacing: number;
  /** Width of clef/key/time at the start of the measure. */
  beginWidth: number;
  /** Drawn events in DOM order; `heads` empty for rests. */
  events: Array<{ box: Box; heads: Box[]; els?: Element[] }>;
}

/**
 * Pair drawn events with the score's notes. Events are matched to the written
 * groups by position (voice 1 then voice 2, padding rests included); chord heads
 * are matched lowest-first to note ids, which are written in ascending pitch.
 */
export function buildLayout(drawn: DrawnMeasure[], groups: RenderedGroup[][][], staffIds: string[]): ScoreLayout {
  const measures: MeasureGeo[] = [];
  const notes: NoteGeo[] = [];
  for (const raw of drawn) {
    const staffId = staffIds[raw.staffIndex];
    if (!staffId) continue;
    measures.push({
      staffIndex: raw.staffIndex,
      staffId,
      measureIndex: raw.measureIndex,
      left: raw.left,
      width: raw.width,
      topLine: raw.topLine,
      spacing: raw.spacing,
      contentLeft: raw.left + raw.beginWidth + raw.spacing,
      hitTop: raw.topLine - raw.spacing * 3.5,
      hitBottom: raw.topLine + raw.spacing * 7.5,
    });
    const written = groups[raw.staffIndex]?.[raw.measureIndex] ?? [];
    const count = Math.min(written.length, raw.events.length);
    for (let index = 0; index < count; index++) {
      const group = written[index];
      if (group.padding || !group.noteIds.length) continue;
      const event = raw.events[index];
      const base = { staffIndex: raw.staffIndex, measureIndex: raw.measureIndex, voice: group.voice };
      if (group.isRest) {
        notes.push({ ...base, noteId: group.noteIds[0], isRest: true, ...centre(event.box), box: event.box, els: event.els });
        continue;
      }
      const heads = event.heads.filter(box => box.width > 0).sort((a, b) => b.top - a.top);
      group.noteIds.forEach((noteId, headIndex) => {
        const box = heads[headIndex] ?? heads[heads.length - 1];
        if (box) notes.push({ ...base, noteId, isRest: false, ...centre(box), box, els: event.els });
      });
    }
  }
  // Keep hit regions from overlapping the neighbouring staff.
  for (const geo of measures) {
    const above = measures.find(other => other.measureIndex === geo.measureIndex && other.staffIndex === geo.staffIndex - 1);
    const below = measures.find(other => other.measureIndex === geo.measureIndex && other.staffIndex === geo.staffIndex + 1);
    if (above) geo.hitTop = Math.max(geo.hitTop, (above.topLine + above.spacing * 4 + geo.topLine) / 2);
    if (below) geo.hitBottom = Math.min(geo.hitBottom, (geo.topLine + geo.spacing * 4 + below.topLine) / 2);
  }
  return { measures, notes };
}

function centre(box: Box): { cx: number; cy: number } {
  return { cx: box.left + box.width / 2, cy: box.top + box.height / 2 };
}

/**
 * Read measure and event positions from a drawn score: one SVG per page, in order.
 * `origin` is the top-left of the coordinate space the layout is expressed in; `scale`
 * is how much the drawing is magnified on screen.
 */
export function readDrawnMeasures(display: ScoreDisplay, pages: SVGSVGElement[], origin: { left: number; top: number }, scale = 1): DrawnMeasure[] {
  const osmd = display.osmd;
  if (!osmd?.GraphicSheet || !pages.length) return [];
  // OSMD's positions count from the top of the page a measure is on.
  const pageOrigins = pages.map(svg => {
    const rect = svg.getBoundingClientRect();
    return { x: rect.left - origin.left, y: rect.top - origin.top };
  });
  const unit = 10 * osmd.zoom * scale;
  const list = osmd.GraphicSheet.MeasureList as any[][];
  const rel = (rect: DOMRect): Box => ({ left: rect.left - origin.left, top: rect.top - origin.top, width: rect.width, height: rect.height });

  const drawn: DrawnMeasure[] = [];
  for (let measureIndex = 0; measureIndex < list.length; measureIndex++) {
    const row = list[measureIndex] ?? [];
    for (let staffIndex = 0; staffIndex < row.length; staffIndex++) {
      const gm = row[staffIndex];
      const pos = gm?.PositionAndShape?.AbsolutePosition;
      const size = gm?.PositionAndShape?.Size;
      if (!pos || !size) continue;
      const page = pageOrigins[(gm.ParentMusicSystem?.Parent?.PageNumber ?? 1) - 1] ?? pageOrigins[0];
      const el: SVGGElement | null | undefined = gm.getSVGGElement?.();
      drawn.push({
        staffIndex,
        measureIndex,
        left: page.x + pos.x * unit,
        width: size.width * unit,
        topLine: page.y + pos.y * unit,
        spacing: unit,
        beginWidth: (gm.beginInstructionsWidth ?? 0) * unit,
        events: el
          ? Array.from(el.querySelectorAll('.vf-stavenote')).map(node => {
              // A beamed note's stem is drawn with the beam, outside the note's own group.
              const stem = node.id ? el.querySelector(`[id="${node.id}-stem"]`) : null;
              return {
                box: rel(node.getBoundingClientRect()),
                heads: Array.from(node.querySelectorAll('.vf-notehead')).map(head => rel(head.getBoundingClientRect())),
                els: stem && !node.contains(stem) ? [node, stem] : [node],
              };
            })
          : [],
      });
    }
  }
  return drawn;
}

// ─────────────────────────────────────────────── queries

/** Staff position (0 = bottom line, 2 = next line up, …) at a y coordinate. */
export function stepAt(geo: MeasureGeo, y: number): number {
  const bottom = geo.topLine + geo.spacing * 4;
  return Math.max(-10, Math.min(18, Math.round((bottom - y) / (geo.spacing / 2))));
}

export function yForStep(geo: MeasureGeo, step: number): number {
  return geo.topLine + geo.spacing * 4 - step * (geo.spacing / 2);
}

/** Ledger-line y positions needed to draw a note at a staff step. */
export function ledgerYs(geo: MeasureGeo, step: number): number[] {
  const ys: number[] = [];
  for (let s = 10; s <= step; s += 2) ys.push(yForStep(geo, s));
  for (let s = -2; s >= step; s -= 2) ys.push(yForStep(geo, s));
  return ys;
}

/** The pitch drawn at a staff step of a measure (in the staff's drawn clef and the key). */
export function pitchAtStep(sheet: Sheet, geo: MeasureGeo, step: number): { name: NoteName; octave: number; midi: number } {
  const staff = sheet.staves[geo.staffIndex];
  const pitch = staffStepToNote(step, staff ? drawnClef(staff) : 'treble');
  return { ...pitch, midi: noteToMidiInKey(pitch.name, '', pitch.octave, keyAt(sheet, geo.measureIndex)) };
}

export function pitchAt(sheet: Sheet, geo: MeasureGeo, y: number): { midi: number; step: number; label: string } {
  const step = stepAt(geo, y);
  const { midi } = pitchAtStep(sheet, geo, step);
  const spelled = midiToNoteInKey(midi, keyAt(sheet, geo.measureIndex));
  return { midi, step, label: notePitchLabel({ noteName: spelled.name, accidental: spelled.accidental, octave: spelled.octave }) };
}

export function measureGeo(layout: ScoreLayout, staffIndex: number, measureIndex: number): MeasureGeo | null {
  return layout.measures.find(m => m.staffIndex === staffIndex && m.measureIndex === measureIndex) ?? null;
}

/** The measure under a point (closest staff centre wins where hit regions touch). */
export function measureAt(layout: ScoreLayout, x: number, y: number): MeasureGeo | null {
  let best: MeasureGeo | null = null;
  for (const geo of layout.measures) {
    if (x < geo.left || x > geo.left + geo.width || y < geo.hitTop || y > geo.hitBottom) continue;
    if (!best || Math.abs(y - (geo.topLine + geo.spacing * 2)) < Math.abs(y - (best.topLine + best.spacing * 2))) best = geo;
  }
  return best;
}

/**
 * The bar a finger means: also between the staves, on the words, in the left margin and beyond
 * the last bar of a line. The nearest staff counts, up to `reach` staff spaces above or below it.
 */
export function barNear(layout: ScoreLayout, x: number, y: number, reach: number): MeasureGeo | null {
  let best: MeasureGeo | null = null;
  let bestDistance = Infinity;
  for (const geo of layout.measures) {
    const dy = Math.max(geo.topLine - y, 0, y - (geo.topLine + geo.spacing * 4));
    if (dy > geo.spacing * reach) continue;
    const dx = Math.max(geo.left - x, 0, x - (geo.left + geo.width));
    // The line first, then the bar in it.
    const distance = dy * 1000 + dx;
    if (distance < bestDistance) {
      best = geo;
      bestDistance = distance;
    }
  }
  return best;
}

/** The note (or rest) nearest to a point within `radius` pixels of its box. */
export function noteAt(layout: ScoreLayout, x: number, y: number, radius: number): NoteGeo | null {
  let best: NoteGeo | null = null;
  let bestDistance = Infinity;
  for (const geo of layout.notes) {
    const dx = Math.max(geo.box.left - x, 0, x - (geo.box.left + geo.box.width));
    const dy = Math.max(geo.box.top - y, 0, y - (geo.box.top + geo.box.height));
    const distance = Math.hypot(dx, dy);
    if (distance <= radius && distance < bestDistance) {
      best = geo;
      bestDistance = distance;
    }
  }
  return best;
}

export function notesById(layout: ScoreLayout, ids: Iterable<string>): NoteGeo[] {
  const wanted = new Set(ids);
  return layout.notes.filter(note => wanted.has(note.noteId));
}

/** Where the input caret is drawn for an insertion point. */
export function caretFor(
  layout: ScoreLayout,
  point: { staffIndex: number; measureIndex: number; afterNoteIds: string[] },
): { x: number; top: number; height: number; geo: MeasureGeo } | null {
  const geo = measureGeo(layout, point.staffIndex, point.measureIndex);
  if (!geo) return null;
  let x = geo.contentLeft;
  const after = notesById(layout, point.afterNoteIds);
  if (after.length) x = Math.max(...after.map(note => note.box.left + note.box.width)) + geo.spacing * 0.9;
  x = Math.min(x, geo.left + geo.width - 3);
  return { x, top: geo.topLine - geo.spacing * 1.5, height: geo.spacing * 7, geo };
}
