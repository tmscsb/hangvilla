/**
 * Page layout: how a score sits on paper (paper, margins, sizes, gaps).
 *
 * The screen, the PDF and the printer all engrave the same page: a sheet of paper at a
 * fixed width in pixels, with the engraving rules worked out here. The screen then only
 * magnifies that page, so line and page breaks are the same everywhere.
 */
export type PaperSize = 'a4' | 'letter';

export interface PageLayout {
  paper: PaperSize;
  /** White edge on all four sides, in millimetres. */
  margin: number;
  /** Size of everything on the page (notes, and with them words and gaps), in percent. */
  size: number;
  /** Size of the words (lyrics, title, voice names) next to the notes, in percent. */
  text: number;
  /** Space between the title and the first line of music, in percent. */
  titleGap: number;
  /** Space between one line of music and the next, in percent. */
  lineGap: number;
  /** Space between the staves of a line, in percent. */
  staffGap: number;
}

export const DEFAULT_PAGE_LAYOUT: PageLayout = { paper: 'a4', margin: 10, size: 100, text: 100, titleGap: 100, lineGap: 100, staffGap: 100 };

export type PageMeasure = Exclude<keyof PageLayout, 'paper'>;

export const PAGE_LIMITS: Record<PageMeasure, { min: number; max: number; step: number }> = {
  margin: { min: 5, max: 30, step: 1 },
  size: { min: 50, max: 180, step: 5 },
  text: { min: 60, max: 180, step: 5 },
  titleGap: { min: 0, max: 300, step: 10 },
  lineGap: { min: 20, max: 300, step: 10 },
  staffGap: { min: 50, max: 250, step: 10 },
};

export const PAGE_MEASURES = Object.keys(PAGE_LIMITS) as PageMeasure[];

export const PAGE_DIMS_MM: Record<PaperSize, [width: number, height: number]> = {
  a4: [210, 297],
  letter: [215.9, 279.4],
};

/** The engraved page is an A4 sheet 1000 px wide (Letter at the same scale). */
const PX_PER_MM = 1000 / PAGE_DIMS_MM.a4[0];
/** OSMD zoom at size 100%: a staff about 6.7 mm high, as in hymn books. */
const ZOOM_AT_FULL_SIZE = 0.8;
/** OSMD measures in staff-line spaces, drawn 10 px wide at zoom 1. */
const PX_PER_UNIT = 10;

/** Any stored or received value as a usable layout: missing or odd values become the default. */
export function normalizePageLayout(value: unknown): PageLayout {
  const record = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
  const layout: PageLayout = { ...DEFAULT_PAGE_LAYOUT, paper: record.paper === 'letter' ? 'letter' : 'a4' };
  for (const key of PAGE_MEASURES) {
    const number = record[key];
    if (typeof number !== 'number' || !Number.isFinite(number)) continue;
    layout[key] = Math.round(Math.max(PAGE_LIMITS[key].min, Math.min(PAGE_LIMITS[key].max, number)));
  }
  return layout;
}

export function isDefaultPageLayout(layout: PageLayout): boolean {
  return layout.paper === DEFAULT_PAGE_LAYOUT.paper && PAGE_MEASURES.every(key => layout[key] === DEFAULT_PAGE_LAYOUT[key]);
}

/** Width of the engraved page in pixels, before any magnifying. */
export function pageWidthPx(paper: PaperSize): number {
  return Math.round(PAGE_DIMS_MM[paper][0] * PX_PER_MM);
}

export function pageZoom(layout: PageLayout): number {
  return ZOOM_AT_FULL_SIZE * layout.size / 100;
}

/** Word sizes and gaps as OSMD engraving rules (its defaults at 100%); they hold on any width. */
export function spacingRules(layout: PageLayout): Record<string, number> {
  const text = layout.text / 100;
  const line = layout.lineGap / 100;
  const staff = layout.staffGap / 100;
  return {
    LyricsHeight: 2 * text,
    InstrumentLabelTextHeight: 2 * text,
    SheetTitleHeight: 4 * text,
    SheetComposerHeight: 2 * text,
    SheetAuthorHeight: 2 * text,
    MinimumDistanceBetweenSystems: 7 * line,
    MinSkyBottomDistBetweenSystems: 5 * line,
    MinimumStaffLineDistance: 4 * staff,
    MinSkyBottomDistBetweenStaves: Math.max(0.2, 1 + 4 * (staff - 1)),
  };
}

/** Every engraving rule of a page: margins and the place of the title, and the spacing. */
export function pageRules(layout: PageLayout): Record<string, number> {
  const spacing = spacingRules(layout);
  const margin = layout.margin * PX_PER_MM / (PX_PER_UNIT * pageZoom(layout));
  // Room above a page's first staff for bar numbers and high notes.
  const headroom = 2;
  const titleGap = 6 * layout.titleGap / 100;
  const top = margin + headroom;
  return {
    ...spacing,
    PageLeftMargin: margin,
    PageRightMargin: margin,
    PageBottomMargin: margin,
    PageTopMargin: top,
    // OSMD puts the title at TitleTopDistance from the paper's edge, but the first staff at
    // PageTopMargin + TitleTopDistance + title + TitleBottomDistance: take the margin back out.
    TitleTopDistance: margin,
    TitleBottomDistance: titleGap - top,
  };
}
