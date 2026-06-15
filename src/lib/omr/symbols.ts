// Symbol extraction: clefs, SFNs (sharps/flats/naturals), rests, barlines.
// Port of oemer/symbol_extraction.py to TypeScript.
import type { Barline, ClefSymbol, SfnSymbol, RestSymbol, ExtractedStaff } from './types';
import { connectedComponents } from './preprocess';
import { classifyRegion } from './inference';
import { staffLineYAt } from './staffline';

export function extractSymbols(
  symbolsPred: Uint8Array,
  stemsRestsPred: Uint8Array,
  clefsKeysPred: Uint8Array,
  noteheadPred: Uint8Array,
  staffs: ExtractedStaff[],
  noteGroupMap: Int32Array,
  width: number,
  height: number,
): {
  barlines: Barline[];
  clefs: ClefSymbol[];
  sfns: SfnSymbol[];
  rests: RestSymbol[];
} {
  // Combine all symbol channels
  const combined = new Uint8Array(symbolsPred.length);
  for (let i = 0; i < combined.length; i++) {
    combined[i] = (symbolsPred[i] || stemsRestsPred[i] || clefsKeysPred[i] || noteheadPred[i]) ? 1 : 0;
  }

  // ---- Barlines ----
  const barlines = extractBarlines(combined, stemsRestsPred, noteGroupMap, staffs, width, height);

  // ---- Clefs and SFNs ----
  const { clefs, sfns } = extractClefsAndSfns(clefsKeysPred, staffs, width, height);

  // ---- Rests ----
  const rests = extractRests(stemsRestsPred, noteGroupMap, barlines, staffs, width, height);

  return { barlines, clefs, sfns, rests };
}

function extractBarlines(
  symbols: Uint8Array,
  stemsRests: Uint8Array,
  groupMap: Int32Array,
  staffs: ExtractedStaff[],
  width: number,
  height: number,
): Barline[] {
  const barlines: Barline[] = [];

  for (const staff of staffs) {
    const spacing = staff.unitSize;
    const x1 = Math.max(0, Math.round(staff.xLeft));
    const x2 = Math.min(width - 1, Math.round(staff.xRight));
    const top = staffLineYAt(staff, 0, staff.xCenter) - spacing * 0.5;
    const bottom = staffLineYAt(staff, 4, staff.xCenter) + spacing * 0.5;

    // Scan for vertical lines
    for (let x = x1 + 1; x < x2 - 1; x++) {
      let coverage = 0;
      let total = 0;
      const yTop = Math.max(0, Math.round(top));
      const yBottom = Math.min(height - 1, Math.round(bottom));
      for (let y = yTop; y <= yBottom; y++) {
        total++;
        if (symbols[y * width + x] || stemsRests[y * width + x]) coverage++;
      }
      const ratio = total ? coverage / total : 0;
      if (ratio > 0.5) {
        // Group adjacent columns
        if (barlines.length && Math.abs(x - barlines[barlines.length - 1].xCenter) <= 3) {
          barlines[barlines.length - 1].xCenter = (barlines[barlines.length - 1].xCenter + x) / 2;
        } else {
          barlines.push({
            bbox: [x - 1, yTop, x + 1, yBottom],
            xCenter: x,
            group: staff.group,
          });
        }
      }
    }
  }

  return barlines;
}

function extractClefsAndSfns(
  clefsKeysPred: Uint8Array,
  staffs: ExtractedStaff[],
  width: number,
  height: number,
): { clefs: ClefSymbol[]; sfns: SfnSymbol[] } {
  const clefs: ClefSymbol[] = [];
  const sfns: SfnSymbol[] = [];

  for (const staff of staffs) {
    const spacing = staff.unitSize;
    // Clefs are at the start of the staff
    const searchX1 = Math.max(0, Math.round(staff.xLeft));
    const searchX2 = Math.min(width - 1, Math.round(staff.xLeft + spacing * 9));
    const searchY1 = Math.max(0, Math.round(staff.yUpper - spacing));
    const searchY2 = Math.min(height - 1, Math.round(staff.yLower + spacing));

    const components = connectedComponents(clefsKeysPred, width, height, searchX1, searchY1, searchX2, searchY2);

    for (const c of components) {
      if (c.area < spacing * spacing * 0.5) continue;
      if (c.w < spacing * 0.5 || c.h < spacing * 0.8) continue;

      const w = c.w, h = c.h;
      const areaSizeRatio = (w * h) / (spacing * spacing);

      // Crop and classify
      const region = new Uint8Array(w * h);
      for (let dy = 0; dy < h; dy++) {
        for (let dx = 0; dx < w; dx++) {
          const idx = (c.y + dy) * width + (c.x + dx);
          region[dy * w + dx] = clefsKeysPred[idx] ?? 0;
        }
      }
      const density = region.reduce((s, v) => s + (v ? 1 : 0), 0) / region.length;

      // Clefs are larger with lower density (hollow shapes)
      // SFNs are smaller with higher density (solid symbols)
      if (areaSizeRatio > 3 && density < 0.45) {
        clefs.push({
          bbox: [c.x, c.y, c.x + c.w - 1, c.y + c.h - 1],
          xCenter: c.cx,
          label: staff.track === 0 ? 'gclef' : 'fclef',
          track: staff.track,
          group: staff.group,
        });
      } else if (c.w > spacing * 0.3 && c.h > spacing * 0.5) {
        sfns.push({
          bbox: [c.x, c.y, c.x + c.w - 1, c.y + c.h - 1],
          xCenter: c.cx,
          noteId: null,
          isKey: true, // Will be refined later
          track: staff.track,
          group: staff.group,
          label: density > 0.4 ? 'sharp' : density > 0.25 ? 'natural' : 'flat',
        });
      }
    }
  }

  return { clefs, sfns };
}

function extractRests(
  stemsRestsPred: Uint8Array,
  groupMap: Int32Array,
  barlines: Barline[],
  staffs: ExtractedStaff[],
  width: number,
  height: number,
): RestSymbol[] {
  const rests: RestSymbol[] = [];

  // Remove note group pixels and barline pixels from stems_rests to leave only rests.
  const restMask = new Uint8Array(stemsRestsPred);
  for (let i = 0; i < restMask.length; i++) {
    if (groupMap[i] >= 0) restMask[i] = 0;
  }
  for (const bl of barlines) {
    for (let y = bl.bbox[1]; y <= bl.bbox[3]; y++) {
      for (let x = bl.bbox[0]; x <= bl.bbox[2]; x++) {
        if (y >= 0 && y < height && x >= 0 && x < width) {
          restMask[y * width + x] = 0;
        }
      }
    }
  }

  for (const staff of staffs) {
    const spacing = staff.unitSize;
    const x1 = Math.max(0, Math.round(staff.xLeft + spacing * 3)); // Skip clef area
    const x2 = Math.min(width - 1, Math.round(staff.xRight));
    const y1 = Math.max(0, Math.round(staff.yUpper - spacing));
    const y2 = Math.min(height - 1, Math.round(staff.yLower + spacing));

    const components = connectedComponents(restMask, width, height, x1, y1, x2, y2);

    for (const c of components) {
      if (c.area < spacing * spacing * 0.15) continue;
      if (c.h > spacing * 4 || c.w < spacing * 0.4) continue;

      const aspectRatio = c.h / Math.max(1, c.w);
      let label = 'rest_quarter';

      if (aspectRatio > 2.5) {
        label = 'rest_8th';
      } else if (aspectRatio > 1.8) {
        label = 'rest_quarter';
      } else if (aspectRatio < 0.7) {
        label = 'rest_whole';
      }

      rests.push({
        bbox: [c.x, c.y, c.x + c.w - 1, c.y + c.h - 1],
        xCenter: c.cx,
        label,
        hasDot: null,
        track: staff.track,
        group: staff.group,
      });
    }
  }

  return rests;
}
