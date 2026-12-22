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

test('the gap under the title is adjustable', () => {
  const gap = (titleGap: number) => {
    const rules = pageRules(layout({ titleGap }));
    return rules.PageTopMargin + rules.TitleBottomDistance;
  };
  expect([0, 50, 100, 300].map(gap).map(Math.round)).toEqual([0, 3, 6, 18]);
});

describe('page layout of a score', () => {
  test('odd values become usable ones', () => {
    expect(normalizePageLayout(undefined)).toEqual(DEFAULT_PAGE_LAYOUT);
    expect(normalizePageLayout({ paper: 'a0', margin: 500, size: 'big', text: NaN, lineGap: 1 })).toEqual(layout({ margin: 30, lineGap: 20 }));
  });

  test('is saved with the score once chosen, the usual one too', () => {
    const page = layout({ margin: 18, text: 120 });
    expect(normalizeSheet({ ...createNewSheet('T'), page }).page).toEqual(page);
    expect(normalizeSheet({ ...createNewSheet('T'), page: DEFAULT_PAGE_LAYOUT }).page).toEqual(DEFAULT_PAGE_LAYOUT);
    expect('page' in normalizeSheet(createNewSheet('T'))).toBe(false);
  });

  test('a link made before the title gap existed opens with the usual one', () => {
    const page = layout({ margin: 22, staffGap: 50 });
    const bytes = Buffer.from(encodeSheet({ ...createNewSheet('T'), page }), 'base64url');
    const older = bytes.subarray(0, -1).toString('base64url'); // the title gap is the last byte
    expect(decodeSheet(older)?.page).toEqual(page);
  });

  for (const [name, code] of Object.entries(SONGS)) {
    test(`${name}: goes along in a share link, which still finds the same song`, () => {
      const song = decodeSheet(code) as Sheet;
      expect(song.page).toBeUndefined();
      const page = layout({ paper: 'letter', margin: 22, size: 85, text: 130, titleGap: 0, lineGap: 300, staffGap: 50 });
      const shared = decodeSheet(encodeSheet({ ...song, page })) as Sheet;
      expect(shared.page).toEqual(page);
      expect(shared.staves.map(staff => staff.measures.length)).toEqual(song.staves.map(staff => staff.measures.length));
      expect(findLinkedSheet([song], shared)).toBe(song);
      // Hiding a part or a verse while reading keeps the page as it is.
      expect(sheetWithoutVerses(sheetWithoutParts(shared, [partKey(scoreParts(shared)[0])]), [1]).page).toEqual(page);
    });
  }
});
