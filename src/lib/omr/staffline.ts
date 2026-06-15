// Staffline extraction from model output.
// Port of oemer/staffline_extraction.py to TypeScript.
// Enhanced with per-pixel path tracking for non-straight staff lines.
import type { ExtractedLine, ExtractedStaff } from './types';

export interface StaffPathPoint {
  x: number;
  y: number;
  confidence?: number;
}

export function extractStafflines(
  staffPred: Uint8Array,
  width: number,
  height: number,
  splits: number = 8,
  lineThreshold: number = 0.6,
): ExtractedStaff[] {
  // Find left/right bounds of staff region.
  const accumX = new Float32Array(width);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      accumX[x] += staffPred[y * width + x];
    }
  }
  const meanAccum = accumX.reduce((s, v) => s + v, 0) / width || 1;
  const normAccum = Array.from(accumX, (v) => v / meanAccum);

  let leftBound = 0;
  let rightBound = width - 1;
  const half = Math.floor(width / 2);

  // Scan from center to right
  for (let i = half + 10; i < width; i++) {
    let sum = 0;
    for (let j = i - 10; j < i; j++) sum += normAccum[j] ?? 0;
    if (sum / 10 < 0.08) { rightBound = i; break; }
  }
  // Scan from center to left
  for (let i = half - 10; i >= 0; i--) {
    let sum = 0;
    for (let j = i; j < i + 10; j++) sum += normAccum[j] ?? 0;
    if (sum / 10 < 0.08) { leftBound = i; break; }
  }

  // Clamp bounds to reasonable values
  leftBound = Math.max(0, leftBound);
  rightBound = Math.min(width - 1, rightBound);

  // If bounds are too narrow, use full width
  if ((rightBound - leftBound) < width * 0.25) {
    leftBound = 0;
    rightBound = width - 1;
  }

  const stepSize = Math.round((rightBound - leftBound) / splits);
  let allStaffs: ExtractedStaff[][] = [];

  for (let start = leftBound; start < rightBound; start += stepSize) {
    const end = start + stepSize;
    const xEnd = end + stepSize > rightBound ? rightBound : end;
    const strip = extractStrip(staffPred, width, height, start, xEnd, lineThreshold);
    if (strip) allStaffs.push(strip);
  }

  if (!allStaffs.length) return [];

  const aligned = alignStaffs(allStaffs, width);
  const valid = validateStaffs(aligned);

  // Assign track and group
  let group = 0;
  let track = 0;
  for (let i = 0; i < valid.length; i++) {
    const staffs = valid[i];
    for (const staff of staffs) {
      staff.track = track;
      staff.group = group;
    }
    track++;
    if (track >= 2) { track = 0; group++; }
  }

  return valid.flat().map((s) => expandStaffBounds(s, staffPred, width));
}

function extractStrip(
  pred: Uint8Array,
  width: number,
  height: number,
  xOffset: number,
  xEnd: number,
  lineThreshold: number,
): ExtractedStaff[] | null {
  const count = new Uint16Array(height);
  for (let y = 0; y < height; y++) {
    for (let x = xOffset; x < xEnd; x++) {
      count[y] += pred[y * width + x];
    }
  }

  const mean = count.reduce((s, v) => s + v, 0) / height || 1;
  const std = Math.sqrt(count.reduce((s, v) => s + (v - mean) ** 2, 0) / height) || 1;
  const norm = Array.from(count, (v) => (v - mean) / std);

  const peaks = findPeaks(norm, lineThreshold, 4, 1);
  if (peaks.length < 5) return null;

  const filtered = filterLinePeaks(peaks, norm);
  if (filtered.length < 5) return null;

  const lines = buildLines(pred, width, height, xOffset, xEnd, filtered, norm);
  if (lines.length < 5) return null;

  // Sort lines by yCenter ascending (top to bottom in image coords)
  lines.sort((a, b) => a.yCenter - b.yCenter);

  // Group into 5-line staffs. Instead of strict stepping by 5,
  // we do a sliding window and pick the best 5-line group.
  const staffs: ExtractedStaff[] = [];

  if (lines.length === 5) {
    staffs.push(makeStaff(lines));
  } else {
    // For >5 lines, slide window by 5 to find valid staffs.
    // For each window of 5, check if gaps are reasonably uniform.
    const staffCandidates: Array<{ startIdx: number; score: number; staff: ExtractedStaff }> = [];
    for (let i = 0; i + 4 < lines.length; i++) {
      const fiveLines = lines.slice(i, i + 5);
      const staff = makeStaff(fiveLines);
      // Score based on gap uniformity
      const gaps = [];
      for (let j = 1; j < 5; j++) {
        gaps.push(fiveLines[j].yCenter - fiveLines[j - 1].yCenter);
      }
      const meanGap = gaps.reduce((s, g) => s + g, 0) / gaps.length;
      const gapStd = Math.sqrt(gaps.reduce((s, g) => s + (g - meanGap) ** 2, 0) / gaps.length);
      const score = meanGap / Math.max(1, gapStd); // higher = more uniform
      staffCandidates.push({ startIdx: i, score, staff });
    }
    // Sort by score descending
    staffCandidates.sort((a, b) => b.score - a.score);

    // Take non-overlapping staffs
    const usedLines = new Set<number>();
    for (const cand of staffCandidates) {
      const idxs = Array.from({ length: 5 }, (_, k) => cand.startIdx + k);
      if (idxs.every((idx) => !usedLines.has(idx))) {
        for (const idx of idxs) usedLines.add(idx);
        staffs.push(cand.staff);
      }
    }
  }

  return staffs.length ? staffs : null;
}

function makeStaff(fiveLines: ExtractedLine[]): ExtractedStaff {
  const labeled = fiveLines.map((l, idx) => ({ ...l, label: idx }));
  const yCenters = labeled.map((l) => l.yCenter);
  const gaps = yCenters.slice(1).map((yc, j) => yc - yCenters[j]);
  const unitSize = gaps.reduce((s, g) => s + g, 0) / gaps.length;
  return {
    lines: labeled,
    track: 0,
    group: 0,
    yCenter: yCenters.reduce((s, yc) => s + yc, 0) / 5,
    yUpper: Math.min(...labeled.map((l) => l.yUpper)),
    yLower: Math.max(...labeled.map((l) => l.yLower)),
    xCenter: labeled.reduce((s, l) => s + l.xCenter, 0) / 5,
    // Use pessimistic bounds — strip-local xLeft/xRight will be expanded later
    xLeft: Math.min(...labeled.map((l) => l.xLeft)),
    xRight: Math.max(...labeled.map((l) => l.xRight)),
    unitSize,
    slope: labeled.reduce((s, l) => s + l.slope, 0) / 5,
    isInterp: false,
  };
}

function findPeaks(
  norm: Float64Array | number[],
  threshold: number,
  distance: number,
  prominence: number,
): number[] {
  const peaks: number[] = [];
  for (let i = distance; i < norm.length - distance; i++) {
    if ((norm[i] ?? 0) < threshold) continue;
    let isPeak = true;
    const peakHeight = norm[i] ?? 0;
    for (let j = 1; j <= distance; j++) {
      if ((norm[i - j] ?? 0) > peakHeight || (norm[i + j] ?? 0) > peakHeight) {
        isPeak = false;
        break;
      }
    }
    if (!isPeak) continue;
    let leftMin = Infinity, rightMin = Infinity;
    for (let j = i - distance; j <= i; j++) leftMin = Math.min(leftMin, norm[j] ?? Infinity);
    for (let j = i; j <= i + distance; j++) rightMin = Math.min(rightMin, norm[j] ?? Infinity);
    const prom = peakHeight - Math.max(leftMin, rightMin);
    if (prom >= prominence) peaks.push(i);
  }
  return peaks;
}

function filterLinePeaks(
  peaks: number[],
  norm: Float64Array | number[],
  maxGapRatio = 2.0,
): number[] {
  const valid = peaks.map(() => true);

  // Filter extreme outliers
  for (let i = 0; i < peaks.length; i++) {
    if ((norm[peaks[i]] ?? 0) > 20) valid[i] = false;
  }

  const gaps = peaks.slice(1).map((p, j) => p - peaks[j]);
  const sortedGaps = [...gaps].sort((a, b) => a - b);
  const count = Math.max(5, Math.round(peaks.length * 0.25));
  const approxUnit = sortedGaps.slice(0, count).reduce((s, g) => s + g, 0) / count;
  const maxGap = approxUnit * maxGapRatio;

  // Group by maxGap
  const groups: number[] = [];
  let groupId = -1;
  const extPeaks = [peaks[0] - maxGap - 1, ...peaks];
  for (let i = 1; i < extPeaks.length; i++) {
    if (extPeaks[i] - extPeaks[i - 1] > maxGap) groupId++;
    groups.push(groupId);
  }
  groups.push(groups[groups.length - 1] + 1);

  let currentGroup = groups[0];
  let countInGroup = 1;
  for (let i = 1; i < groups.length; i++) {
    const g = groups[i];
    if (g === currentGroup) {
      countInGroup++;
      continue;
    }
    if (countInGroup < 5) {
      for (let j = i - countInGroup; j < i; j++) valid[j] = false;
    } else if (countInGroup > 5) {
      const candPeaks = peaks.slice(i - countInGroup, i);
      const headScore = candPeaks.slice(0, 5).reduce((s, p) => s + (norm[p] ?? 0), 0);
      const tailScore = candPeaks.slice(-5).reduce((s, p) => s + (norm[p] ?? 0), 0);
      if (headScore > tailScore) {
        for (let j = i - countInGroup + 5; j < i; j++) valid[j] = false;
      } else {
        for (let j = i - countInGroup; j < i - 5; j++) valid[j] = false;
      }
    }
    currentGroup = g;
    countInGroup = 1;
  }

  return peaks.filter((_, idx) => valid[idx]);
}

function buildLines(
  pred: Uint8Array,
  width: number,
  height: number,
  xOffset: number,
  xEnd: number,
  peaks: number[],
  norm: Float64Array | number[],
): ExtractedLine[] {
  const lines: Array<{ peakY: number; points: Array<[number, number]> }> =
    peaks.map((p) => ({ peakY: p, points: [] }));

  const sortedGaps = peaks.slice(1).map((p, j) => p - peaks[j]).sort((a, b) => a - b);
  const typicalGap = sortedGaps.length > 2
    ? sortedGaps.slice(0, Math.min(3, sortedGaps.length)).reduce((s, g) => s + g, 0) / Math.min(3, sortedGaps.length)
    : peaks[1] - peaks[0];
  const maxDist = typicalGap * 0.7;

  for (let y = 0; y < height; y++) {
    for (let x = xOffset; x < xEnd; x++) {
      if (!pred[y * width + x]) continue;
      let closestIdx = 0;
      let closestDist = Infinity;
      for (let i = 0; i < peaks.length; i++) {
        const d = Math.abs(peaks[i] - y);
        if (d < closestDist) { closestDist = d; closestIdx = i; }
      }
      if ((norm[peaks[closestIdx]] ?? 0) >= 0.6 && closestDist < maxDist) {
        lines[closestIdx].points.push([y, x]);
      }
    }
  }

  return lines
    .filter((l) => l.points.length > 0)
    .map((l) => {
      const ys = l.points.map(([y]) => y);
      const xs = l.points.map(([, x]) => x);
      const yCenter = ys.reduce((s, v) => s + v, 0) / ys.length;
      const xCenter = xs.reduce((s, v) => s + v, 0) / xs.length;
      const xLeft = Math.min(...xs);
      const xRight = Math.max(...xs);

      // Linear regression for slope
      const meanX = xCenter;
      const meanY = yCenter;
      let num = 0, den = 0;
      for (let i = 0; i < l.points.length; i++) {
        num += (l.points[i][1] - meanX) * (l.points[i][0] - meanY);
        den += (l.points[i][1] - meanX) ** 2;
      }
      const slope = den ? num / den : 0;

      return {
        points: l.points as Array<[number, number]>,
        label: 0,
        yCenter,
        yUpper: Math.min(...ys),
        yLower: Math.max(...ys),
        xCenter,
        xLeft,
        xRight,
        slope,
      };
    });
}

// ---- Column-path extraction (per-pixel sampling for curved lines) ----

/**
 * Extract per-pixel column paths for each staff line.
 * This samples the center y of each line at every x column, producing smooth
 * paths that follow curvature (not just linear slopes).
 */
export function extractLinePaths(
  staff: ExtractedStaff,
  pred: Uint8Array,
  width: number,
  height: number,
  sampleInterval: number = 4,
): StaffPathPoint[][] {
  const paths: StaffPathPoint[][] = staff.lines.map(() => []);

  for (let x = Math.round(staff.xLeft); x <= Math.round(staff.xRight); x += sampleInterval) {
    for (let li = 0; li < 5; li++) {
      const line = staff.lines[li];
      // Predicted y at this x from linear model
      const estY = line.yCenter + line.slope * (x - line.xCenter);
      const searchHalf = Math.round(staff.unitSize * 0.4);

      // Search for the local maximum of staff-line pixels near the estimated y
      let bestY = estY;
      let bestScore = 0;
      const y0 = Math.max(0, Math.round(estY - searchHalf));
      const y1 = Math.min(height - 1, Math.round(estY + searchHalf));

      for (let y = y0; y <= y1; y++) {
        // Count horizontal ink in a small window
        let ink = 0;
        const wx = Math.round(x - sampleInterval);
        const ex = Math.round(x + sampleInterval);
        for (let sx = Math.max(0, wx); sx <= Math.min(width - 1, ex); sx++) {
          ink += pred[y * width + sx];
        }
        // Add distance penalty so we pick the ink closest to the estimate
        const dist = Math.abs(y - estY);
        const score = ink - dist * 0.5;
        if (score > bestScore) {
          bestScore = score;
          bestY = y;
        }
      }

      // Confidence based on how much ink was found
      const conf = bestScore > 0 ? Math.min(1, bestScore / (sampleInterval * 2)) : 0.3;
      paths[li].push({ x, y: bestY, confidence: conf });
    }
  }

  return paths;
}

// ---- Alignment, interpolation, validation ----

function alignStaffs(allStaffs: ExtractedStaff[][], _width: number): ExtractedStaff[][] {
  const maxLen = Math.max(...allStaffs.map((s) => s.length));
  const grid: Array<Array<ExtractedStaff | null>> = allStaffs.map((row) => {
    const padded = new Array(maxLen).fill(null);
    for (let i = 0; i < row.length; i++) padded[i] = row[i];
    return padded;
  });

  for (let col = 0; col < maxLen; col++) {
    for (let row = 0; row < grid.length; row++) {
      if (grid[row][col] !== null) continue;
      const neighbors: Array<{ idx: number; staff: ExtractedStaff }> = [];
      for (let r = 0; r < grid.length; r++) {
        if (grid[r][col] !== null) neighbors.push({ idx: r, staff: grid[r][col]! });
        if (neighbors.length >= 2) break;
      }
      if (!neighbors.length) continue;

      const origStaffs = allStaffs[row];
      const ref = neighbors[0].staff;
      let bestOrig: ExtractedStaff | null = null;
      let bestDist = Infinity;
      for (const s of origStaffs) {
        const d = Math.abs(s.yCenter - ref.yCenter);
        if (d < bestDist) { bestDist = d; bestOrig = s; }
      }

      if (bestOrig) {
        grid[row][col] = bestOrig;
      } else if (neighbors.length >= 2) {
        const [a, b] = neighbors;
        const t = b.idx !== a.idx ? (row - a.idx) / (b.idx - a.idx) : 0;
        const interpStaff = interpolateStaff(a.staff, b.staff, t);
        interpStaff.isInterp = true;
        grid[row][col] = interpStaff;
      } else {
        const staff = cloneStaff(neighbors[0].staff);
        staff.isInterp = true;
        grid[row][col] = staff;
      }
    }
  }

  return grid.map((row) => row.filter((s): s is ExtractedStaff => s !== null));
}

function interpolateStaff(a: ExtractedStaff, b: ExtractedStaff, t: number): ExtractedStaff {
  const lines = a.lines.map((la, i) => {
    const lb = b.lines[i];
    return {
      ...la,
      yCenter: la.yCenter + (lb.yCenter - la.yCenter) * t,
      yUpper: la.yUpper + (lb.yUpper - la.yUpper) * t,
      yLower: la.yLower + (lb.yLower - la.yLower) * t,
      xCenter: la.xCenter + (lb.xCenter - la.xCenter) * t,
      xLeft: la.xLeft + (lb.xLeft - la.xLeft) * t,
      xRight: la.xRight + (lb.xRight - la.xRight) * t,
      slope: la.slope + (lb.slope - la.slope) * t,
    };
  });
  return {
    lines,
    track: a.track,
    group: a.group,
    yCenter: a.yCenter + (b.yCenter - a.yCenter) * t,
    yUpper: a.yUpper + (b.yUpper - a.yUpper) * t,
    yLower: a.yLower + (b.yLower - a.yLower) * t,
    xCenter: a.xCenter + (b.xCenter - a.xCenter) * t,
    xLeft: a.xLeft + (b.xLeft - a.xLeft) * t,
    xRight: a.xRight + (b.xRight - a.xRight) * t,
    unitSize: a.unitSize + (b.unitSize - a.unitSize) * t,
    slope: a.slope + (b.slope - a.slope) * t,
    isInterp: true,
  };
}

function cloneStaff(s: ExtractedStaff): ExtractedStaff {
  return {
    ...s,
    lines: s.lines.map((l) => ({ ...l, points: [...l.points] })),
  };
}

/**
 * Expand staff bounds horizontally by following staff-line ink in the full prediction.
 * Strip-local detection often truncates the left/right edges, skipping early notes.
 */
function expandStaffBounds(
  staff: ExtractedStaff,
  pred: Uint8Array,
  width: number,
): ExtractedStaff {
  const centerY = staff.yCenter;
  const halfH = Math.round(staff.unitSize * 2.5);

  // Walk left from current xLeft until ink thins out
  let newXLeft = Math.round(staff.xLeft);
  let streak = 0;
  for (let x = Math.round(staff.xLeft) - 1; x >= 0; x--) {
    let ink = 0;
    for (let y = Math.max(0, Math.round(centerY - halfH)); y <= Math.min(pred.length / width - 1, Math.round(centerY + halfH)); y++) {
      if (pred[y * width + x]) ink++;
    }
    if (ink > halfH * 0.3) {
      streak++;
      newXLeft = x;
    } else {
      if (streak > 10) break;
      streak = 0;
    }
  }

  // Walk right from current xRight
  let newXRight = Math.round(staff.xRight);
  streak = 0;
  for (let x = Math.round(staff.xRight) + 1; x < width; x++) {
    let ink = 0;
    for (let y = Math.max(0, Math.round(centerY - halfH)); y <= Math.min(pred.length / width - 1, Math.round(centerY + halfH)); y++) {
      if (pred[y * width + x]) ink++;
    }
    if (ink > halfH * 0.3) {
      streak++;
      newXRight = x;
    } else {
      if (streak > 10) break;
      streak = 0;
    }
  }

  return {
    ...staff,
    xLeft: newXLeft,
    xRight: newXRight,
    xCenter: (newXLeft + newXRight) / 2,
  };
}

function validateStaffs(
  grid: ExtractedStaff[][],
  horizontalDiffTh = 0.15,
  unitSizeDiffTh = 0.15,
): ExtractedStaff[][] {
  const maxCols = Math.min(...grid.map((row) => row.length));
  const validCols: ExtractedStaff[][] = [];

  for (let col = 0; col < maxCols; col++) {
    const staffs = grid.map((row) => row[col]);
    const numLines = new Set(staffs.map((s) => s.lines.length));
    if (numLines.size !== 1) continue;

    const centers = staffs.map((s) => s.yCenter);
    const meanCenter = centers.reduce((s, v) => s + v, 0) / centers.length;
    const maxDev = Math.max(...centers.map((c) => Math.abs(c / Math.max(1, meanCenter) - 1)));
    if (maxDev > horizontalDiffTh) continue;

    const unitSizes = staffs.map((s) => s.unitSize);
    const meanUnit = unitSizes.reduce((s, v) => s + v, 0) / unitSizes.length;
    const maxUnitDev = Math.max(...unitSizes.map((u) => Math.abs(u / Math.max(1, meanUnit) - 1)));
    if (maxUnitDev > unitSizeDiffTh) continue;

    validCols.push(staffs);
  }

  return validCols[0] ? [validCols[0]] : grid.map((row) => [row[0]]);
}

// ---- Geometry helpers ----

export function staffLineYAt(staff: ExtractedStaff, lineIdx: number, x: number): number {
  const line = staff.lines[lineIdx];
  return line.yCenter + line.slope * (x - line.xCenter);
}

export function staffStepYAt(staff: ExtractedStaff, step: number, x: number): number {
  const bottomY = staffLineYAt(staff, 4, x);
  return bottomY - step * staff.unitSize / 2;
}

export function nearestStaffStep(
  staff: ExtractedStaff,
  x: number,
  y: number,
  minStep = -8,
  maxStep = 16,
): { step: number; y: number } {
  const bottomY = staffLineYAt(staff, 4, x);
  const halfSpacing = staff.unitSize / 2;
  const rawStep = Math.round((bottomY - y) / halfSpacing);
  const step = Math.max(minStep, Math.min(maxStep, rawStep));
  return { step, y: staffStepYAt(staff, step, x) };
}

export function staffLineYAtPath(
  paths: StaffPathPoint[][] | undefined,
  lineIdx: number,
  x: number,
  fallback: number,
): number {
  const linePath = paths?.[lineIdx];
  if (!linePath?.length) return fallback;
  if (linePath.length === 1) return linePath[0].y;
  if (x <= linePath[0].x) return linePath[0].y;
  const last = linePath[linePath.length - 1];
  if (x >= last.x) return last.y;

  let lo = 0, hi = linePath.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (linePath[mid].x <= x) lo = mid;
    else hi = mid;
  }
  const left = linePath[lo];
  const right = linePath[hi];
  const t = (x - left.x) / Math.max(1e-6, right.x - left.x);
  return left.y + (right.y - left.y) * t;
}
