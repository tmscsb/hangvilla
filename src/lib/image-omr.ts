import {
  type Accidental,
  type Clef,
  type Duration,
  type Measure,
  type Note,
  type NoteName,
  genId,
} from './music';
import { recognize as omrRecognize } from './omr/pipeline';
import type { OmrDebug } from './omr/types';

export interface RasterImage {
  width: number;
  height: number;
  data: Uint8ClampedArray | number[];
}

export interface ImageOmrStats {
  stavesDetected: number;
  measuresDetected: number;
  notesDetected: number;
  warnings: string[];
}

export interface ImageOmrResult {
  stats: ImageOmrStats;
  debug: ImageOmrDebug;
  debugOverlayUrl?: string;
  sourceImageUrl?: string;
}

export interface ImageOmrDebugCandidate {
  staffIndex: number;
  x: number;
  y: number;
  score: number;
  status: 'accepted' | 'accepted_direct' | 'rejected_nms';
}

export interface ImageOmrDebugComponent {
  staffIndex: number;
  x: number;
  y: number;
  w: number;
  h: number;
  hasStem: boolean;
}

export interface ImageOmrDebug {
  width: number;
  height: number;
  staves: ImageOmrDebugStaff[];
  measures: ImageOmrDebugMeasure[];
  notes: ImageOmrDebugNote[];
  candidates?: ImageOmrDebugCandidate[];
  components?: ImageOmrDebugComponent[];
  omrCounts?: { raw: number; afterNms: number; final: number; maxNcc: number; beamRej: number; gateRej: number; shapeRej: number; bands: [number, number, number] };
  omrStages?: {
    staffPred: Uint8Array | null;
    symbolPred: Uint8Array | null;
    noteheadPred: Uint8Array | null;
    stemsRestsPred: Uint8Array | null;
    clefsKeysPred: Uint8Array | null;
    rawComponents: ImageOmrDebugComponent[] | null;
  };
}

export interface ImageOmrDebugStaff {
  index: number;
  clef: Clef;
  lines: number[];
  slopes: number[];
  paths?: Array<Array<{ x: number; y: number; confidence?: number }>>;
  spacing: number;
  x1: number;
  x2: number;
}

export interface ImageOmrDebugMeasure {
  staffIndex: number;
  measureIndex: number;
  x1: number;
  x2: number;
  y1: number;
  y2: number;
}

export interface ImageOmrDebugNote {
  staffIndex: number;
  measureIndex: number;
  x: number;
  y: number;
  label: string;
  score: number;
  chord: boolean;
  noteName: NoteName;
  accidental: Accidental;
  octave: number;
  duration: Duration;
  dotted: boolean;
  isRest: boolean;
  step: number;
}

type Component = {
  id: number;
  ids?: number[];
  x: number;
  y: number;
  w: number;
  h: number;
  area: number;
  cx: number;
  cy: number;
  step?: number; // preserved grid step from stem-scan, avoids CoG-induced pitch errors
};

type StaffLines = {
  lines: number[];
  spacing: number;
  x1: number;
  x2: number;
  slopes?: number[];
};

type RecognizedStaffRow = {
  clef: Clef;
  measures: Measure[];
};

type Barline = {
  x: number;
  width: number;
};

type MeasureBounds = {
  x1: number;
  x2: number;
  leftBar?: Barline;
  rightBar?: Barline;
};

type RecognizedNote = Note & {
  x: number;
  y: number;
  score: number;
};

const NOTE_ORDER: NoteName[] = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
export async function importImageFile(file: File): Promise<ImageOmrResult> {
  const bitmap = await createImageBitmap(file);
  const maxSide = 2400;
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas is not available');

  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const title = file.name.replace(/\.[^.]+$/, '') || 'Imported scan';

  // Try NN-based OMR pipeline first, fall back to heuristic.
  try {
    const omrResult = await omrRecognize(
      { width: canvas.width, height: canvas.height, data: image.data },
      title,
    );
    const debugOverlayUrl = await createDebugOverlayUrl(
      canvas,
      convertOmrDebug(omrResult.debug),
    );
    return {
      stats: omrResult.stats,
      debug: convertOmrDebug(omrResult.debug),
      debugOverlayUrl,
      sourceImageUrl: canvas.toDataURL('image/png'),
    };
  } catch (err) {
    console.warn('NN OMR pipeline unavailable, using heuristic:', err);
  }

  const result = recognizeImageData(image, title);
  result.debugOverlayUrl = await createDebugOverlayUrl(canvas, result.debug);
  result.sourceImageUrl = canvas.toDataURL('image/png');
  return result;
}

function convertOmrDebug(omrDebug: OmrDebug): ImageOmrDebug {
  return {
    width: omrDebug.width,
    height: omrDebug.height,
    staves: omrDebug.staffs.map((s) => ({
      index: s.index,
      clef: s.clef as Clef,
      lines: s.lines.slice(),
      slopes: s.slopes?.length ? s.slopes.slice() : s.lines.map(() => 0),
      paths: s.paths ?? undefined,
      spacing: s.spacing,
      x1: s.x1,
      x2: s.x2,
    })),
    measures: omrDebug.measures.map((m) => ({
      staffIndex: m.staffIndex,
      measureIndex: m.measureIndex,
      x1: m.x1,
      x2: m.x2,
      y1: m.y1,
      y2: m.y2,
    })),
    notes: omrDebug.notes.map((n) => ({
      staffIndex: n.staffIndex,
      measureIndex: n.measureIndex,
      x: n.x,
      y: n.y,
      label: n.label,
      score: n.score,
      chord: n.chord,
      noteName: n.noteName as NoteName,
      accidental: n.accidental as Accidental,
      octave: n.octave,
      duration: n.duration as Duration,
      dotted: n.dotted,
      isRest: n.isRest,
      step: n.step,
    })),
    omrStages: omrDebug.stages ? {
      staffPred: omrDebug.stages.staffPred,
      symbolPred: omrDebug.stages.symbolPred,
      noteheadPred: omrDebug.stages.noteheadPred,
      stemsRestsPred: omrDebug.stages.stemsRestsPred,
      clefsKeysPred: omrDebug.stages.clefsKeysPred,
      rawComponents: omrDebug.stages.rawComponents
        ? omrDebug.stages.rawComponents.map((c) => ({
            staffIndex: c.staffIndex,
            x: c.x, y: c.y, w: c.w, h: c.h, hasStem: c.hasStem,
          }))
        : null,
    } : undefined,
  };
}

export function recognizeImageData(image: RasterImage, title = 'Imported scan'): ImageOmrResult {
  const mask = thresholdImage(image);
  return recognizeBinaryMask(mask, image.width, image.height, title);
}

async function createDebugOverlayUrl(sourceCanvas: HTMLCanvasElement, debug: ImageOmrDebug): Promise<string> {
  const canvas = document.createElement('canvas');
  canvas.width = sourceCanvas.width;
  canvas.height = sourceCanvas.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  ctx.drawImage(sourceCanvas, 0, 0);
  const scale = Math.max(1, canvas.width / 900);

  ctx.lineWidth = 1.5 * scale;
  ctx.font = `${Math.round(11 * scale)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.textBaseline = 'bottom';

  for (const measure of debug.measures) {
    ctx.strokeStyle = 'rgb(42 127 255 / 0.8)';
    ctx.fillStyle = 'rgb(42 127 255 / 0.07)';
    const h = measure.y2 - measure.y1;
    ctx.fillRect(measure.x1, measure.y1, measure.x2 - measure.x1, h);
    ctx.strokeRect(measure.x1, measure.y1, measure.x2 - measure.x1, h);
  }

  ctx.lineWidth = 3 * scale;
  for (const staff of debug.staves) {
    ctx.strokeStyle = staff.clef === 'bass' ? 'rgb(200 0 255)' : 'rgb(255 0 0)';
    ctx.fillStyle = ctx.strokeStyle;
    const centerX = (staff.x1 + staff.x2) / 2;
    for (let i = 0; i < staff.lines.length; i++) {
      const slope = staff.slopes[i] ?? 0;
      const ly1 = staff.lines[i] + slope * (staff.x1 - centerX);
      const ly2 = staff.lines[i] + slope * (staff.x2 - centerX);
      ctx.beginPath();
      ctx.moveTo(staff.x1, ly1);
      ctx.lineTo(staff.x2, ly2);
      ctx.stroke();
    }
    const labelSlope = staff.slopes[0] ?? 0;
    ctx.fillText(`${staff.index + 1} ${staff.clef}`, staff.x1, staff.lines[0] + labelSlope * (staff.x1 - centerX) - 3 * scale);
  }

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  return blob ? URL.createObjectURL(blob) : canvas.toDataURL('image/png');
}

type ComponentLike = { x: number; y: number; w: number; h: number; area: number; cx: number; cy: number };

function connectedComponentsFromMask(
  mask: Uint8Array, width: number, height: number,
  x1: number, y1: number, x2: number, y2: number,
): ComponentLike[] {
  return connectedComponents(mask, width, height, { x1: Math.round(x1), x2: Math.round(x2), y1: Math.round(y1), y2: Math.round(y2) });
}

export function recognizeBinaryMask(mask: Uint8Array, width: number, height: number, title = 'Imported scan'): ImageOmrResult {
  const warnings: string[] = [];
  const debug: ImageOmrDebug = { width, height, staves: [], measures: [], notes: [], candidates: [], components: [], omrCounts: { raw: 0, afterNms: 0, final: 0, maxNcc: 0, beamRej: 0, gateRej: 0, shapeRej: 0, bands: [0, 0, 0] } };
  const staffLines = findStaffLines(mask, width, height);

  if (staffLines.length === 0) {
    warnings.push('No staff lines were detected.');
  }

  // Build intermediate debug stages from heuristic pipeline
  const rawComponents: ImageOmrDebugComponent[] = [];
  for (let si = 0; si < staffLines.length; si++) {
    const staff = staffLines[si];
    const spacing = staff.spacing;
    const y1 = Math.max(0, staff.lines[0] - spacing * 4);
    const y2 = Math.min(height - 1, staff.lines[4] + spacing * 4);
    const comps = connectedComponentsFromMask(mask, width, height, staff.x1, y1, staff.x2, y2);
    for (const c of comps) {
      if (c.area < spacing * 2) continue;
      rawComponents.push({
        staffIndex: si,
        x: c.x, y: c.y, w: c.w, h: c.h,
        hasStem: c.h > c.w * 1.5 || c.w > c.h * 1.5,
      });
    }
  }

  const clefs = staffLines.map(rowLines => detectClef(mask, width, height, rowLines));
  normalizeGrandStaffClefs(clefs, staffLines, warnings);

  const rows: RecognizedStaffRow[] = staffLines.map((rowLines, index) => {
    const clef = clefs[index] ?? 'treble';
    debug.staves.push({
      index,
      clef,
      lines: [...rowLines.lines],
      slopes: rowLines.slopes ?? rowLines.lines.map(() => 0),
      spacing: rowLines.spacing,
      x1: rowLines.x1,
      x2: rowLines.x2,
    });
    return {
      clef,
      measures: recognizeStaff(mask, width, height, rowLines, clef, index, debug, warnings),
    };
  });

  const allMeasures = rows.flatMap(row => row.measures);
  debug.omrStages = buildHeuristicDebugStages(mask, width, height, staffLines, debug.notes, rawComponents);
  const bassRows = rows.filter(row => row.clef === 'bass').length;
  if (bassRows > 0) {
    warnings.push(`Detected ${bassRows} bass clef ${bassRows === 1 ? 'staff' : 'staves'}.`);
  }
  warnings.push('Key signature, accidentals, ties, slurs, lyrics, and dynamics are not recognized yet.');

  return {
    stats: {
      stavesDetected: staffLines.length,
      measuresDetected: allMeasures.length,
      notesDetected: allMeasures.reduce((sum, m) => sum + m.notes.length, 0),
      warnings,
    },
    debug,
  };
}

function buildHeuristicDebugStages(
  mask: Uint8Array,
  width: number,
  height: number,
  staves: StaffLines[],
  notes: ImageOmrDebugNote[],
  rawComponents: ImageOmrDebugComponent[],
): NonNullable<ImageOmrDebug['omrStages']> {
  const staffPred = new Uint8Array(mask.length);
  const symbolPred = new Uint8Array(mask);
  const noteheadPred = new Uint8Array(mask.length);
  const stemsRestsPred = new Uint8Array(mask.length);
  const clefsKeysPred = new Uint8Array(mask.length);

  for (const staff of staves) {
    const radius = Math.max(1, Math.round(staff.spacing * 0.12));
    for (let x = clamp(Math.round(staff.x1), 0, width - 1); x <= clamp(Math.round(staff.x2), 0, width - 1); x++) {
      for (let line = 0; line < 5; line++) {
        const y = Math.round(staffLineAtX(staff, line, x));
        for (let dy = -radius; dy <= radius; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= height) continue;
          const index = yy * width + x;
          if (!mask[index]) continue;
          staffPred[index] = 1;
          symbolPred[index] = 0;
        }
      }
    }

    const clefX2 = clamp(Math.round(staff.x1 + staff.spacing * 6), 0, width - 1);
    const clefY1 = clamp(Math.round(staff.lines[0] - staff.spacing * 2), 0, height - 1);
    const clefY2 = clamp(Math.round(staff.lines[4] + staff.spacing * 2), 0, height - 1);
    for (let y = clefY1; y <= clefY2; y++) {
      for (let x = clamp(Math.round(staff.x1), 0, width - 1); x <= clefX2; x++) {
        const index = y * width + x;
        if (symbolPred[index]) clefsKeysPred[index] = 1;
      }
    }
  }

  for (const note of notes) {
    const spacing = staves[note.staffIndex]?.spacing ?? 10;
    const rx = spacing * 0.72;
    const ry = spacing * 0.52;
    for (let y = clamp(Math.floor(note.y - ry), 0, height - 1); y <= clamp(Math.ceil(note.y + ry), 0, height - 1); y++) {
      for (let x = clamp(Math.floor(note.x - rx), 0, width - 1); x <= clamp(Math.ceil(note.x + rx), 0, width - 1); x++) {
        const index = y * width + x;
        if (symbolPred[index]) noteheadPred[index] = 1;
      }
    }
  }

  for (let i = 0; i < symbolPred.length; i++) {
    if (symbolPred[i] && !noteheadPred[i] && !clefsKeysPred[i]) stemsRestsPred[i] = 1;
  }

  return { staffPred, symbolPred, noteheadPred, stemsRestsPred, clefsKeysPred, rawComponents };
}

function thresholdImage(image: RasterImage): Uint8Array {
  const { width, height, data } = image;
  const hist = new Array<number>(256).fill(0);
  const gray = new Uint8Array(width * height);

  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const alpha = data[i + 3] ?? 255;
    const value = alpha < 16
      ? 255
      : Math.round(0.299 * (data[i] ?? 255) + 0.587 * (data[i + 1] ?? 255) + 0.114 * (data[i + 2] ?? 255));
    gray[p] = value;
    hist[value]++;
  }

  // TUNE: Otsu threshold clamp. Lower min (e.g. 50) → accept lighter ink; raise max (e.g. 240) → keep more mid-gray as foreground.
  const threshold = Math.min(225, Math.max(70, otsuThreshold(hist, width * height)));
  const mask = new Uint8Array(width * height);
  let black = 0;
  for (let i = 0; i < gray.length; i++) {
    if (gray[i] <= threshold) {
      mask[i] = 1;
      black++;
    }
  }

  if (black > gray.length * 0.45) {
    for (let i = 0; i < gray.length; i++) mask[i] = gray[i] >= threshold ? 1 : 0;
  }

  return mask;
}

function otsuThreshold(hist: number[], total: number): number {
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];

  let sumB = 0;
  let wB = 0;
  let maxVariance = 0;
  let threshold = 160;

  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;

    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const variance = wB * wF * (mB - mF) * (mB - mF);
    if (variance > maxVariance) {
      maxVariance = variance;
      threshold = t;
    }
  }

  return threshold;
}

function evaluateSlope(mask: Uint8Array, width: number, height: number, slope: number): number {
  const centerX = width / 2;
  const minRun = Math.max(8, Math.round(width * 0.012));
  const minLongRun = Math.round(width * 0.12);
  let maxScore = 0;

  for (let ey = 0; ey < height; ey += 2) {
    let run = 0;
    let totalScore = 0;
    let maxRunInRow = 0;
    for (let x = 0; x < width; x++) {
      const y = slope === 0 ? ey : Math.round(ey + slope * (x - centerX));
      const black = y >= 0 && y < height && mask[y * width + x] === 1;
      if (black) {
        run++;
      } else {
        if (run >= minRun) {
          totalScore += run;
          if (run > maxRunInRow) maxRunInRow = run;
        }
        run = 0;
      }
    }
    if (run >= minRun) {
      totalScore += run;
      if (run > maxRunInRow) maxRunInRow = run;
    }
    if (maxRunInRow >= minLongRun && totalScore > maxScore) {
      maxScore = totalScore;
    }
  }
  return maxScore;
}

function findStaffLines(mask: Uint8Array, width: number, height: number): StaffLines[] {
  const slopesToTest = [-0.08, -0.06, -0.04, -0.02, -0.01, -0.005, 0, 0.005, 0.01, 0.02, 0.04, 0.06, 0.08];
  let bestSlope = 0;
  let bestScoreMax = -1;

  for (const slope of slopesToTest) {
    const score = evaluateSlope(mask, width, height, slope);
    if (score > bestScoreMax) {
      bestScoreMax = score;
      bestSlope = slope;
    }
  }

  const rough = detectStavesWithSlope(mask, width, height, bestSlope);
  const allSlopes = rough.flatMap(s => s.slopes ?? []);
  if (allSlopes.length === 0) return rough;
  const meanSlope = allSlopes.reduce((a, b) => a + b, 0) / allSlopes.length;
  if (Math.abs(meanSlope - bestSlope) <= 0.005) return rough;
  return detectStavesWithSlope(mask, width, height, meanSlope);
}

function detectStavesWithSlope(mask: Uint8Array, width: number, height: number, slope: number): StaffLines[] {
  const centerX = width / 2;
  const rowCounts = new Array<number>(height).fill(0);
  const lineScores = new Array<number>(height).fill(0);
  const minRun = Math.max(8, Math.round(width * 0.012));
  // Staff line segments (between barlines) span >>12% of width; text syllables don't
  const minLongRun = Math.round(width * 0.12);
  for (let ey = 0; ey < height; ey++) {
    let count = 0;
    let run = 0;
    let maxRun = 0;
    let totalScore = 0;
    for (let x = 0; x <= width; x++) {
      const y = slope === 0 ? ey : Math.round(ey + slope * (x - centerX));
      const black = x < width && y >= 0 && y < height && mask[y * width + x] === 1;
      if (black) {
        count++;
        run++;
      } else {
        if (run >= minRun) {
          totalScore += run;
          if (run > maxRun) maxRun = run;
        }
        run = 0;
      }
    }
    rowCounts[ey] = count;
    lineScores[ey] = maxRun >= minLongRun ? totalScore : 0;
  }

  const scoreMax = Math.max(...lineScores);
  const countMax = Math.max(...rowCounts);
  if (scoreMax < 20 && countMax < 20) return [];
  const useScores = scoreMax >= countMax * 0.4;
  const signal = useScores ? lineScores : rowCounts;
  const maxSignal = Math.max(...signal);
  // TUNE: Staff-line detection sensitivity. Fraction of peak value that counts as a staff line.
  // Lower (0.08 / 0.22) → catches faint lines but more false hits; higher (0.18 / 0.40) → misses dim lines.
  const threshold = Math.max(30, maxSignal * (useScores ? 0.12 : 0.30));
  const centers = extractStaffLineCenters(signal, threshold, height);

  const staves: StaffLines[] = [];
  let i = 0;
  while (i < centers.length) {
    const match = matchStaffLineSet(centers, i);
    if (!match) {
      i++;
      continue;
    }

    const candidate = match.lines;
    const gaps = candidate.slice(1).map((line, index) => line - candidate[index]);
    const spacing = median(gaps);
    const extent = staffXExtent(mask, width, height, candidate, spacing);
    const slopes = estimateStaffLineSlopes(mask, width, height, candidate, spacing, extent.x1, extent.x2);
    staves.push({ lines: candidate, spacing, x1: extent.x1, x2: extent.x2, slopes });
    i = match.nextIndex;
  }

  return staves;
}

function extractStaffLineCenters(signal: number[], threshold: number, height: number): number[] {
  const rowGroups = groupIndexes(signal.map(count => count >= threshold));
  const maxLineBand = Math.max(10, height * 0.01);
  const centers: number[] = [];

  for (const group of rowGroups) {
    if (group.end - group.start <= maxLineBand) {
      centers.push(weightedCenter(signal, group.start, group.end));
      continue;
    }

    const peaks: Array<{ y: number; value: number }> = [];
    for (let y = group.start; y <= group.end; y++) {
      const prev = y > group.start ? signal[y - 1] : 0;
      const next = y < group.end ? signal[y + 1] : 0;
      if (signal[y] >= threshold && signal[y] >= prev && signal[y] >= next) {
        peaks.push({ y, value: signal[y] });
      }
    }

    peaks.sort((a, b) => b.value - a.value);
    const selected: Array<{ y: number; value: number }> = [];
    const minSep = 4;
    for (const peak of peaks) {
      if (selected.every(item => Math.abs(item.y - peak.y) >= minSep)) selected.push(peak);
    }
    selected.sort((a, b) => a.y - b.y);
    centers.push(...selected.map(peak => peak.y));
  }

  return centers.sort((a, b) => a - b);
}

function matchStaffLineSet(centers: number[], startIndex: number): { lines: number[]; nextIndex: number } | null {
  const start = centers[startIndex];
  const maxLookahead = Math.min(centers.length, startIndex + 12);
  let best: { lines: number[]; nextIndex: number; error: number } | null = null;

  for (let j = startIndex + 1; j < maxLookahead; j++) {
    const dist = centers[j] - start;
    for (let steps = 1; steps <= 4; steps++) {
      const spacing = dist / steps;
      if (spacing < 4 || spacing > 60) continue;

      // TUNE: Staff-line matching tolerance (fraction of line spacing). Increase (0.45+) for wobbly staves; decrease (0.25) to reject non-staff lines.
      const tolerance = Math.max(2.5, spacing * 0.36);
      const lines: number[] = [];
      let matchedCount = 0;
      let error = 0;
      let lastMatchedIndex = startIndex;

      for (let n = 0; n < 5; n++) {
        const expected = start + spacing * n;
        let foundIndex = -1;
        let foundError = Infinity;

        for (let k = 0; k < centers.length; k++) {
          const e = Math.abs(centers[k] - expected);
          if (e <= tolerance && e < foundError) {
            foundError = e;
            foundIndex = k;
          }
        }

        if (foundIndex >= 0) {
          lines.push(centers[foundIndex]);
          matchedCount++;
          error += foundError;
          lastMatchedIndex = Math.max(lastMatchedIndex, foundIndex);
        } else {
          lines.push(expected);
          error += tolerance;
        }
      }

      if (matchedCount >= 4) {
        if (!best || error < best.error) {
          best = { lines, nextIndex: lastMatchedIndex + 1, error };
        }
      }
    }
  }

  return best;
}

function staffXExtent(mask: Uint8Array, width: number, height: number, lines: number[], spacing: number): { x1: number; x2: number } {
  const hit = new Array<boolean>(width).fill(false);
  const radius = Math.max(1, Math.round(spacing * 0.12));
  for (const line of lines) {
    for (let y = Math.max(0, Math.round(line) - radius); y <= Math.min(height - 1, Math.round(line) + radius); y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        if (mask[row + x]) hit[x] = true;
      }
    }
  }

  let x1 = hit.findIndex(Boolean);
  let x2 = hit.length - 1 - [...hit].reverse().findIndex(Boolean);
  if (x1 < 0 || x2 < x1) {
    x1 = 0;
    x2 = width - 1;
  }

  return { x1, x2 };
}

function estimateStaffLineSlopes(
  mask: Uint8Array,
  width: number,
  height: number,
  lines: number[],
  spacing: number,
  x1: number,
  x2: number,
): number[] {
  const leftX = clamp(Math.round(x1 + (x2 - x1) * 0.12), 0, width - 1);
  const rightX = clamp(Math.round(x1 + (x2 - x1) * 0.88), 0, width - 1);
  const slopes: number[] = [];
  for (const line of lines) {
    const leftY = localStaffLineY(mask, width, height, leftX, line, spacing) ?? line;
    const rightY = localStaffLineY(mask, width, height, rightX, line, spacing) ?? line;
    slopes.push((rightY - leftY) / Math.max(1, rightX - leftX));
  }
  return slopes;
}

function localStaffLineY(
  mask: Uint8Array,
  width: number,
  height: number,
  x: number,
  expectedY: number,
  spacing: number,
): number | null {
  const xRadius = Math.max(6, Math.round(spacing * 1.6));
  const yRadius = Math.max(2, Math.round(spacing * 0.45));
  let bestY = -1;
  let bestScore = 0;
  for (let y = clamp(Math.round(expectedY - yRadius), 0, height - 1); y <= clamp(Math.round(expectedY + yRadius), 0, height - 1); y++) {
    let score = 0;
    const row = y * width;
    for (let xx = clamp(Math.round(x - xRadius), 0, width - 1); xx <= clamp(Math.round(x + xRadius), 0, width - 1); xx++) {
      score += mask[row + xx];
    }
    if (score > bestScore) {
      bestScore = score;
      bestY = y;
    }
  }
  return bestScore >= Math.max(3, spacing * 0.55) ? bestY : null;
}

function staffLineAtX(staff: StaffLines, lineIndex: number, x: number): number {
  const centerX = (staff.x1 + staff.x2) / 2;
  return staff.lines[lineIndex] + (staff.slopes?.[lineIndex] ?? 0) * (x - centerX);
}

function staffBottomAtX(staff: StaffLines, x: number): number {
  return staffLineAtX(staff, 4, x);
}

function calculateStepAtX(staff: StaffLines, x: number, cy: number): number {
  const spacing = staff.spacing;
  const L0 = staffLineAtX(staff, 0, x);
  const L1 = staffLineAtX(staff, 1, x);
  const L2 = staffLineAtX(staff, 2, x);
  const L3 = staffLineAtX(staff, 3, x);
  const L4 = staffLineAtX(staff, 4, x);
  
  const steps = [
    { step: 12, y: L0 - 2 * spacing },
    { step: 11, y: L0 - 1.5 * spacing },
    { step: 10, y: L0 - spacing },
    { step: 9,  y: L0 - 0.5 * spacing },
    { step: 8,  y: L0 },
    { step: 7,  y: (L0 + L1) / 2 },
    { step: 6,  y: L1 },
    { step: 5,  y: (L1 + L2) / 2 },
    { step: 4,  y: L2 },
    { step: 3,  y: (L2 + L3) / 2 },
    { step: 2,  y: L3 },
    { step: 1,  y: (L3 + L4) / 2 },
    { step: 0,  y: L4 },
    { step: -1, y: L4 + 0.5 * spacing },
    { step: -2, y: L4 + spacing },
    { step: -3, y: L4 + 1.5 * spacing },
    { step: -4, y: L4 + 2 * spacing },
    { step: -5, y: L4 + 2.5 * spacing },
    { step: -6, y: L4 + 3 * spacing },
  ];
  
  let bestStep = 0;
  let minDist = Infinity;
  for (const s of steps) {
    const dist = Math.abs(s.y - cy);
    if (dist < minDist) {
      minDist = dist;
      bestStep = s.step;
    }
  }
  return bestStep;
}

function normalizeGrandStaffClefs(clefs: Clef[], staffLines: StaffLines[], warnings: string[]): void {
  if (clefs.length < 4) return;
  const detectedBassCount = clefs.filter(clef => clef === 'bass').length;
  if (detectedBassCount === 0) return;
  void staffLines;

  clefs.forEach((_, index) => {
    clefs[index] = index % 2 === 0 ? 'treble' : 'bass';
  });
  warnings.push('Grand-staff clefs normalized as treble/bass sequence.');
}

function detectClef(mask: Uint8Array, width: number, height: number, staff: StaffLines): Clef {
  const spacing = staff.spacing;
  const cleaned = removeStaffLines(mask, width, height, staff.lines, Math.max(1, Math.round(spacing * 0.12)));
  const x1 = clamp(Math.round(staff.x1), 0, width - 1);
  const x2 = clamp(Math.round(staff.x1 + spacing * 9), 0, width - 1);
  const y1 = clamp(Math.round(staff.lines[0] - spacing * 1.5), 0, height - 1);
  const y2 = clamp(Math.round(staff.lines[4] + spacing * 1.5), 0, height - 1);
  const components = connectedComponents(cleaned, width, height, { x1, x2, y1, y2 });
  const upperDotY = (staff.lines[0] + staff.lines[1]) / 2;
  const lowerDotY = (staff.lines[1] + staff.lines[2]) / 2;
  const dots = components.filter(component =>
    isDot(component, spacing)
    && component.cx >= staff.x1 + spacing * 1.2
    && component.cx <= staff.x1 + spacing * 7.5
  );

  // TUNE: Bass-clef dot vertical tolerance (fraction of spacing). Increase (0.7) if bass clef is misidentified as treble.
  const hasUpper = dots.some(component => Math.abs(component.cy - upperDotY) <= spacing * 0.55);
  const hasLower = dots.some(component => Math.abs(component.cy - lowerDotY) <= spacing * 0.55);

  return hasUpper && hasLower ? 'bass' : 'treble';
}

function recognizeStaff(
  mask: Uint8Array,
  width: number,
  height: number,
  staff: StaffLines,
  clef: Clef,
  staffIndex: number,
  debug: ImageOmrDebug,
  warnings: string[],
): Measure[] {
  const spacing = staff.spacing;
  const y1 = clamp(Math.round(staff.lines[0] - spacing * 3), 0, height - 1);
  const y2 = clamp(Math.round(staff.lines[4] + spacing * 3), 0, height - 1);
  const lineRadius = Math.max(1, Math.round(spacing * 0.12));
  const cleaned = removeStaffLinesColAware(mask, width, height, staff.lines, lineRadius, spacing);
  const bars = findBarlines(mask, width, height, staff);
  const bounds = measureBounds(staff, bars);
  // TUNE: Min connected-component pixel area. Lower (0.02) detects smaller noteheads; raise (0.07) to suppress noise.
  const components = connectedComponents(cleaned, width, height, {
    x1: clamp(Math.round(staff.x1), 0, width - 1),
    x2: clamp(Math.round(staff.x2), 0, width - 1),
    y1,
    y2,
  }).filter(component => component.area >= Math.max(3, spacing * spacing * 0.04));

  const measures = bounds.map((bound, index) => {
    const contentX1 = index === 0 ? Math.max(bound.x1, staff.x1 + spacing * 8) : bound.x1;
    const measureComponents = components.filter(component =>
      component.cx >= contentX1 + spacing * 0.15 && component.cx <= bound.x2 - spacing * 0.15
    );
    const notes = recognizeMeasure(mask, cleaned, width, height, staff, clef, bound, measureComponents, staffIndex, debug);
    const y1Measure = staff.lines[0] - spacing * 2;
    const y2Measure = staff.lines[4] + spacing * 2;
    debug.measures.push({
      staffIndex,
      measureIndex: index,
      x1: bound.x1,
      x2: bound.x2,
      y1: y1Measure,
      y2: y2Measure,
    });
    debug.notes.push(...notes.map(note => ({
      staffIndex,
      measureIndex: index,
      x: note.x,
      y: note.y,
      label: `${note.noteName}${note.accidental}${note.octave}`,
      score: note.score,
      chord: !!note.chord,
      noteName: note.noteName,
      accidental: note.accidental,
      octave: note.octave,
      duration: note.duration,
      dotted: note.dotted,
      isRest: note.isRest,
      step: calculateStepAtX(staff, note.x, note.y),
    })));
    const measure: Measure = {
      id: genId(),
      notes: notes.map(({ x, y, score, ...note }) => note),
      repeatStart: hasRepeatDots(measureComponents, staff, bound, 'start') || undefined,
      repeatEnd: hasRepeatDots(measureComponents, staff, bound, 'end') || undefined,
    };
    return measure;
  });
  return measures.filter(measure => measure.notes.length > 0 || measure.repeatStart || measure.repeatEnd);
}

function removeStaffLines(mask: Uint8Array, width: number, height: number, lines: number[], radius: number): Uint8Array {
  const cleaned = new Uint8Array(mask);
  for (const center of lines) {
    for (let y = Math.max(0, Math.round(center) - radius); y <= Math.min(height - 1, Math.round(center) + radius); y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) cleaned[row + x] = 0;
    }
  }
  return cleaned;
}

// Column-aware staff line removal: preserves notehead ink at staff line crossings.
// For each column, checks ink above AND below the erased zone. If both have ink,
// a notehead is crossing that staff line — keep those pixels. Pure staff line
// columns (ink on one side only) are erased normally.
function removeStaffLinesColAware(
  mask: Uint8Array,
  width: number,
  height: number,
  lines: number[],
  radius: number,
  spacing: number,
): Uint8Array {
  const cleaned = new Uint8Array(mask);
  const checkR = Math.round(spacing * 0.38);

  for (const center of lines) {
    const yFrom = Math.max(0, Math.round(center) - radius);
    const yTo   = Math.min(height - 1, Math.round(center) + radius);
    const aboveY1 = Math.max(0, Math.round(center) - checkR);
    const aboveY2 = Math.max(0, yFrom - 1);
    const belowY1 = Math.min(height - 1, yTo + 1);
    const belowY2 = Math.min(height - 1, Math.round(center) + checkR);

    for (let x = 0; x < width; x++) {
      let aboveInk = 0;
      for (let y = aboveY1; y <= aboveY2; y++) aboveInk += mask[y * width + x];
      let belowInk = 0;
      for (let y = belowY1; y <= belowY2; y++) belowInk += mask[y * width + x];
      // Notehead crosses this line → ink on both sides → preserve
      if (aboveInk > 0 && belowInk > 0) continue;
      for (let y = yFrom; y <= yTo; y++) cleaned[y * width + x] = 0;
    }
  }
  return cleaned;
}

function findBarlines(mask: Uint8Array, width: number, height: number, staff: StaffLines): Barline[] {
  const spacing = staff.spacing;
  const lineRadius = Math.max(1, Math.round(spacing * 0.12));
  const cleaned = removeStaffLines(mask, width, height, staff.lines, lineRadius);
  const gapCenters = [
    (staff.lines[0] + staff.lines[1]) / 2,
    (staff.lines[1] + staff.lines[2]) / 2,
    (staff.lines[2] + staff.lines[3]) / 2,
    (staff.lines[3] + staff.lines[4]) / 2,
  ];
  const hit = new Array<boolean>(width).fill(false);
  const radius = Math.max(1, Math.round(spacing * 0.16));
  for (let x = Math.max(0, Math.round(staff.x1)); x <= Math.min(width - 1, Math.round(staff.x2)); x++) {
    let hits = 0;
    for (const center of gapCenters) {
      let found = false;
      for (let y = Math.max(0, Math.round(center) - radius); y <= Math.min(height - 1, Math.round(center) + radius); y++) {
        if (mask[y * width + x]) {
          found = true;
          break;
        }
      }
      if (found) hits++;
    }
    const verticalCoverage = columnCoverage(
      cleaned,
      width,
      height,
      x,
      staff.lines[0] + lineRadius + 1,
      staff.lines[4] - lineRadius - 1,
    );
    const topEdge = columnHasInk(
      cleaned,
      width,
      height,
      x,
      staff.lines[0] + lineRadius + 1,
      staff.lines[0] + spacing * 0.35,
    );
    const bottomEdge = columnHasInk(
      cleaned,
      width,
      height,
      x,
      staff.lines[4] - spacing * 0.35,
      staff.lines[4] - lineRadius - 1,
    );
    hit[x] = hits >= 4 && topEdge && bottomEdge && verticalCoverage >= 0.58;
  }

  return groupIndexes(hit)
    .map(group => ({ x: (group.start + group.end) / 2, width: group.end - group.start + 1 }))
    .filter(bar => bar.width <= Math.max(8, spacing * 0.9));
}

function columnCoverage(mask: Uint8Array, width: number, height: number, x: number, y1: number, y2: number): number {
  const from = clamp(Math.round(Math.min(y1, y2)), 0, height - 1);
  const to = clamp(Math.round(Math.max(y1, y2)), 0, height - 1);
  let hits = 0;
  let total = 0;
  for (let y = from; y <= to; y++) {
    hits += mask[y * width + x];
    total++;
  }
  return total ? hits / total : 0;
}

function columnHasInk(mask: Uint8Array, width: number, height: number, x: number, y1: number, y2: number): boolean {
  const from = clamp(Math.round(Math.min(y1, y2)), 0, height - 1);
  const to = clamp(Math.round(Math.max(y1, y2)), 0, height - 1);
  for (let y = from; y <= to; y++) {
    if (mask[y * width + x]) return true;
  }
  return false;
}

function measureBounds(staff: StaffLines, bars: Barline[]): MeasureBounds[] {
  const minWidth = staff.spacing * 2.5;
  const uniqueBars = bars
    .filter(bar => bar.x >= staff.x1 - 1 && bar.x <= staff.x2 + 1)
    .sort((a, b) => a.x - b.x);
  const points: Barline[] = [...uniqueBars];
  if (!points.length || Math.abs(points[0].x - staff.x1) > staff.spacing * 2) {
    points.unshift({ x: staff.x1, width: 1 });
  }
  const last = points[points.length - 1];
  if (!last || Math.abs(last.x - staff.x2) > staff.spacing * 2) {
    points.push({ x: staff.x2, width: 1 });
  }

  const bounds: MeasureBounds[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const left = points[i];
    const right = points[i + 1];
    if (right.x - left.x < minWidth) continue;
    bounds.push({
      x1: left.x + left.width / 2,
      x2: right.x - right.width / 2,
      leftBar: left,
      rightBar: right,
    });
  }
  return bounds;
}

// v2 detector: NCC template match on the cleaned mask over the pitch grid, then 2D NMS.
// Fraction of black pixels inside a disk of radius r centered at (cx,cy).
function diskFill(mask: Uint8Array, width: number, height: number, cx: number, cy: number, r: number): number {
  let ink = 0;
  let total = 0;
  const ri = Math.ceil(r);
  const r2 = r * r;
  for (let dy = -ri; dy <= ri; dy++) {
    for (let dx = -ri; dx <= ri; dx++) {
      if (dx * dx + dy * dy > r2) continue;
      total++;
      const x = Math.round(cx + dx);
      const y = Math.round(cy + dy);
      if (x >= 0 && x < width && y >= 0 && y < height && mask[y * width + x] === 1) ink++;
    }
  }
  return total ? ink / total : 0;
}

// Fraction of black pixels in an annulus (ring) between r1 and r2.
function annulusFill(mask: Uint8Array, width: number, height: number, cx: number, cy: number, r1: number, r2: number): number {
  let ink = 0;
  let total = 0;
  const ri = Math.ceil(r2);
  const a = r1 * r1;
  const b = r2 * r2;
  for (let dy = -ri; dy <= ri; dy++) {
    for (let dx = -ri; dx <= ri; dx++) {
      const d2 = dx * dx + dy * dy;
      if (d2 < a || d2 > b) continue;
      total++;
      const x = Math.round(cx + dx);
      const y = Math.round(cy + dy);
      if (x >= 0 && x < width && y >= 0 && y < height && mask[y * width + x] === 1) ink++;
    }
  }
  return total ? ink / total : 0;
}

function rectFill(mask: Uint8Array, width: number, height: number, x1: number, y1: number, x2: number, y2: number): number {
  let ink = 0;
  let total = 0;
  for (let y = clamp(Math.round(y1), 0, height - 1); y <= clamp(Math.round(y2), 0, height - 1); y++) {
    for (let x = clamp(Math.round(x1), 0, width - 1); x <= clamp(Math.round(x2), 0, width - 1); x++) {
      total++;
      ink += mask[y * width + x];
    }
  }
  return total ? ink / total : 0;
}

function hasCompleteOvalRim(mask: Uint8Array, width: number, height: number, cx: number, cy: number, spacing: number): boolean {
  const top = rectFill(mask, width, height, cx - spacing * 0.48, cy - spacing * 0.62, cx + spacing * 0.48, cy - spacing * 0.26);
  const bottom = rectFill(mask, width, height, cx - spacing * 0.48, cy + spacing * 0.26, cx + spacing * 0.48, cy + spacing * 0.62);
  const left = rectFill(mask, width, height, cx - spacing * 0.76, cy - spacing * 0.30, cx - spacing * 0.42, cy + spacing * 0.30);
  const right = rectFill(mask, width, height, cx + spacing * 0.42, cy - spacing * 0.30, cx + spacing * 0.76, cy + spacing * 0.30);
  return top > 0.10 && bottom > 0.10 && left > 0.10 && right > 0.10;
}

// Classify against both masks. Original preserves the rim; cleaned reveals the open
// center of hollow heads that sit directly on a staff line.
function classifyNoteheadShape(
  original: Uint8Array,
  cleaned: Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  spacing: number,
): 'filled' | 'hollow' | null {
  const originalCore = diskFill(original, width, height, cx, cy, spacing * 0.34);
  const cleanedCore = diskFill(cleaned, width, height, cx, cy, spacing * 0.34);
  const originalRing = annulusFill(original, width, height, cx, cy, spacing * 0.38, spacing * 0.64);
  const cleanedRing = annulusFill(cleaned, width, height, cx, cy, spacing * 0.38, spacing * 0.64);

  if (cleanedCore < 0.48 && Math.max(originalRing, cleanedRing) > 0.16) return 'hollow';
  if (originalCore > 0.58 || cleanedCore > 0.58) return 'filled';
  return null;
}

function hasVerticalStem(mask: Uint8Array, width: number, height: number, cx: number, cy: number, spacing: number): boolean {
  const headRadius = spacing * 0.55;
  const xRadius = Math.max(1, Math.round(spacing * 0.22));
  const minRun = Math.max(3, Math.round(spacing * 1.15));
  for (const side of [-1, 1]) {
    const centerX = Math.round(cx + side * headRadius);
    for (let x = centerX - xRadius; x <= centerX + xRadius; x++) {
      let run = 0;
      let longest = 0;
      for (let y = Math.max(0, Math.round(cy - spacing * 3)); y <= Math.min(height - 1, Math.round(cy + spacing * 3)); y++) {
        if (Math.abs(y - cy) <= spacing * 0.55) continue;
        if (x >= 0 && x < width && mask[y * width + x]) {
          run++;
          longest = Math.max(longest, run);
        } else {
          run = 0;
        }
      }
      if (longest >= minRun) return true;
    }
  }
  return false;
}

function detectNoteheadsTemplate(
  original: Uint8Array,
  cleaned: Uint8Array,
  width: number,
  height: number,
  staff: StaffLines,
  bounds: MeasureBounds,
  staffIndex: number,
  debug: ImageOmrDebug,
): { x: number; y: number; step: number; score: number; hollow: boolean; hasStem: boolean }[] {
  const spacing = staff.spacing;
  const { filled, hollow } = getNoteheadTemplates(spacing);

  // TUNE: pitch range. -6 = 3 ledger lines below; 14 = 3 above.
  const MIN_STEP = -6;
  const MAX_STEP = 14;
  // TUNE: horizontal sample step. 0.2*spacing → ~6 samples per notehead width.
  const xStep = Math.max(1.5, spacing * 0.2);
  // TUNE: NCC accept thresholds. Filled heads correlate higher than hollow.
  const FILLED_MIN = 0.35;
  const HOLLOW_MIN = 0.30;
  // TUNE: 2D NMS radii. x: keeps adjacent melody notes (~1.5 spacing apart) separate.
  //       y: 0.55*spacing means notes a 3rd apart (1.0 spacing) survive; a 2nd (0.5) merges.
  const nmsX = spacing * 0.85;
  const nmsY = spacing * 0.55;

  // Clefs and time signatures usually end within six staff spaces. A wider fixed
  // exclusion drops valid first notes in compact or cropped images.
  const clefEnd = staff.x1 + spacing * 6;
  const xStart = Math.max(bounds.x1, clefEnd) + spacing * 0.4;
  const xEnd = bounds.x2 - spacing * 0.4;

  type Cand = { x: number; y: number; step: number; score: number; hollow: boolean; forcedWhole?: boolean };
  const raw: Cand[] = [];

  // No vertical-coverage column skip: a below/above-staff note's stem runs through
  // the staff and would falsely read as a barline. NCC already rejects thin vertical
  // lines (barlines, stems) since they correlate poorly with the notehead ellipse.
  for (let x = xStart; x <= xEnd; x += xStep) {
    for (let step = MIN_STEP; step <= MAX_STEP; step++) {
      const y = staffBottomAtX(staff, x) - step * (spacing / 2);
      if (y < 0 || y >= height) continue;
      const sf = nccScore(cleaned, width, height, x, y, filled);
      const sh = nccScore(cleaned, width, height, x, y, hollow);
      const isHollow = sh > sf;
      const score = isHollow ? sh : sf;
      if (debug.omrCounts && score > debug.omrCounts.maxNcc) debug.omrCounts.maxNcc = score;
      const insideStaffBand = step >= -1 && step <= 9;
      if (
        insideStaffBand
        && sh >= 0.15
        && !hasVerticalStem(original, width, height, x, y, spacing)
        && hasCompleteOvalRim(cleaned, width, height, x, y, spacing)
      ) {
        raw.push({ x, y, step, score: Math.max(score, HOLLOW_MIN), hollow: true, forcedWhole: true });
        continue;
      }
      const gate = isHollow ? HOLLOW_MIN : FILLED_MIN;
      if (score < gate) {
        // near-miss: scored decently but below gate
        if (debug.omrCounts && score >= gate - 0.1) debug.omrCounts.gateRej++;
        continue;
      }
      if (isBeamOrFlag(cleaned, width, height, x, y, spacing)) {
        if (debug.omrCounts) debug.omrCounts.beamRej++;
        continue;
      }
      raw.push({ x, y, step, score, hollow: isHollow });
    }
  }

  raw.sort((a, b) => b.score - a.score);
  const nmsKept: Cand[] = [];
  for (const c of raw) {
    if (nmsKept.some(k => Math.abs(k.x - c.x) <= nmsX && Math.abs(k.y - c.y) <= nmsY)) continue;
    nmsKept.push(c);
  }
  const kept = nmsKept.flatMap(c => {
    const shape = c.forcedWhole ? 'hollow' : classifyNoteheadShape(original, cleaned, width, height, c.x, c.y, spacing);
    if (!shape) return [];
    return [{
      ...c,
      hollow: shape === 'hollow',
      hasStem: hasVerticalStem(original, width, height, c.x, c.y, spacing),
    }];
  });
  if (debug.omrCounts) debug.omrCounts.shapeRej += nmsKept.length - kept.length;

  if (debug.omrCounts) {
    debug.omrCounts.raw += raw.length;
    debug.omrCounts.afterNms += kept.length;
    for (const c of kept) {
      if (c.score >= 0.55) debug.omrCounts.bands[2]++;
      else if (c.score >= 0.45) debug.omrCounts.bands[1]++;
      else debug.omrCounts.bands[0]++;
    }
  }
  for (const c of kept) {
    debug.candidates?.push({ staffIndex, x: c.x, y: c.y, score: Math.round(c.score * 100), status: 'accepted_direct' });
    const tw = filled.w;
    const th = filled.h;
    debug.components?.push({ staffIndex, x: c.x - tw / 2, y: c.y - th / 2, w: tw, h: th, hasStem: false });
  }
  return kept;
}

function recognizeMeasure(
  original: Uint8Array,
  cleaned: Uint8Array,
  width: number,
  height: number,
  staff: StaffLines,
  clef: Clef,
  bounds: MeasureBounds,
  components: Component[],
  staffIndex: number,
  debug: ImageOmrDebug,
): RecognizedNote[] {
  const spacing = staff.spacing;
  const heads = detectNoteheadsTemplate(original, cleaned, width, height, staff, bounds, staffIndex, debug);

  const notes: RecognizedNote[] = [];
  for (const head of heads) {
    const x = head.x;
    const step = head.step;
    const y = staffBottomAtX(staff, x) - step * (spacing / 2);
    const pitch = stepToNote(step, clef);
    notes.push({
      id: genId(),
      noteName: pitch.name,
      accidental: '' as Accidental,
      octave: pitch.octave,
      duration: head.hollow ? (head.hasStem ? '2' : '1') : '4',
      dotted: hasDotAt(components, x, y, staff),
      isRest: false,
      chord: false,
      x,
      y,
      score: head.score,
    });
  }

  notes.sort((a, b) => a.x - b.x || a.y - b.y);
  const cappedNotes = capOnsetStacks(notes, spacing);
  let lastOnsetX = -Infinity;
  for (const note of cappedNotes) {
    if (!note.isRest && Math.abs(note.x - lastOnsetX) <= spacing * 0.75) {
      note.chord = true;
    } else {
      lastOnsetX = note.x;
    }
  }
  if (debug.omrCounts) debug.omrCounts.final += cappedNotes.length;
  return cappedNotes;
}

function isBeamOrFlag(mask: Uint8Array, width: number, height: number, cx: number, cy: number, spacing: number): boolean {
  // Thin horizontal band beyond the notehead body. Inner edge at 0.8*spacing keeps the
  // window OUTSIDE the head (half-width ~0.6*spacing) so a note never rejects itself.
  const ry = Math.max(1, Math.round(spacing * 0.12));
  const inner = spacing * 0.8;
  const outer = spacing * 1.5;

  let leftCount = 0;
  let rightCount = 0;

  const xLeftStart = clamp(Math.round(cx - outer), 0, width - 1);
  const xLeftEnd = clamp(Math.round(cx - inner), 0, width - 1);
  const xRightStart = clamp(Math.round(cx + inner), 0, width - 1);
  const xRightEnd = clamp(Math.round(cx + outer), 0, width - 1);

  for (let y = clamp(Math.round(cy - ry), 0, height - 1); y <= clamp(Math.round(cy + ry), 0, height - 1); y++) {
    for (let x = xLeftStart; x <= xLeftEnd; x++) {
      if (mask[y * width + x] === 1) leftCount++;
    }
    for (let x = xRightStart; x <= xRightEnd; x++) {
      if (mask[y * width + x] === 1) rightCount++;
    }
  }

  const leftMax = (xLeftEnd - xLeftStart + 1) * (2 * ry + 1);
  const rightMax = (xRightEnd - xRightStart + 1) * (2 * ry + 1);
  const leftDensity = leftMax > 0 ? leftCount / leftMax : 0;
  const rightDensity = rightMax > 0 ? rightCount / rightMax : 0;

  // Require dense horizontal ink on BOTH sides — a true beam runs through the position.
  // A lone neighboring notehead (one side only) no longer triggers rejection.
  return leftDensity > 0.6 && rightDensity > 0.6;
}

type NoteheadTemplate = { w: number; h: number; data: Float32Array; mean: number; norm: number };
const templateCache = new Map<number, { filled: NoteheadTemplate; hollow: NoteheadTemplate }>();

function buildNoteheadTemplate(w: number, h: number, hollow: boolean): NoteheadTemplate {
  const data = new Float32Array(w * h);
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  const rx = w / 2;
  const ry = h / 2;
  const innerScale = 0.5; // hollow cavity radius as fraction of outer
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = (x - cx) / rx;
      const ny = (y - cy) / ry;
      let v = 0;
      if (nx * nx + ny * ny <= 1) {
        if (hollow) {
          const ix = (x - cx) / (rx * innerScale);
          const iy = (y - cy) / (ry * innerScale);
          v = ix * ix + iy * iy <= 1 ? 0 : 1; // ring only
        } else {
          v = 1;
        }
      }
      data[y * w + x] = v;
    }
  }
  let sum = 0;
  for (let i = 0; i < data.length; i++) sum += data[i];
  const mean = sum / data.length;
  let norm = 0;
  for (let i = 0; i < data.length; i++) {
    const d = data[i] - mean;
    norm += d * d;
  }
  norm = Math.sqrt(norm) || 1;
  return { w, h, data, mean, norm };
}

function getNoteheadTemplates(spacing: number): { filled: NoteheadTemplate; hollow: NoteheadTemplate } {
  const key = Math.round(spacing);
  const cached = templateCache.get(key);
  if (cached) return cached;
  // Force odd dimensions so the template has a true center pixel.
  const w = Math.max(3, Math.round(spacing * 1.25) | 1);
  const h = Math.max(3, Math.round(spacing * 0.95) | 1);
  const templates = { filled: buildNoteheadTemplate(w, h, false), hollow: buildNoteheadTemplate(w, h, true) };
  templateCache.set(key, templates);
  return templates;
}

// Normalized cross-correlation (0..1) of the cleaned-mask patch centered at (cx,cy) vs template.
function nccScore(mask: Uint8Array, width: number, height: number, cx: number, cy: number, tpl: NoteheadTemplate): number {
  const w = tpl.w;
  const h = tpl.h;
  const x0 = Math.round(cx) - (w >> 1);
  const y0 = Math.round(cy) - (h >> 1);
  const patch = new Float32Array(w * h);
  let sum = 0;
  for (let j = 0; j < h; j++) {
    const yy = y0 + j;
    for (let i = 0; i < w; i++) {
      const xx = x0 + i;
      const v = xx >= 0 && xx < width && yy >= 0 && yy < height ? mask[yy * width + xx] : 0;
      patch[j * w + i] = v;
      sum += v;
    }
  }
  const mean = sum / (w * h);
  let num = 0;
  let patchNorm = 0;
  for (let k = 0; k < w * h; k++) {
    const pd = patch[k] - mean;
    num += pd * (tpl.data[k] - tpl.mean);
    patchNorm += pd * pd;
  }
  const denom = Math.sqrt(patchNorm) * tpl.norm;
  return denom > 1e-6 ? num / denom : 0;
}

function capOnsetStacks(notes: RecognizedNote[], spacing: number): RecognizedNote[] {
  const capped: RecognizedNote[] = [];
  let i = 0;
  while (i < notes.length) {
    const group = [notes[i]];
    let j = i + 1;
    // TUNE: Max horizontal distance to group notes into same chord onset. Increase (1.1) for widely spaced chord noteheads; decrease (0.6) if adjacent melody notes get merged into chords.
    while (j < notes.length && Math.abs(notes[j].x - notes[i].x) <= spacing * 0.85) {
      group.push(notes[j]);
      j++;
    }

    const byPitch = new Map<string, RecognizedNote>();
    for (const note of group) {
      const key = `${note.noteName}${note.octave}`;
      const prev = byPitch.get(key);
      if (!prev || note.score > prev.score) byPitch.set(key, note);
    }

    capped.push(
      ...[...byPitch.values()]
        .sort((a, b) => b.score - a.score)
        // TUNE: Max notes per onset (chord size). Increase to 4 for piano/SATB scores; keep at 2 for single-voice parts.
        .slice(0, 2)
        .sort((a, b) => a.y - b.y)
    );
    i = j;
  }

  return capped.sort((a, b) => a.x - b.x || a.y - b.y);
}

function hasDotAt(components: Component[], cx: number, cy: number, staff: StaffLines): boolean {
  const spacing = staff.spacing;
  return components.some(c =>
    isDot(c, spacing) &&
    c.cx > cx + spacing * 0.4 &&
    c.cx < cx + spacing * 2.0 &&
    Math.abs(c.cy - cy) <= spacing * 0.75
  );
}

function isDot(component: Component, spacing: number): boolean {
  return component.w >= spacing * 0.08
    && component.w <= spacing * 0.65
    && component.h >= spacing * 0.08
    && component.h <= spacing * 0.65
    && component.area >= 1.5;
}

function hasRepeatDots(components: Component[], staff: StaffLines, bounds: MeasureBounds, side: 'start' | 'end'): boolean {
  const spacing = staff.spacing;
  const xEdge = side === 'start' ? bounds.x1 : bounds.x2;
  const nearDots = components.filter(component => {
    const xOk = side === 'start'
      ? component.cx >= xEdge && component.cx <= xEdge + spacing * 1.4
      : component.cx <= xEdge && component.cx >= xEdge - spacing * 1.4;
    const yOk = component.cy >= staff.lines[1] && component.cy <= staff.lines[3];
    return xOk && yOk && isDot(component, spacing);
  });
  return nearDots.length >= 2;
}

function stepToNote(step: number, clef: Clef): { name: NoteName; octave: number } {
  const diatonic = (clef === 'bass' ? 18 : 30) + step;
  const name = NOTE_ORDER[((diatonic % 7) + 7) % 7];
  const octave = Math.floor(diatonic / 7);
  return { name, octave };
}

function connectedComponents(mask: Uint8Array, width: number, height: number, region: { x1: number; x2: number; y1: number; y2: number }): Component[] {
  const visited = new Uint8Array(mask.length);
  const components: Component[] = [];
  let id = 1;

  for (let y = region.y1; y <= region.y2; y++) {
    for (let x = region.x1; x <= region.x2; x++) {
      const index = y * width + x;
      if (!mask[index] || visited[index]) continue;

      const queue = [index];
      visited[index] = 1;
      let q = 0;
      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let area = 0;
      let sumX = 0;
      let sumY = 0;

      while (q < queue.length) {
        const current = queue[q++];
        const cx = current % width;
        const cy = Math.floor(current / width);
        area++;
        sumX += cx;
        sumY += cy;
        minX = Math.min(minX, cx);
        maxX = Math.max(maxX, cx);
        minY = Math.min(minY, cy);
        maxY = Math.max(maxY, cy);

        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < region.x1 || nx > region.x2 || ny < region.y1 || ny > region.y2) continue;
            const next = ny * width + nx;
            if (!mask[next] || visited[next]) continue;
            visited[next] = 1;
            queue.push(next);
          }
        }
      }

      components.push({
        id: id++,
        x: minX,
        y: minY,
        w: maxX - minX + 1,
        h: maxY - minY + 1,
        area,
        cx: sumX / area,
        cy: sumY / area,
      });
    }
  }

  return components;
}

function groupIndexes(values: boolean[]): Array<{ start: number; end: number }> {
  const groups: Array<{ start: number; end: number }> = [];
  let start = -1;
  for (let i = 0; i <= values.length; i++) {
    if (i < values.length && values[i]) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      groups.push({ start, end: i - 1 });
      start = -1;
    }
  }
  return groups;
}

function weightedCenter(values: number[], start: number, end: number): number {
  let sum = 0;
  let weight = 0;
  for (let i = start; i <= end; i++) {
    sum += i * values[i];
    weight += values[i];
  }
  return weight ? sum / weight : (start + end) / 2;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
