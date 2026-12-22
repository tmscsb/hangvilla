import { describe, expect, test } from 'bun:test';
import { SONGS } from './fixtures/songs';
import { findLinkedSheet } from './interchange';
import { createNewSheet, sheetWithoutVerses, type Sheet } from './music';
import { DEFAULT_PAGE_LAYOUT, PAGE_DIMS_MM, normalizePageLayout, pageRules, pageWidthPx, pageZoom, type PageLayout } from './page-layout';
import { partKey, scoreParts, sheetWithoutParts } from './parts';
import { normalizeSheet } from './score';
import { decodeSheet, encodeSheet } from './sheet-url';

const layout = (patch: Partial<PageLayout> = {}): PageLayout => ({ ...DEFAULT_PAGE_LAYOUT, ...patch });

describe('page rules', () => {
  test('the margin is the asked millimetres, whatever the size and the paper', () => {
    for (const paper of ['a4', 'letter'] as const) {
      for (const size of [50, 100, 180]) {
        for (const margin of [5, 10, 30]) {
          const page = layout({ paper, size, margin });
          const mmPerPx = PAGE_DIMS_MM[paper][0] / pageWidthPx(paper);
          const px = pageRules(page).PageLeftMargin * 10 * pageZoom(page);
          expect(px * mmPerPx).toBeCloseTo(margin, 1);
        }
      }
    }
  });

  test('the title starts at the margin and the first staff stays the same distance under it', () => {
    for (const margin of [5, 30]) {
      const rules = pageRules(layout({ margin }));
      expect(rules.TitleTopDistance).toBeCloseTo(rules.PageLeftMargin);
      // Where OSMD puts the first staff of page 1, less the bottom of the title.
      const firstStaff = rules.PageTopMargin + rules.TitleTopDistance + rules.SheetTitleHeight + rules.TitleBottomDistance;
      expect(firstStaff - (rules.TitleTopDistance + rules.SheetTitleHeight)).toBeCloseTo(6);
    }
  });
});

describe('page layout of a score', () => {
  test('odd values become usable ones', () => {
    expect(normalizePageLayout(undefined)).toEqual(DEFAULT_PAGE_LAYOUT);
    expect(normalizePageLayout({ paper: 'a0', margin: 500, size: 'big', text: NaN, lineGap: 1 })).toEqual(layout({ margin: 30, lineGap: 20 }));
  });

  test('is saved with the score, and only when it is not the usual one', () => {
    const page = layout({ margin: 18, text: 120 });
    expect(normalizeSheet({ ...createNewSheet('T'), page }).page).toEqual(page);
    expect('page' in normalizeSheet({ ...createNewSheet('T'), page: DEFAULT_PAGE_LAYOUT })).toBe(false);
  });

  for (const [name, code] of Object.entries(SONGS)) {
    test(`${name}: goes along in a share link, which still finds the same song`, () => {
      const song = decodeSheet(code) as Sheet;
      expect(song.page).toBeUndefined();
      const page = layout({ paper: 'letter', margin: 22, size: 85, text: 130, lineGap: 300, staffGap: 50 });
      const shared = decodeSheet(encodeSheet({ ...song, page })) as Sheet;
      expect(shared.page).toEqual(page);
      expect(shared.staves.map(staff => staff.measures.length)).toEqual(song.staves.map(staff => staff.measures.length));
      expect(findLinkedSheet([song], shared)).toBe(song);
      // Hiding a part or a verse while reading keeps the page as it is.
      expect(sheetWithoutVerses(sheetWithoutParts(shared, [partKey(scoreParts(shared)[0])]), [1]).page).toEqual(page);
    });
  }
});
