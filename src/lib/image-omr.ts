import {
  type Accidental,
  type Clef,
  type Duration,
  type Measure,
  type Note,
  type NoteName,
  type Sheet,
  type Staff,
  genId,
  normalizeChordFlags,
} from './music';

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
  sheet: Sheet;
  stats: ImageOmrStats;
  debug: ImageOmrDebug;
  debugOverlayUrl?: string;
  sourceImageUrl?: string;
}

export interface ImageOmrDebug {
  width: number;
  height: number;
  staves: ImageOmrDebugStaff[];
  measures: ImageOmrDebugMeasure[];
  notes: ImageOmrDebugNote[];
}

export interface ImageOmrDebugStaff {
  index: number;
  clef: Clef;
  lines: number[];
  slopes: number[];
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
const DEFAULT_TIME_SIGNATURE: [number, number] = [4, 4];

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
  const result = recognizeImageData(image, file.name.replace(/\.[^.]+$/, '') || 'Imported scan');
  result.debugOverlayUrl = await createDebugOverlayUrl(canvas, result.debug);
  result.sourceImageUrl = canvas.toDataURL('image/png');
  return result;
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

export function recognizeBinaryMask(mask: Uint8Array, width: number, height: number, title = 'Imported scan'): ImageOmrResult {
  const warnings: string[] = [];
  const debug: ImageOmrDebug = { width, height, staves: [], measures: [], notes: [] };
  const staffLines = findStaffLines(mask, width, height);

  if (staffLines.length === 0) {
    warnings.push('No staff lines were detected.');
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

  const staves = buildStavesFromRows(rows);
  const safeStaves = staves.length ? staves : [{ id: genId(), clef: 'treble' as const, measures: [{ id: genId(), notes: [] }] }];
  const sheet: Sheet = {
    id: genId(),
    title,
    timeSignature: DEFAULT_TIME_SIGNATURE,
    keySignature: 0,
    tempo: 120,
    staves: safeStaves,
  };

  const bassRows = rows.filter(row => row.clef === 'bass').length;
  if (bassRows > 0) {
    warnings.push(`Detected ${bassRows} bass clef ${bassRows === 1 ? 'staff' : 'staves'}.`);
  }
  if (staffLines.length > safeStaves.length) {
    warnings.push('Repeated staff rows with the same clef were appended into one staff.');
  }
  warnings.push('Key signature, accidentals, ties, slurs, lyrics, and dynamics are not recognized yet.');

  return {
    sheet,
    stats: {
      stavesDetected: staffLines.length,
      measuresDetected: safeStaves.reduce((sum, staff) => sum + staff.measures.length, 0),
      notesDetected: safeStaves.reduce((staffSum, staff) => staffSum + staff.measures.reduce((sum, measure) => sum + measure.notes.length, 0), 0),
      warnings,
    },
    debug,
  };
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

function findStaffLines(mask: Uint8Array, width: number, height: number): StaffLines[] {
  const rough = detectStavesWithSlope(mask, width, height, 0);
  const allSlopes = rough.flatMap(s => s.slopes ?? []);
  if (allSlopes.length === 0) return rough;
  const meanSlope = allSlopes.reduce((a, b) => a + b, 0) / allSlopes.length;
  if (Math.abs(meanSlope) <= 0.005) return rough;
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
  const threshold = Math.max(40, maxSignal * (useScores ? 0.17 : 0.38));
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

  for (let fifthIndex = startIndex + 4; fifthIndex < maxLookahead; fifthIndex++) {
    const spacing = (centers[fifthIndex] - start) / 4;
    if (spacing < 4 || spacing > 60) continue;

    const tolerance = Math.max(2.5, spacing * 0.36);
    const lines = [start];
    let nextSearch = startIndex + 1;
    let error = 0;

    for (let n = 1; n < 5; n++) {
      const expected = start + spacing * n;
      let foundIndex = -1;
      let foundError = Infinity;
      while (nextSearch < centers.length && centers[nextSearch] < expected - tolerance) nextSearch++;
      for (let j = nextSearch; j < centers.length && centers[j] <= expected + tolerance; j++) {
        const e = Math.abs(centers[j] - expected);
        if (e < foundError) {
          foundError = e;
          foundIndex = j;
        }
      }
      if (foundIndex < 0) break;
      lines.push(centers[foundIndex]);
      error += foundError;
      nextSearch = foundIndex + 1;
    }

    if (lines.length !== 5) continue;
    if (!best || error < best.error) best = { lines, nextIndex: nextSearch, error };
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

function buildStavesFromRows(rows: RecognizedStaffRow[]): Staff[] {
  return rows.map(row => ({
    id: genId(),
    clef: row.clef,
    measures: row.measures.length ? row.measures : [{ id: genId(), notes: [] }],
  }));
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
  const cleaned = removeStaffLines(mask, width, height, staff.lines, lineRadius);
  const bars = findBarlines(mask, width, height, staff);
  const bounds = measureBounds(staff, bars);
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
    const notes = recognizeMeasure(mask, cleaned, width, height, staff, clef, bound, measureComponents);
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
    })));
    const measure: Measure = {
      id: genId(),
      notes: normalizeChordFlags(notes.map(({ x, y, score, ...note }) => note)),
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

function recognizeMeasure(
  original: Uint8Array,
  cleaned: Uint8Array,
  width: number,
  height: number,
  staff: StaffLines,
  clef: Clef,
  bounds: MeasureBounds,
  components: Component[],
): RecognizedNote[] {
  const spacing = staff.spacing;
  const componentNoteheads = mergeNoteheadFragments(
    components
      .filter(component =>
        component.cy >= staff.lines[0] - spacing * 1.6
        && component.cy <= staff.lines[4] + spacing * 1.6
        && (isNotehead(component, spacing) || isNoteheadFragment(component, spacing))
      )
      .sort((a, b) => a.cx - b.cx || a.cy - b.cy),
    spacing,
  );
  const stemAttached = detectStemAttachedNoteheads(cleaned, width, height, staff, components, componentNoteheads);
  const noteheads = [...componentNoteheads, ...stemAttached].sort((a, b) => a.cx - b.cx || a.cy - b.cy);
  const used = new Set<number>();
  const notes: RecognizedNote[] = [];

  for (const head of noteheads) {
    if (used.has(head.id)) continue;
    for (const id of head.ids ?? [head.id]) used.add(id);
    const center = { x: head.cx, y: head.cy };
    const duration: Duration = '4';
    const dotted = hasDot(components, head, staff);
    const localBottom = staffBottomAtX(staff, center.x);
    const pitch = stepToNote(Math.round((localBottom - center.y) / (spacing / 2)) - 1, clef);

    notes.push({
      id: genId(),
      noteName: pitch.name,
      accidental: '' as Accidental,
      octave: pitch.octave,
      duration,
      dotted,
      isRest: false,
      chord: false,
      x: center.x,
      y: center.y,
      score: head.area,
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

  void original;
  void cleaned;
  void width;
  void height;
  void bounds;
  return cappedNotes;
}

function detectStemAttachedNoteheads(
  cleaned: Uint8Array,
  width: number,
  height: number,
  staff: StaffLines,
  components: Component[],
  existing: Component[],
): Component[] {
  const spacing = staff.spacing;
  const added: Component[] = [];
  let id = 200000;

  for (const component of components) {
    if (component.cy < staff.lines[0] - spacing * 1.7 || component.cy > staff.lines[4] + spacing * 1.7) continue;
    if (component.h < spacing * 1.25 || component.h > spacing * 5.2) continue;
    if (component.w < spacing * 0.28 || component.w > spacing * 1.65) continue;
    if (existing.some(item => Math.abs(item.cx - component.cx) <= spacing * 0.72 && Math.abs(item.cy - component.cy) <= spacing * 1.1)) continue;

    let bestY = component.cy;
    let bestScore = 0;
    for (let step = -2; step <= 11; step++) {
      const y = staffBottomAtX(staff, component.cx) - step * (spacing / 2);
      if (y < component.y - spacing * 0.5 || y > component.y + component.h + spacing * 0.5) continue;
      const score = ovalScore(cleaned, width, height, component.cx, y, spacing * 0.58, spacing * 0.36);
      if (score > bestScore) {
        bestScore = score;
        bestY = y;
      }
    }

    if (bestScore < Math.max(5, spacing * spacing * 0.1)) continue;
    if ([...existing, ...added].some(item => Math.abs(item.cx - component.cx) <= spacing * 0.72 && Math.abs(item.cy - bestY) <= spacing * 0.72)) continue;

    added.push({
      id: id++,
      x: component.cx - spacing * 0.58,
      y: bestY - spacing * 0.36,
      w: spacing * 1.16,
      h: spacing * 0.72,
      area: bestScore,
      cx: component.cx,
      cy: bestY,
    });
  }

  return added;
}

function ovalScore(mask: Uint8Array, width: number, height: number, cx: number, cy: number, rx: number, ry: number): number {
  let score = 0;
  const x1 = clamp(Math.round(cx - rx), 0, width - 1);
  const x2 = clamp(Math.round(cx + rx), 0, width - 1);
  const y1 = clamp(Math.round(cy - ry), 0, height - 1);
  const y2 = clamp(Math.round(cy + ry), 0, height - 1);
  for (let y = y1; y <= y2; y++) {
    for (let x = x1; x <= x2; x++) {
      const nx = (x - cx) / rx;
      const ny = (y - cy) / ry;
      if (nx * nx + ny * ny <= 1) score += mask[y * width + x];
    }
  }
  return score;
}

function capOnsetStacks(notes: RecognizedNote[], spacing: number): RecognizedNote[] {
  const capped: RecognizedNote[] = [];
  let i = 0;
  while (i < notes.length) {
    const group = [notes[i]];
    let j = i + 1;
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
        .slice(0, 2)
        .sort((a, b) => a.y - b.y)
    );
    i = j;
  }

  return capped.sort((a, b) => a.x - b.x || a.y - b.y);
}

function isNotehead(component: Component, spacing: number): boolean {
  const aspect = component.w / Math.max(1, component.h);
  return component.w >= spacing * 0.42
    && component.w <= spacing * 2.05
    && component.h >= spacing * 0.22
    && component.h <= spacing * 1.25
    && component.area >= spacing * spacing * 0.07
    && aspect >= 0.65
    && aspect <= 4.4;
}

function isNoteheadFragment(component: Component, spacing: number): boolean {
  const aspect = component.w / Math.max(1, component.h);
  return component.w >= spacing * 0.36
    && component.w <= spacing * 2.1
    && component.h >= spacing * 0.12
    && component.h <= spacing * 0.75
    && component.area >= spacing * spacing * 0.035
    && aspect >= 0.9
    && aspect <= 7;
}

function mergeNoteheadFragments(noteheads: Component[], spacing: number): Component[] {
  const merged: Component[] = [];
  const used = new Set<number>();

  for (let i = 0; i < noteheads.length; i++) {
    if (used.has(i)) continue;
    const group = [noteheads[i]];
    used.add(i);

    for (let j = i + 1; j < noteheads.length; j++) {
      if (used.has(j)) continue;
      const candidate = noteheads[j];
      const closeX = Math.abs(candidate.cx - group[0].cx) <= spacing * 0.45;
      const closeY = Math.abs(candidate.cy - group[0].cy) <= spacing * 0.9;
      if (closeX && closeY) {
        group.push(candidate);
        used.add(j);
      }
    }

    if (group.length === 1) {
      merged.push(group[0]);
      continue;
    }

    const x = Math.min(...group.map(component => component.x));
    const y = Math.min(...group.map(component => component.y));
    const maxX = Math.max(...group.map(component => component.x + component.w - 1));
    const maxY = Math.max(...group.map(component => component.y + component.h - 1));
    const area = group.reduce((sum, component) => sum + component.area, 0);
    merged.push({
      id: group[0].id,
      ids: group.flatMap(component => component.ids ?? [component.id]),
      x,
      y,
      w: maxX - x + 1,
      h: maxY - y + 1,
      area,
      cx: group.reduce((sum, component) => sum + component.cx * component.area, 0) / area,
      cy: group.reduce((sum, component) => sum + component.cy * component.area, 0) / area,
    });
  }

  return merged.sort((a, b) => a.cx - b.cx || a.cy - b.cy);
}

function refineNoteheadCenter(mask: Uint8Array, width: number, height: number, head: Component, staff: StaffLines): { x: number; y: number } {
  const spacing = staff.spacing;
  const x1 = clamp(Math.round(head.cx - spacing), 0, width - 1);
  const x2 = clamp(Math.round(head.cx + spacing), 0, width - 1);
  const y1 = clamp(Math.round(head.cy - spacing * 1.2), 0, height - 1);
  const y2 = clamp(Math.round(head.cy + spacing * 1.2), 0, height - 1);
  let sumX = 0;
  let sumY = 0;
  let count = 0;

  for (let y = y1; y <= y2; y++) {
    for (let x = x1; x <= x2; x++) {
      if (!mask[y * width + x]) continue;
      const nearStem = Math.abs(x - head.x) <= 1 || Math.abs(x - (head.x + head.w - 1)) <= 1;
      if (nearStem && Math.abs(y - head.cy) > spacing * 0.45) continue;
      sumX += x;
      sumY += y;
      count++;
    }
  }

  return count ? { x: sumX / count, y: sumY / count } : { x: head.cx, y: head.cy };
}

function hasOpenCenter(mask: Uint8Array, width: number, height: number, head: Component): boolean {
  const x1 = clamp(Math.round(head.x + head.w * 0.32), 0, width - 1);
  const x2 = clamp(Math.round(head.x + head.w * 0.68), 0, width - 1);
  const y1 = clamp(Math.round(head.y + head.h * 0.32), 0, height - 1);
  const y2 = clamp(Math.round(head.y + head.h * 0.68), 0, height - 1);
  let black = 0;
  let total = 0;
  for (let y = y1; y <= y2; y++) {
    for (let x = x1; x <= x2; x++) {
      black += mask[y * width + x];
      total++;
    }
  }
  return total > 0 && black / total < 0.36;
}

function noteheadCenterDensity(mask: Uint8Array, width: number, height: number, head: Component): number {
  const x1 = clamp(Math.round(head.x + head.w * 0.35), 0, width - 1);
  const x2 = clamp(Math.round(head.x + head.w * 0.65), 0, width - 1);
  const y1 = clamp(Math.round(head.y + head.h * 0.35), 0, height - 1);
  const y2 = clamp(Math.round(head.y + head.h * 0.65), 0, height - 1);
  let black = 0;
  let total = 0;
  for (let y = y1; y <= y2; y++) {
    for (let x = x1; x <= x2; x++) {
      black += mask[y * width + x];
      total++;
    }
  }
  return total ? black / total : 0;
}

function findStem(mask: Uint8Array, width: number, height: number, head: Component, staff: StaffLines): null | {
  x: number;
  y1: number;
  y2: number;
  direction: 'up' | 'down';
} {
  const spacing = staff.spacing;
  const x1 = clamp(Math.round(head.x - spacing * 1.1), 0, width - 1);
  const x2 = clamp(Math.round(head.x + head.w + spacing * 1.1), 0, width - 1);
  const y1 = clamp(Math.round(staff.lines[0] - spacing * 3), 0, height - 1);
  const y2 = clamp(Math.round(staff.lines[4] + spacing * 3), 0, height - 1);
  let best: { x: number; y1: number; y2: number; length: number; hits: number } | null = null;
  const maxGap = Math.max(1, Math.round(spacing * 0.45));

  for (let x = x1; x <= x2; x++) {
    let runStart = -1;
    let lastInk = -1;
    let hits = 0;
    for (let y = y1; y <= y2 + 1; y++) {
      const black = y <= y2 && mask[y * width + x] === 1;
      if (black) {
        if (runStart < 0) runStart = y;
        lastInk = y;
        hits++;
        continue;
      }

      const gapTooLarge = runStart >= 0 && lastInk >= 0 && y - lastInk > maxGap;
      if ((gapTooLarge || y === y2 + 1) && runStart >= 0) {
        const end = lastInk;
        const length = end - runStart + 1;
        const density = hits / Math.max(1, length);
        if (
          length >= spacing * 1.55
          && hits >= spacing * 1.05
          && density >= 0.18
          && (!best || hits > best.hits || (hits === best.hits && length > best.length))
        ) {
          best = { x, y1: runStart, y2: end, length, hits };
        }
        runStart = -1;
        lastInk = -1;
        hits = 0;
      }
    }
  }

  if (!best) return null;
  return {
    x: best.x,
    y1: best.y1,
    y2: best.y2,
    direction: (best.y1 + best.y2) / 2 < head.cy ? 'up' : 'down',
  };
}

function countBeams(
  mask: Uint8Array,
  width: number,
  height: number,
  stem: { x: number; y1: number; y2: number; direction: 'up' | 'down' },
  staff: StaffLines,
  bounds: MeasureBounds,
): number {
  const spacing = staff.spacing;
  const yCenter = stem.direction === 'up' ? stem.y1 : stem.y2;
  const y1 = clamp(Math.round(yCenter - spacing * 0.55), 0, height - 1);
  const y2 = clamp(Math.round(yCenter + spacing * 0.55), 0, height - 1);
  const x1 = clamp(Math.round(stem.x - spacing * 3.2), 0, width - 1);
  const x2 = clamp(Math.round(stem.x + spacing * 3.2), 0, width - 1);
  const rowHits: boolean[] = [];

  for (let y = y1; y <= y2; y++) {
    let run = 0;
    let best = 0;
    for (let x = x1; x <= x2; x++) {
      if (mask[y * width + x]) {
        run++;
        best = Math.max(best, run);
      } else {
        run = 0;
      }
    }
    rowHits.push(best >= spacing * 1.65);
  }

  const groups = groupIndexes(rowHits).filter(group => group.end - group.start + 1 >= Math.max(2, spacing * 0.18));
  void bounds;
  return Math.min(2, groups.length);
}

function inferDuration(open: boolean, hasStem: boolean, beamCount: number): Duration {
  if (!hasStem) return open ? '1' : '4';
  if (open) return '2';
  if (beamCount >= 2) return '16';
  if (beamCount === 1) return '8';
  return '4';
}

function hasDot(components: Component[], head: Component, staff: StaffLines): boolean {
  const spacing = staff.spacing;
  return components.some(component =>
    isDot(component, spacing)
    && component.cx > head.x + head.w
    && component.cx < head.x + head.w + spacing * 1.8
    && Math.abs(component.cy - head.cy) <= spacing * 0.65
  );
}

function isDot(component: Component, spacing: number): boolean {
  return component.w >= spacing * 0.12
    && component.w <= spacing * 0.62
    && component.h >= spacing * 0.12
    && component.h <= spacing * 0.62
    && component.area >= 2;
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
