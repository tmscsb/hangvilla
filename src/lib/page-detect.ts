/**
 * Auto-detect: a first draft of a traced page, found in the picture itself (no AI).
 *
 * 1. Lighting is flattened and the page cut to ink / paper.
 * 2. Staffs: groups of five evenly spaced horizontal lines, followed across the
 *    page in narrow strips, so tilted and curved staffs are found too.
 * 3. Note heads: filled heads are the solid blobs left after thin lines (staff
 *    lines, stems, beams) are eroded away; hollow heads (half / whole notes) are
 *    the small enclosed holes of paper. Their height on the staff is the pitch.
 * 4. Each head's stem (up / down), the beams or flags at the stem's end
 *    (eighth / sixteenth) and a dot to its right (dotted) give the rhythm.
 * 5. Barlines: thin vertical lines covering exactly the height of one staff.
 *
 * Rests, accidentals, ties and lyrics are not read: the draft is meant to be
 * checked and corrected in the tracer.
 */
import { flattenLighting } from './page-enhance';
import { type ChoirVoice, type Clef, type Duration } from './music';

export interface DetectedStaff {
  /** Left and right ends of the lines (pixels). */
  left: number;
  right: number;
  /** Top line along the staff, left to right (pixels). */
  tops: Array<{ x: number; y: number }>;
  /** Distance between two staff lines (pixels). */
  spacing: number;
}

export interface DetectedHead {
  staff: number;
  x: number;
  y: number;
  /** 0 = bottom line, 8 = top line, half a line spacing per step. */
  step: number;
  hollow: boolean;
  duration: Duration;
  dotted: boolean;
  /** Which stem the head was read with. */
  stem: 'up' | 'down' | 'none';
  /** Heads with the same onset on one staff share a group (chords, two voices). */
  group: number;
}

export interface DetectedBarline {
  staff: number;
  x: number;
}

export interface PageDetection {
  width: number;
  height: number;
  staffs: DetectedStaff[];
  heads: DetectedHead[];
  barlines: DetectedBarline[];
  /**
   * For each staff but the last: a line at the left edge joins it to the next one, as it does
   * the staffs that sound together. (Left out by readings kept from before this was looked at.)
   */
  joined?: boolean[];
}

export interface DetectOptions {
  /** Sharps or flats in the key signature (to skip the clef and key signature at each staff's start), or how many for each staff. */
  keyAccidentals?: number | number[];
}

const INK = 158;

// ─────────────────────────────────────────────────────────── small helpers

class Ink {
  readonly sums: Uint32Array;
  constructor(readonly dark: Uint8Array, readonly width: number, readonly height: number) {
    const stride = width + 1;
    this.sums = new Uint32Array(stride * (height + 1));
    for (let y = 0; y < height; y++) {
      let row = 0;
      for (let x = 0; x < width; x++) {
        row += dark[y * width + x];
        this.sums[(y + 1) * stride + x + 1] = this.sums[y * stride + x + 1] + row;
      }
    }
  }

  at(x: number, y: number): number {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return 0;
    return this.dark[(y | 0) * this.width + (x | 0)];
  }

  /** Ink pixels in [x0, x1) × [y0, y1). */
  count(x0: number, y0: number, x1: number, y1: number): number {
    x0 = Math.max(0, Math.min(this.width, Math.round(x0)));
    x1 = Math.max(0, Math.min(this.width, Math.round(x1)));
    y0 = Math.max(0, Math.min(this.height, Math.round(y0)));
    y1 = Math.max(0, Math.min(this.height, Math.round(y1)));
    if (x1 <= x0 || y1 <= y0) return 0;
    const s = this.width + 1;
    return this.sums[y1 * s + x1] - this.sums[y0 * s + x1] - this.sums[y1 * s + x0] + this.sums[y0 * s + x0];
  }
}

interface Component {
  minX: number; maxX: number; minY: number; maxY: number;
  sumX: number; sumY: number; area: number; touchesEdge: boolean;
}

/** 4-connected components of the pixels where `inside(x, y)` holds, within a box. */
function components(x0: number, y0: number, x1: number, y1: number, inside: (x: number, y: number) => boolean): Component[] {
  const w = x1 - x0;
  const h = y1 - y0;
  if (w <= 0 || h <= 0) return [];
  const label = new Int32Array(w * h).fill(-1);
  const out: Component[] = [];
  const stack: number[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const start = y * w + x;
      if (label[start] !== -1 || !inside(x + x0, y + y0)) continue;
      const comp: Component = { minX: x, maxX: x, minY: y, maxY: y, sumX: 0, sumY: 0, area: 0, touchesEdge: false };
      const id = out.length;
      out.push(comp);
      label[start] = id;
      stack.push(start);
      while (stack.length) {
        const index = stack.pop()!;
        const cx = index % w;
        const cy = (index - cx) / w;
        comp.area += 1;
        comp.sumX += cx;
        comp.sumY += cy;
        if (cx < comp.minX) comp.minX = cx;
        if (cx > comp.maxX) comp.maxX = cx;
        if (cy < comp.minY) comp.minY = cy;
        if (cy > comp.maxY) comp.maxY = cy;
        if (cx === 0 || cy === 0 || cx === w - 1 || cy === h - 1) comp.touchesEdge = true;
        const neighbours = [index - 1, index + 1, index - w, index + w];
        for (let k = 0; k < 4; k++) {
          const next = neighbours[k];
          if (next < 0 || next >= w * h) continue;
          if (k === 0 && cx === 0) continue;
          if (k === 1 && cx === w - 1) continue;
          if (label[next] !== -1) continue;
          const nx = next % w;
          const ny = (next - nx) / w;
          if (!inside(nx + x0, ny + y0)) continue;
          label[next] = id;
          stack.push(next);
        }
      }
    }
  }
  for (const comp of out) {
    comp.minX += x0; comp.maxX += x0; comp.minY += y0; comp.maxY += y0;
    comp.sumX += comp.area * x0; comp.sumY += comp.area * y0;
  }
  return out;
}

function interpolate(points: Array<{ x: number; y: number }>, x: number): number {
  if (x <= points[0].x) return points[0].y;
  for (let i = 1; i < points.length; i++) {
    if (x <= points[i].x) {
      const a = points[i - 1];
      const b = points[i];
      return a.y + ((b.y - a.y) * (x - a.x)) / Math.max(1e-6, b.x - a.x);
    }
  }
  return points[points.length - 1].y;
}

// ─────────────────────────────────────────────────────────── staffs

interface StaffModel extends DetectedStaff {
  top: (x: number) => number;
  /** y of staff line k (0 = top) at x; outside 0..4 for ledger lines. */
  line: (x: number, k: number) => number;
  stepAt: (x: number, y: number) => number;
  yOfStep: (x: number, step: number) => number;
}

function model(staff: DetectedStaff): StaffModel {
  const sp = staff.spacing;
  const top = (x: number) => interpolate(staff.tops, x);
  return {
    ...staff,
    top,
    line: (x, k) => top(x) + k * sp,
    stepAt: (x, y) => (top(x) + 4 * sp - y) / (sp / 2),
    yOfStep: (x, step) => top(x) + 4 * sp - (step * sp) / 2,
  };
}

function findStaffs(ink: Ink): DetectedStaff[] {
  const { width, height } = ink;
  const stripWidth = Math.max(24, Math.round(width / 32));
  const stride = Math.max(8, Math.round(stripWidth / 2));
  type Group = { x: number; top: number; spacing: number };
  const strips: Array<{ x: number; lines: number[] }> = [];

  for (let x0 = 0; x0 + stripWidth <= width; x0 += stride) {
    const lines: number[] = [];
    let runStart = -1;
    for (let y = 0; y <= height; y++) {
      const full = y < height && ink.count(x0, y, x0 + stripWidth, y + 1) > stripWidth * 0.5;
      if (full && runStart < 0) runStart = y;
      if (!full && runStart >= 0) {
        if (y - runStart <= Math.max(6, height / 200)) lines.push((runStart + y - 1) / 2);
        runStart = -1;
      }
    }
    strips.push({ x: x0 + stripWidth / 2, lines });
  }

  // Typical line spacing: the most common gap between neighbouring lines.
  const histogram = new Map<number, number>();
  for (const strip of strips) {
    for (let i = 1; i < strip.lines.length; i++) {
      const gap = Math.round(strip.lines[i] - strip.lines[i - 1]);
      if (gap >= 4 && gap <= Math.max(40, height / 12)) histogram.set(gap, (histogram.get(gap) ?? 0) + 1);
    }
  }
  let spacing = 0;
  let best = 0;
  for (const [gap, count] of histogram) {
    const votes = count + (histogram.get(gap - 1) ?? 0) * 0.5 + (histogram.get(gap + 1) ?? 0) * 0.5;
    if (votes > best) { best = votes; spacing = gap; }
  }
  if (!spacing) return [];

  // Five evenly spaced lines in a strip are one staff there.
  const groups: Array<Group & { strip: number }> = [];
  strips.forEach((strip, index) => {
    const used = new Set<number>();
    for (let i = 0; i < strip.lines.length; i++) {
      if (used.has(i)) continue;
      const chain = [i];
      let last = strip.lines[i];
      for (let j = i + 1; j < strip.lines.length && chain.length < 5; j++) {
        const gap = strip.lines[j] - last;
        if (gap < spacing * 0.75) continue;
        if (gap > spacing * 1.3) break;
        chain.push(j);
        last = strip.lines[j];
      }
      if (chain.length !== 5) continue;
      chain.forEach(k => used.add(k));
      const top = strip.lines[chain[0]];
      groups.push({ x: strip.x, top, spacing: (strip.lines[chain[4]] - top) / 4, strip: index });
    }
  });

  // Follow each staff from strip to strip.
  const tracks: Array<Array<Group & { strip: number }>> = [];
  for (const group of groups.sort((a, b) => a.strip - b.strip || a.top - b.top)) {
    let target: (typeof tracks)[number] | undefined;
    let bestDistance = Infinity;
    for (const track of tracks) {
      const last = track[track.length - 1];
      if (last.strip >= group.strip || group.strip - last.strip > 6) continue;
      const distance = Math.abs(last.top - group.top);
      // Tight: a group one line off (a missed top line, a beam taken for a line) must not join.
      if (distance < spacing * 0.6 && distance < bestDistance) { bestDistance = distance; target = track; }
    }
    if (target) target.push(group);
    else tracks.push([group]);
  }

  const staffs: DetectedStaff[] = [];
  for (const rawTrack of tracks) {
    // Drop strips that disagree with their neighbours (a line off): compare with the median nearby.
    const track = rawTrack.filter((group, index) => {
      const near = rawTrack.slice(Math.max(0, index - 3), index + 4).map(other => other.top).sort((a, b) => a - b);
      return Math.abs(group.top - near[Math.floor(near.length / 2)]) < spacing * 0.4;
    });
    if (track.length < 4 || track[track.length - 1].x - track[0].x < width * 0.15) continue;
    const sp = track.reduce((sum, group) => sum + group.spacing, 0) / track.length;
    const tops = track.map(group => ({ x: group.x, y: group.top }));
    const topAt = (x: number) => interpolate(tops, x);
    // Walk the ends out to where the five lines stop.
    const linesInkAt = (x: number) => {
      let lines = 0;
      for (let k = 0; k < 5; k++) {
        const y = Math.round(topAt(x) + k * sp);
        if (ink.at(x, y) || ink.at(x, y - 1) || ink.at(x, y + 1)) lines += 1;
      }
      return lines;
    };
    const walk = (from: number, direction: 1 | -1) => {
      let x = from;
      let last = from;
      let gap = 0;
      while (x > 0 && x < width - 1 && gap <= sp * 0.6) {
        x += direction;
        if (linesInkAt(x) >= 4) { last = x; gap = 0; } else gap += 1;
      }
      return last;
    };
    const left = walk(track[0].x, -1);
    const right = walk(track[track.length - 1].x, 1);
    staffs.push({ left, right, spacing: sp, tops: [{ x: left, y: topAt(left) }, ...tops.filter(p => p.x > left && p.x < right), { x: right, y: topAt(right) }] });
  }
  // Two tracks over the same lines (one a line off in places): keep the longer one.
  const byLength = staffs.sort((a, b) => (b.right - b.left) - (a.right - a.left));
  const kept: DetectedStaff[] = [];
  for (const staff of byLength) {
    const middle = (staff.left + staff.right) / 2;
    const overlaps = kept.some(other => {
      const at = Math.max(other.left, Math.min(other.right, middle));
      return Math.abs(interpolate(other.tops, at) - interpolate(staff.tops, at)) < other.spacing * 4.5
        && Math.min(other.right, staff.right) > Math.max(other.left, staff.left);
    });
    if (!overlaps) kept.push(staff);
  }
  return joinPieces(ink, kept).sort((a, b) => a.tops[0].y - b.tops[0].y);
}

/**
 * On a tilted or worn page one staff is often found in pieces, side by side, with a stretch
 * between them that was not seen: they are one staff when the lines run on from piece to piece.
 */
function joinPieces(ink: Ink, staffs: DetectedStaff[]): DetectedStaff[] {
  const slope = (staff: DetectedStaff) => (staff.tops[staff.tops.length - 1].y - staff.tops[0].y) / Math.max(1, staff.right - staff.left);
  const runsOn = (a: DetectedStaff, b: DetectedStaff): boolean => {
    const sp = (a.spacing + b.spacing) / 2;
    if (b.left <= a.right || Math.abs(a.spacing - b.spacing) > sp * 0.15) return false;
    const [from, to] = [a.tops[a.tops.length - 1], b.tops[0]];
    // The longer piece knows the page's tilt best.
    const tilt = slope(a.right - a.left > b.right - b.left ? a : b);
    if (Math.abs(from.y + tilt * (to.x - from.x) - to.y) > sp * 0.6) return false;
    // Two staffs printed side by side have paper between them.
    let lined = 0;
    const gap = Math.max(1, Math.round(b.left - a.right));
    for (let step = 0; step < gap; step++) {
      const x = Math.round(a.right) + step;
      const top = from.y + ((to.y - from.y) * (x - from.x)) / Math.max(1, to.x - from.x);
      let lines = 0;
      for (let k = 0; k < 5; k++) if (ink.count(x, top + k * sp - 2, x + 1, top + k * sp + 3)) lines++;
      if (lines >= 3) lined++;
    }
    return lined >= gap * 0.6;
  };

  const joined: DetectedStaff[] = [];
  for (const piece of [...staffs].sort((a, b) => a.left - b.left)) {
    const index = joined.findIndex(staff => runsOn(staff, piece));
    if (index < 0) { joined.push(piece); continue; }
    const before = joined[index];
    const [w1, w2] = [before.right - before.left, piece.right - piece.left];
    joined[index] = {
      left: before.left,
      right: piece.right,
      spacing: (before.spacing * w1 + piece.spacing * w2) / (w1 + w2),
      tops: [...before.tops, ...piece.tops],
    };
  }
  return joined;
}

// ─────────────────────────────────────────────────────────── heads

interface RawHead { x: number; y: number; hollow: boolean }

function findHeads(ink: Ink, staff: StaffModel, startX: number): RawHead[] {
  const sp = staff.spacing;
  const x0 = Math.max(0, Math.round(startX));
  const x1 = Math.min(ink.width, Math.round(staff.right));
  const y0 = Math.max(0, Math.round(Math.min(staff.top(staff.left), staff.top(staff.right)) - 3.6 * sp));
  const y1 = Math.min(ink.height, Math.round(Math.max(staff.top(staff.left), staff.top(staff.right)) + 7.6 * sp));
  const heads: RawHead[] = [];

  // Filled: solid after eroding everything thinner than ~half a line spacing.
  const r = Math.max(2, Math.round(sp * 0.28));
  const box = (2 * r + 1) ** 2;
  const solid = (x: number, y: number) => ink.count(x - r, y - r, x + r + 1, y + r + 1) >= box * 0.93;
  for (const comp of components(x0, y0, x1, y1, solid)) {
    const cw = comp.maxX - comp.minX + 1;
    const ch = comp.maxY - comp.minY + 1;
    if (comp.area < 2) continue;
    const cx = comp.sumX / comp.area;
    const cy = comp.sumY / comp.area;
    if (ch > sp * 2.6 || cw > sp * 2.4) continue; // clefs, beams merged with heads, text
    if (ch > sp * 0.95) {
      // Two heads a third apart, touching.
      heads.push({ x: cx, y: cy - sp / 2, hollow: false }, { x: cx, y: cy + sp / 2, hollow: false });
    } else if (cw > sp * 1.05) {
      // Two heads a second apart, side by side.
      heads.push({ x: comp.minX + cw * 0.27, y: cy, hollow: false }, { x: comp.maxX - cw * 0.27, y: cy, hollow: false });
    } else {
      heads.push({ x: cx, y: cy, hollow: false });
    }
  }

  // Hollow: small enclosed holes of paper.
  const holes = components(x0, y0, x1, y1, (x, y) => !ink.at(x, y)).filter(comp => {
    if (comp.touchesEdge) return false;
    const w = comp.maxX - comp.minX + 1;
    const h = comp.maxY - comp.minY + 1;
    return h <= sp * 0.8 && w <= sp * 1.1 && w >= Math.max(2, sp * 0.2) && comp.area >= Math.max(6, sp * sp * 0.06);
  }).map(comp => ({ x: comp.sumX / comp.area, y: comp.sumY / comp.area, area: comp.area }));
  // A staff line through a hollow head splits its hole in two.
  const merged: Array<{ x: number; y: number; area: number }> = [];
  for (const hole of holes.sort((a, b) => a.y - b.y)) {
    const near = merged.find(other => Math.abs(other.x - hole.x) < sp * 0.45 && Math.abs(other.y - hole.y) < sp * 0.7);
    if (near) {
      const area = near.area + hole.area;
      near.x = (near.x * near.area + hole.x * hole.area) / area;
      near.y = (near.y * near.area + hole.y * hole.area) / area;
      near.area = area;
    } else merged.push({ ...hole });
  }
  const filled = heads.slice();
  for (const hole of merged) {
    // The gap between two filled heads is not a head.
    if (filled.some(head => Math.abs(head.x - hole.x) < sp * 0.9 && Math.abs(head.y - hole.y) < sp * 0.9)) continue;
    // A head has ink all around its hole.
    const around = [[-0.6, 0], [0.6, 0], [0, -0.45], [0, 0.45]].filter(([dx, dy]) => {
      const x = hole.x + dx * sp;
      const y = hole.y + dy * sp;
      return ink.count(x - sp * 0.2, y - sp * 0.2, x + sp * 0.2, y + sp * 0.2) > 0;
    }).length;
    if (around === 4) heads.push({ x: hole.x, y: hole.y, hollow: true });
  }
  return heads;
}

// ─────────────────────────────────────────────────────────── stems, beams, dots

/** Longest vertical run of ink from y in a direction, at any column in [xa, xb]. */
function stemFrom(ink: Ink, xa: number, xb: number, y: number, direction: 1 | -1, maxLength: number, startGap: number): { x: number; length: number } {
  let best = { x: 0, length: 0 };
  for (let x = Math.round(xa); x <= Math.round(xb); x++) {
    let length = 0;
    let gap = 0;
    let started = false;
    for (let step = 0; step < maxLength; step++) {
      // The stem joins the head at its edge, a little away from the head's centre.
      if (ink.at(x, y + direction * step) || ink.at(x + 1, y + direction * step)) { length = step; gap = 0; started = true; } else if (++gap > (started ? 2 : startGap)) break;
    }
    if (length > best.length) best = { x, length };
  }
  return best;
}

/** Beams or flags at a stem's far end: 0 (quarter), 1 (eighth), 2 (sixteenth). */
function beamsAt(ink: Ink, staff: StaffModel, stemX: number, endY: number, direction: 1 | -1): number {
  const sp = staff.spacing;
  const lineRows = (y: number) => {
    for (let k = -6; k <= 10; k++) if (Math.abs(staff.line(stemX, k) - y) <= sp * 0.13) return true;
    return false;
  };
  // How full a short window beside the stem is, on either side (beams leave on either side, flags on the right).
  const fill = (y: number) => {
    const span = Math.max(4, Math.round(sp * 0.9));
    const right = ink.count(stemX + 2, y, stemX + 2 + span, y + 1);
    const left = ink.count(stemX - 1 - span, y, stemX - 1, y + 1);
    return Math.max(right, left) / span;
  };
  const minThickness = Math.max(2, sp * 0.15);
  let bands = 0;
  let thickness = 0;
  // From the stem's end back towards the head (direction points from head to end).
  for (let step = 0; step < sp * 2; step++) {
    const y = Math.round(endY - direction * step);
    // A beam lying on a staff line: the line's rows neither count nor break the beam.
    if (lineRows(y)) continue;
    if (fill(y) >= 0.5) thickness += 1;
    else {
      if (thickness >= minThickness) bands += 1;
      thickness = 0;
    }
  }
  if (thickness >= minThickness) bands += 1;
  return Math.min(2, bands);
}

function hasDot(ink: Ink, staff: StaffModel, x: number, y: number): boolean {
  const sp = staff.spacing;
  const x0 = Math.round(x + sp * 0.75);
  const x1 = Math.round(x + sp * 1.75);
  const y0 = Math.round(y - sp * 0.75);
  const y1 = Math.round(y + sp * 0.4);
  const onLine = (px: number, py: number) => {
    for (let k = -6; k <= 10; k++) if (Math.abs(staff.line(px, k) - py) <= Math.max(1, sp * 0.12)) return true;
    return false;
  };
  return components(x0, y0, x1, y1, (px, py) => !!ink.at(px, py) && !onLine(px, py)).some(comp => {
    const w = comp.maxX - comp.minX + 1;
    const h = comp.maxY - comp.minY + 1;
    return !comp.touchesEdge && w >= sp * 0.15 && h >= sp * 0.15 && w <= sp * 0.6 && h <= sp * 0.6 && comp.area >= w * h * 0.45;
  });
}

function findBarlines(ink: Ink, staff: StaffModel, heads: RawHead[]): number[] {
  const sp = staff.spacing;
  const xs: number[] = [];
  for (let x = Math.round(staff.left + sp * 1.2); x <= staff.right; x++) {
    const top = staff.line(x, 0);
    const bottom = staff.line(x, 4);
    const columnInk = (y: number) => ink.at(x, y) || ink.at(x - 1, y) || ink.at(x + 1, y);
    let covered = true;
    let gap = 0;
    for (let y = Math.round(top + 1); y <= bottom - 1; y++) {
      if (columnInk(y)) gap = 0; else if (++gap > 2) { covered = false; break; }
    }
    if (!covered) continue;
    // Not a stem: it stops at the staff (a stem runs on past a head beyond the lines).
    const beyond = (from: number, direction: 1 | -1) => {
      let length = 0;
      for (let step = 1; step < sp * 2; step++) if (columnInk(Math.round(from + direction * step))) length = step; else break;
      return length;
    };
    if (beyond(top, -1) > sp * 0.6 || beyond(bottom, 1) > sp * 0.6) continue;
    // Thin: just left of it, between two staff lines, there is paper.
    if (ink.count(x - sp * 0.4, staff.line(x, 1.25), x - sp * 0.2, staff.line(x, 1.75)) > sp * 0.15) continue;
    if (heads.some(head => Math.abs(head.x - x) < sp * 1.0)) continue;
    xs.push(x);
  }
  const bars: number[] = [];
  for (const x of xs) {
    if (bars.length && x - bars[bars.length - 1] < sp * 1.2) continue;
    bars.push(x);
  }
  return bars;
}

/**
 * Whether the line at the start of a system runs from `upper` down to `lower`. It leans when
 * the page was photographed at an angle, and a worn print has gaps in it.
 */
function areJoined(ink: Ink, upper: StaffModel, lower: StaffModel): boolean {
  const sp = upper.spacing;
  // Staffs of a system start at the same place: where one was not seen to its end, the other tells.
  const apart = Math.abs(upper.left - lower.left) > sp * 2;
  const upperLeft = apart ? Math.min(upper.left, lower.left) : upper.left;
  const lowerLeft = apart ? upperLeft : lower.left;
  const from = upper.line(upperLeft, 4) + sp * 0.3;
  const to = lower.line(lowerLeft, 0) - sp * 0.3;
  if (to - from < sp) return false;
  const reach = Math.ceil(sp * 2);
  const lean = Math.ceil(sp * 0.6);
  for (let start = -reach; start <= reach; start++) {
    for (let end = start - lean; end <= start + lean; end++) {
      let inked = 0;
      let gap = 0;
      let longest = 0;
      for (let y = Math.ceil(from); y < to; y++) {
        const at = (y - from) / (to - from);
        const x = upperLeft + start + (lowerLeft + end - upperLeft - start) * at;
        if (ink.at(x, y) || ink.at(x - 1, y) || ink.at(x + 1, y)) { inked++; gap = 0; } else longest = Math.max(longest, ++gap);
        if (longest > sp) break;
      }
      if (longest <= sp && inked >= (to - from) * 0.85) return true;
    }
  }
  return false;
}

// ─────────────────────────────────────────────────────────── page

/** Detect staffs, note heads and barlines on an 8-bit grayscale page. */
export function detectPage(gray: Uint8Array, width: number, height: number, options: DetectOptions = {}): PageDetection {
  const flat = flattenLighting(gray, width, height);
  const dark = new Uint8Array(width * height);
  for (let i = 0; i < dark.length; i++) dark[i] = flat[i] < INK ? 1 : 0;
  const ink = new Ink(dark, width, height);

  const staffs = findStaffs(ink);
  const heads: DetectedHead[] = [];
  const barlines: DetectedBarline[] = [];
  let groupId = 0;

  staffs.forEach((raw, staffIndex) => {
    const staff = model(raw);
    const sp = staff.spacing;
    // Skip the clef, key signature and time signature at the start of the staff.
    const { keyAccidentals = 0 } = options;
    const signs = typeof keyAccidentals === 'number' ? keyAccidentals : keyAccidentals[staffIndex] ?? 0;
    const startX = staff.left + sp * (6 + Math.abs(signs) * 1.05);
    const found = findHeads(ink, staff, startX)
      .map(head => ({ ...head, step: Math.round(staff.stepAt(head.x, head.y)) }))
      .filter(head => head.step >= (head.hollow ? -5 : -7) && head.step <= (head.hollow ? 13 : 15));

    // Same onset: heads stacked or side by side.
    found.sort((a, b) => a.x - b.x);
    const groups: Array<typeof found> = [];
    for (const head of found) {
      const group = groups[groups.length - 1];
      if (group && Math.abs(group[group.length - 1].x - head.x) <= sp * 0.75) group.push(head);
      else groups.push([head]);
    }

    for (const group of groups) {
      const id = groupId++;
      const minX = Math.min(...group.map(head => head.x));
      const maxX = Math.max(...group.map(head => head.x));
      const topHead = group.reduce((a, b) => (b.y < a.y ? b : a));
      const bottomHead = group.reduce((a, b) => (b.y > a.y ? b : a));
      const up = stemFrom(ink, maxX + sp * 0.3, maxX + sp * 1.0, Math.round(topHead.y), -1, sp * 6, sp * 0.7);
      const down = stemFrom(ink, minX - sp * 1.0, minX - sp * 0.3, Math.round(bottomHead.y), 1, sp * 6, sp * 0.7);
      const upStem = up.length >= sp * 2.2 ? { x: up.x, end: topHead.y - up.length } : null;
      const downStem = down.length >= sp * 2.2 ? { x: down.x, end: bottomHead.y + down.length } : null;
      const upBeams = upStem ? beamsAt(ink, staff, upStem.x, upStem.end, -1) : 0;
      const downBeams = downStem ? beamsAt(ink, staff, downStem.x, downStem.end, 1) : 0;

      for (const head of group) {
        // The top head reads the up-stem, the bottom head the down-stem; with one stem, all share it.
        const useUp = upStem && (!downStem || head === topHead || group.length === 1);
        const stem: DetectedHead['stem'] = useUp ? 'up' : downStem ? 'down' : 'none';
        const beams = stem === 'up' ? upBeams : stem === 'down' ? downBeams : 0;
        const duration: Duration = head.hollow ? (stem === 'none' ? '1' : '2') : beams >= 2 ? '16' : beams === 1 ? '8' : '4';
        heads.push({
          staff: staffIndex,
          x: head.x,
          y: head.y,
          step: head.step,
          hollow: head.hollow,
          duration,
          dotted: hasDot(ink, staff, maxX, head.y),
          stem,
          group: id,
        });
      }
    }

    for (const x of findBarlines(ink, staff, found)) barlines.push({ staff: staffIndex, x });
  });

  const models = staffs.map(model);
  const joined = models.slice(1).map((staff, index) => areJoined(ink, models[index], staff));
  return { width, height, staffs, heads, barlines, joined };
}

// ─────────────────────────────────────────────────────────── rows for the tracer

/**
 * How the voices sit on the staffs that sound together, top to bottom: hymn style (`satb-2`),
 * three staffs with one pair sharing (`sa-t-b`, `s-a-tb`) or with one voice each (`s-a-b`), one
 * voice per staff, or a single voice whose staffs follow one another (`melody`).
 */
const LAYOUT_VOICES = {
  'satb-2': [['soprano', 'alto'], ['tenor', 'bass']],
  'sa-t-b': [['soprano', 'alto'], ['tenor'], ['bass']],
  's-a-tb': [['soprano'], ['alto'], ['tenor', 'bass']],
  's-a-b': [['soprano'], ['alto'], ['bass']],
  'one-per-staff': [['soprano'], ['alto'], ['tenor'], ['bass']],
  melody: [['soprano']],
} as const satisfies Record<string, ReadonlyArray<readonly ChoirVoice[]>>;

export type DetectLayout = keyof typeof LAYOUT_VOICES;

export const DETECT_LAYOUTS = Object.keys(LAYOUT_VOICES) as DetectLayout[];

/** The voices on each staff of a system, upper voice first. `single`: whose melody a one-voice page is. */
export const layoutVoices = (layout: DetectLayout, single: ChoirVoice = 'soprano'): ReadonlyArray<readonly ChoirVoice[]> =>
  layout === 'melody' ? [[single]] : LAYOUT_VOICES[layout];

/** How many staffs of the page sound together. */
export const staffsPerSystem = (layout: DetectLayout): number => LAYOUT_VOICES[layout].length;

/** Whose melody it is, by its clef. */
export const melodyVoice = (clef: Clef | undefined): ChoirVoice => clef === 'bass' ? 'bass' : clef === 'treble8' ? 'tenor' : 'soprano';

export interface DetectedRowPlan {
  voice: ChoirVoice;
  clef: Clef;
  /** Left end of the top line, length, staff height and right end's drop, as page fractions (like a tracer row). */
  x: number;
  y: number;
  width: number;
  height: number;
  tilt: number;
  /** Bend points of the top line (page fractions), so curved staffs are followed. */
  bends: Array<{ x: number; y: number }>;
  /** Notes and barlines, x as a page fraction; staffStep as in the tracer (0 = bottom line). */
  marks: Array<{ x: number; staffStep: number; duration: Duration; dotted: boolean; barline?: boolean }>;
}

/**
 * Tracer rows from a detection, staff by staff as the layout says. Where two voices share a
 * staff, the upper note of a chord goes to the upper voice and the lower to the lower
 * voice (a single head goes by its stem, or to both voices when they sing in unison).
 */
export function detectionToRows(
  detection: PageDetection,
  layout: DetectLayout,
  clefFor: (voice: ChoirVoice) => Clef,
  /** The voice of a one-voice page. */
  single: ChoirVoice = 'soprano',
): DetectedRowPlan[] {
  const { width: W, height: H } = detection;
  const plans: DetectedRowPlan[] = [];

  const geometry = (staff: DetectedStaff) => {
    const top = (x: number) => interpolate(staff.tops, x);
    const inner = staff.tops.filter(point => point.x > staff.left + staff.spacing && point.x < staff.right - staff.spacing);
    // A bend every ~quarter of the width is plenty to follow a curled page.
    const stride = Math.max(1, Math.round(inner.length / 4));
    return {
      x: staff.left / W,
      y: top(staff.left) / H,
      width: (staff.right - staff.left) / W,
      height: (4 * staff.spacing) / H,
      tilt: (top(staff.right) - top(staff.left)) / H,
      bends: inner.filter((_, index) => index % stride === stride - 1).map(point => ({ x: point.x / W, y: point.y / H })),
    };
  };

  const barlinesFor = (staffIndexes: number[]) => {
    const spacing = detection.staffs[staffIndexes[0]].spacing;
    const xs = detection.barlines.filter(bar => staffIndexes.includes(bar.staff)).map(bar => bar.x).sort((a, b) => a - b);
    const merged: number[] = [];
    for (const x of xs) if (!merged.length || x - merged[merged.length - 1] > spacing * 1.5) merged.push(x);
    return merged;
  };

  const markOf = (head: DetectedHead) => ({ x: head.x / W, staffStep: head.step, duration: head.duration, dotted: head.dotted });
  const barMarks = (xs: number[]) => xs.map(x => ({ x: x / W, staffStep: 4, duration: '4' as Duration, dotted: false, barline: true }));

  const voices = layoutVoices(layout, single);
  // Voices that share a staff leave it crowded: a barline missed there is taken from the staffs beside it.
  const sharing = voices.some(names => names.length > 1);

  detection.staffs.forEach((staff, index) => {
    const part = index % voices.length;
    const [upperVoice, lowerVoice] = voices[part];
    const system = voices.map((_, other) => index - part + other).filter(other => other < detection.staffs.length);
    const bars = barMarks(barlinesFor(sharing ? system : [index]));
    if (!lowerVoice) {
      const heads = detection.heads.filter(head => head.staff === index);
      // One voice: the top note of each chord.
      const tops = new Map<number, DetectedHead>();
      for (const head of heads) if (!tops.has(head.group) || head.step > tops.get(head.group)!.step) tops.set(head.group, head);
      plans.push({ voice: upperVoice, clef: clefFor(upperVoice), ...geometry(staff), marks: [...[...tops.values()].map(markOf), ...bars] });
      return;
    }
    const groups = new Map<number, DetectedHead[]>();
    for (const head of detection.heads) if (head.staff === index) groups.set(head.group, [...(groups.get(head.group) ?? []), head]);
    const singles = [...groups.values()].filter(group => group.length === 1).map(group => group[0]);
    const upper: DetectedHead[] = [];
    const lower: DetectedHead[] = [];
    for (const group of groups.values()) {
      const sorted = [...group].sort((a, b) => b.step - a.step);
      if (sorted.length > 1) {
        upper.push(sorted[0]);
        lower.push(sorted[sorted.length - 1]);
        continue;
      }
      const head = sorted[0];
      // Two voices on separate stems sit side by side; otherwise one head is both voices.
      const neighbour = singles.find(other => other !== head && Math.abs(other.x - head.x) < staff.spacing * 2.2 && other.stem !== head.stem && other.stem !== 'none');
      if (neighbour && head.stem === 'up') upper.push(head);
      else if (neighbour && head.stem === 'down') lower.push(head);
      else { upper.push(head); lower.push(head); }
    }
    const clef: Clef = upperVoice === 'soprano' ? 'treble' : 'bass';
    const shape = geometry(staff);
    plans.push({ voice: upperVoice, clef, ...shape, marks: [...upper.map(markOf), ...bars] });
    plans.push({ voice: lowerVoice, clef, ...shape, marks: [...lower.map(markOf), ...bars] });
  });
  return plans;
}
