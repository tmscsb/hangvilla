// Notehead extraction from model output.
// Port of oemer/notehead_extraction.py to TypeScript.
import type { ExtractedStaff, NoteHead, NoteGroup } from './types';
import { NoteType } from './types';
import { connectedComponents } from './preprocess';
import { nearestStaffStep, staffStepYAt, staffLineYAt } from './staffline';

export function extractNoteheads(
  noteheadPred: Uint8Array,
  staff: ExtractedStaff,
  width: number,
  height: number,
): NoteHead[] {
  const spacing = staff.unitSize;
  // Search full image width — vertical bounds restrict to this staff's region.
  const x1 = 0;
  const x2 = width - 1;
  const y1 = Math.max(0, Math.round(staff.yUpper - spacing * 3));
  const y2 = Math.min(height - 1, Math.round(staff.yLower + spacing * 3));

  // Lighter morphological cleanup — only close small gaps, don't erode.
  const cleaned = morphClose(noteheadPred, width, height, 3, 3);

  const components = connectedComponents(cleaned, width, height, x1, y1, x2, y2);
  const notes: NoteHead[] = [];
  let id = 0;

  // Minimum area: ~25% of a typical notehead area (roughly spacing * 1.4 wide, spacing * 1.0 tall)
  const typicalArea = spacing * 1.4 * spacing * 1.0;
  const minArea = typicalArea * 0.2;
  const maxArea = typicalArea * 4;

  for (const c of components) {
    if (c.area < minArea) continue;
    if (c.w > spacing * 8 || c.h > spacing * 6) continue;
    if (c.w < spacing * 0.5 || c.h < spacing * 0.3) continue;
    if (c.area > maxArea) continue;

    const { step } = nearestStaffStep(staff, c.cx, c.cy);
    const noteY = staffStepYAt(staff, step, c.cx);

    // Crop region for hollow/filled analysis
    const region = cropRegion(cleaned, width, height, c.x, c.y, c.w, c.h);

    // Density of entire region
    const density = region.reduce((s, v) => s + (v ? 1 : 0), 0) / region.length;

    // Check if hollow: edge ring has more ink than center core
    const coreDensity = getCoreDensity(region, c.w, c.h, 0.35);
    const ringDensity = getRingDensity(region, c.w, c.h, 0.35, 0.9);
    const isHollow = ringDensity > coreDensity * 1.3 && coreDensity < 0.45;

    // Detect stem on BOTH sides of the notehead
    const hasStem = detectStemBidirectional(noteheadPred, width, height, c.cx, c.cy, spacing, c.w);

    let label: NoteType | null = null;
    if (isHollow) {
      label = hasStem ? NoteType.HALF : NoteType.WHOLE;
    } else if (hasStem) {
      label = NoteType.QUARTER;
    } else {
      // Filled, no stem could be a quarter with hidden stem
      label = NoteType.QUARTER;
    }

    notes.push({
      id: id++,
      bbox: [c.x, c.y, c.x + c.w - 1, c.y + c.h - 1],
      centerX: c.cx,
      centerY: noteY,
      track: staff.track,
      group: staff.group,
      staffLinePos: step,
      label,
      stemUp: null,
      hasStem,
      hasDot: false,
      sfn: null,
      invalid: false,
      forceLabel: null,
    });
  }

  return notes;
}

export function groupNoteheads(
  notes: NoteHead[],
  staff: ExtractedStaff,
): NoteGroup[] {
  const spacing = staff.unitSize;
  const groups: NoteGroup[] = [];
  const assigned = new Set<number>();
  let gid = 0;

  const sorted = [...notes].sort((a, b) => a.centerX - b.centerX);

  for (let i = 0; i < sorted.length; i++) {
    if (assigned.has(sorted[i].id)) continue;

    const group: NoteHead[] = [sorted[i]];
    assigned.add(sorted[i].id);

    // Notes at same onset within 1.5x spacing
    const onsetTol = spacing * 1.5;
    for (let j = i + 1; j < sorted.length; j++) {
      if (assigned.has(sorted[j].id)) continue;
      if (Math.abs(sorted[j].centerX - sorted[i].centerX) <= onsetTol) {
        group.push(sorted[j]);
        assigned.add(sorted[j].id);
      } else if (sorted[j].centerX - sorted[i].centerX > onsetTol) {
        break;
      }
    }

    const xs = group.map((n) => n.centerX);
    const ys = group.map((n) => n.centerY);
    const bbox: [number, number, number, number] = [
      Math.min(...xs) - spacing * 0.5,
      Math.min(...ys) - spacing * 0.5,
      Math.max(...xs) + spacing * 0.5,
      Math.max(...ys) + spacing * 0.5,
    ];

    let stemUp: boolean | null = null;
    let hasStem = group.some((n) => n.hasStem);
    if (hasStem && group.length > 0) {
      const middleY = staffLineYAt(staff, 2, group[0].centerX);
      const aboveMiddle = group.filter((n) => n.centerY < middleY).length;
      stemUp = aboveMiddle > group.length / 2;
    }

    const allSameType = new Set(group.map((n) => n.label)).size <= 1;

    groups.push({
      id: gid++,
      bbox,
      noteIds: group.map((n) => n.id),
      stemUp,
      hasStem,
      topNoteIds: [],
      bottomNoteIds: [],
      allSameType,
    });
  }

  return groups;
}

// ---- Morphology ----

function morphClose(
  mask: Uint8Array,
  width: number,
  height: number,
  kernelW: number,
  kernelH: number,
): Uint8Array {
  const dilated = dilate(mask, width, height, kernelW, kernelH);
  return erode(dilated, width, height, kernelW, kernelH);
}

function erode(
  mask: Uint8Array,
  width: number,
  height: number,
  kw: number,
  kh: number,
): Uint8Array {
  const out = new Uint8Array(mask.length);
  const hw = Math.floor(kw / 2);
  const hh = Math.floor(kh / 2);
  for (let y = hh; y < height - hh; y++) {
    for (let x = hw; x < width - hw; x++) {
      let all = true;
      for (let ky = -hh; ky <= hh && all; ky++) {
        for (let kx = -hw; kx <= hw && all; kx++) {
          if (!mask[(y + ky) * width + (x + kx)]) all = false;
        }
      }
      out[y * width + x] = all ? 1 : 0;
    }
  }
  return out;
}

function dilate(
  mask: Uint8Array,
  width: number,
  height: number,
  kw: number,
  kh: number,
): Uint8Array {
  const out = new Uint8Array(mask.length);
  const hw = Math.floor(kw / 2);
  const hh = Math.floor(kh / 2);
  for (let y = hh; y < height - hh; y++) {
    for (let x = hw; x < width - hw; x++) {
      let any = false;
      for (let ky = -hh; ky <= hh && !any; ky++) {
        for (let kx = -hw; kx <= hw && !any; kx++) {
          if (mask[(y + ky) * width + (x + kx)]) any = true;
        }
      }
      out[y * width + x] = any ? 1 : 0;
    }
  }
  return out;
}

// ---- Region analysis ----

function cropRegion(
  mask: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  w: number,
  h: number,
): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let dy = 0; dy < h; dy++) {
    for (let dx = 0; dx < w; dx++) {
      const px = x + dx;
      const py = y + dy;
      if (px >= 0 && px < width && py >= 0 && py < height) {
        out[dy * w + dx] = mask[py * width + px] ?? 0;
      }
    }
  }
  return out;
}

function getCoreDensity(
  region: Uint8Array,
  w: number,
  h: number,
  ratio: number,
): number {
  const cx = w / 2, cy = h / 2;
  const rx = (w * ratio) / 2, ry = (h * ratio) / 2;
  let ink = 0, total = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = (x - cx) / Math.max(1, rx);
      const ny = (y - cy) / Math.max(1, ry);
      if (nx * nx + ny * ny <= 1) {
        total++;
        if (region[y * w + x]) ink++;
      }
    }
  }
  return total ? ink / total : 0;
}

function getRingDensity(
  region: Uint8Array,
  w: number,
  h: number,
  innerRatio: number,
  outerRatio: number,
): number {
  const cx = w / 2, cy = h / 2;
  const rx = (w * outerRatio) / 2, ry = (h * outerRatio) / 2;
  const innerNorm = innerRatio / outerRatio;
  let ink = 0, total = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = (x - cx) / Math.max(1, rx);
      const ny = (y - cy) / Math.max(1, ry);
      const d = nx * nx + ny * ny;
      if (d > innerNorm * innerNorm && d <= 1) {
        total++;
        if (region[y * w + x]) ink++;
      }
    }
  }
  return total ? ink / total : 0;
}

// ---- Stem detection (bidirectional) ----

function detectStemBidirectional(
  pred: Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  spacing: number,
  noteW: number,
): boolean {
  // Check stems on both sides of the notehead
  return detectStemSide(pred, width, height, cx + spacing * 0.55, cy, spacing) ||
         detectStemSide(pred, width, height, cx - spacing * 0.55, cy, spacing);
}

function detectStemSide(
  pred: Uint8Array,
  width: number,
  height: number,
  stemX: number,
  cy: number,
  spacing: number,
): boolean {
  const x = Math.min(width - 1, Math.max(0, Math.round(stemX)));
  const minRun = Math.max(3, Math.round(spacing * 1.3));

  let runUp = 0, runDown = 0;
  for (let d = Math.round(spacing * 0.2); d <= Math.round(spacing * 3.5); d++) {
    const yUp = Math.round(cy - d);
    const yDown = Math.round(cy + d);
    if (yUp >= 0 && pred[yUp * width + x]) runUp++;
    else runUp = 0;
    if (yDown < height && pred[yDown * width + x]) runDown++;
    else runDown = 0;
  }
  return runUp >= minRun || runDown >= minRun;
}
