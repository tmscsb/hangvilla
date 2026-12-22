/**
 * Cutting one staff out of a page picture, straightened, the way homr's staff reader
 * (tromr.ts) expects it: 1280×256 gray pixels, the staff with up to four line-spacings of
 * room above and below (less when a neighbouring staff is nearer), two at each side,
 * scaled to fit and centred vertically on white.
 *
 * The staff's own top line (as Auto-detect followed it across the page, page-detect.ts) is
 * the guide: every column is shifted so that line becomes level, which flattens tilted and
 * curled pages.
 */
import type { DetectedStaff } from '../page-detect';
import { STAFF_IMAGE_HEIGHT, STAFF_IMAGE_WIDTH } from './tromr';

export interface StaffPicture {
  /** 1280×256 gray values. */
  gray: Uint8Array;
  /** A point of the staff picture, in pixels of the page. */
  toPage(x: number, y: number): { x: number; y: number };
}

/** The staff's top line at `x` (pixels), following its bends; straight on past its ends. */
export function topLineAt(staff: DetectedStaff, x: number): number {
  const points = staff.tops;
  if (points.length === 1) return points[0].y;
  let i = 1;
  while (i < points.length - 1 && points[i].x < x) i++;
  const [a, b] = [points[i - 1], points[i]];
  const t = b.x === a.x ? 0 : Math.max(-0.5, Math.min(1.5, (x - a.x) / (b.x - a.x)));
  return a.y + (b.y - a.y) * t;
}

/**
 * `roomAbove` / `roomBelow`: how far (pixels) the picture may reach beyond the staff's top
 * and bottom line before it would show a neighbouring staff.
 */
export function cutStaffPicture(
  page: Uint8Array,
  width: number,
  height: number,
  staff: DetectedStaff,
  roomAbove = Infinity,
  roomBelow = Infinity,
): StaffPicture {
  const unit = staff.spacing;
  const left = staff.left - 2 * unit;
  const right = staff.right + 2 * unit;
  const above = Math.min(4 * unit, Math.max(unit, roomAbove));
  const below = Math.min(4 * unit, Math.max(unit, roomBelow));
  const regionWidth = right - left;
  const regionHeight = above + 4 * unit + below;

  const scale = Math.min(STAFF_IMAGE_WIDTH / regionWidth, STAFF_IMAGE_HEIGHT / regionHeight);
  const drawnWidth = Math.min(STAFF_IMAGE_WIDTH, Math.floor(regionWidth * scale));
  const drawnHeight = Math.min(STAFF_IMAGE_HEIGHT, Math.floor(regionHeight * scale));
  const offsetY = Math.floor((STAFF_IMAGE_HEIGHT - drawnHeight) / 2);

  const gray = new Uint8Array(STAFF_IMAGE_WIDTH * STAFF_IMAGE_HEIGHT).fill(255);
  // Shrinking: average the page pixels each picture pixel covers, so thin lines survive.
  const samples = Math.max(1, Math.min(4, Math.round(1 / scale)));
  const sample = (x: number, y: number): number => {
    if (x < 0 || y < 0 || x > width - 1 || y > height - 1) return 255;
    const x0 = Math.floor(x), y0 = Math.floor(y);
    const x1 = Math.min(width - 1, x0 + 1), y1 = Math.min(height - 1, y0 + 1);
    const fx = x - x0, fy = y - y0;
    const top = page[y0 * width + x0] * (1 - fx) + page[y0 * width + x1] * fx;
    const bottom = page[y1 * width + x0] * (1 - fx) + page[y1 * width + x1] * fx;
    return top * (1 - fy) + bottom * fy;
  };

  for (let px = 0; px < drawnWidth; px++) {
    for (let sx = 0; sx < samples; sx++) {
      const pageX = left + (px + (sx + 0.5) / samples) / scale - 0.5;
      const top = topLineAt(staff, pageX) - above;
      for (let py = 0; py < drawnHeight; py++) {
        let sum = 0;
        for (let sy = 0; sy < samples; sy++) sum += sample(pageX, top + (py + (sy + 0.5) / samples) / scale - 0.5);
        const index = (py + offsetY) * STAFF_IMAGE_WIDTH + px;
        // Columns are visited `samples` times: accumulate their average.
        gray[index] = sx === 0 ? 0 : gray[index];
        gray[index] += Math.round(sum / samples / samples);
      }
    }
  }

  return {
    gray,
    toPage(x, y) {
      const pageX = left + x / scale;
      return { x: pageX, y: topLineAt(staff, pageX) - above + (y - offsetY) / scale };
    },
  };
}

/** For every staff of a page: the room above and below it before the next staff's lines. */
export function staffRooms(staffs: DetectedStaff[]): Array<{ above: number; below: number }> {
  const middle = (staff: DetectedStaff) => (staff.left + staff.right) / 2;
  const overlaps = (a: DetectedStaff, b: DetectedStaff) => !(b.left > a.right || a.left > b.right);
  return staffs.map(staff => {
    const x = middle(staff);
    const top = topLineAt(staff, x);
    const bottom = top + 4 * staff.spacing;
    let above = Infinity, below = Infinity;
    for (const other of staffs) {
      if (other === staff || !overlaps(staff, other)) continue;
      const otherTop = topLineAt(other, x);
      const otherBottom = otherTop + 4 * other.spacing;
      if (otherBottom < top) above = Math.min(above, top - otherBottom);
      if (otherTop > bottom) below = Math.min(below, otherTop - bottom);
    }
    return { above, below };
  });
}

/**
 * Follow each staff's lines further left and right than Auto-detect did. On faint or
 * broken print it often finds only the clearest stretch of a staff, and a staff picture
 * without its beginning (clef, key, first bar) cannot be read. `flat`: the page with its
 * lighting evened out (page-enhance.ts), where ink is darker than `inkBelow`.
 */
export function extendStaffs(flat: Uint8Array, width: number, height: number, staffs: DetectedStaff[], inkBelow = 158): DetectedStaff[] {
  const dark = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height && flat[y * width + x] < inkBelow;
  return staffs.map(staff => {
    const unit = staff.spacing;
    const step = Math.max(2, Math.round(unit / 2));
    const reach = Math.max(1, Math.round(unit * 0.22));
    const tops = staff.tops.map(point => ({ ...point }));
    const slope = tops.length > 1 ? (tops[tops.length - 1].y - tops[0].y) / Math.max(1, tops[tops.length - 1].x - tops[0].x) : 0;

    /** How many of the five lines show ink in the strip starting at `x`, with the top line at `top`. */
    const linesAt = (x: number, top: number): number => {
      let lines = 0;
      for (let line = 0; line < 5; line++) {
        const y = Math.round(top + line * unit);
        let inked = 0;
        for (let dx = 0; dx < step; dx++) {
          for (let dy = -reach; dy <= reach; dy++) if (dark(Math.round(x) + dx, y + dy)) { inked++; break; }
        }
        if (inked >= step * 0.5) lines++;
      }
      return lines;
    };

    const walk = (direction: -1 | 1): number => {
      let x = direction < 0 ? staff.left : staff.right;
      let top = topLineAt(staff, x);
      let end = x;
      let missing = 0;
      // Lines may be broken for a few spacings (worn print, a clef's thick strokes).
      while (missing * step <= unit * 3 && x > 0 && x < width - 1) {
        x += direction * step;
        top += direction * step * slope;
        let best = 0, shift = 0;
        for (const candidate of [0, -1, 1, -2, 2]) {
          const lines = linesAt(direction < 0 ? x : x - step, top + candidate);
          if (lines > best) { best = lines; shift = candidate; }
        }
        if (best >= 4) {
          top += shift;
          end = x;
          missing = 0;
          if (direction < 0) tops.unshift({ x, y: top });
          else tops.push({ x, y: top });
        } else {
          missing++;
        }
      }
      return end;
    };

    const left = walk(-1);
    const right = walk(1);
    return { ...staff, left, right, tops };
  });
}

// ─────────────────────────────────────────────── making a worn staff picture easier to read

const W = STAFF_IMAGE_WIDTH;
const H = STAFF_IMAGE_HEIGHT;

/** A light blur (3×3, centre-weighted): takes the grit off a sharp phone photo. */
function soften(picture: Uint8Array): Uint8Array {
  const out = new Uint8Array(picture.length);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let sum = 0, weight = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= W) continue;
          const w = (dx === 0 ? 2 : 1) * (dy === 0 ? 2 : 1);
          sum += picture[yy * W + xx] * w;
          weight += w;
        }
      }
      out[y * W + x] = Math.round(sum / weight);
    }
  }
  return out;
}

/** Darkest (`Math.min`) or lightest (`Math.max`) pixel within `reach` to the left and right. */
function alongRows(picture: Uint8Array, pick: (a: number, b: number) => number, reach: number): Uint8Array {
  const out = new Uint8Array(picture.length);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let value = picture[y * W + x];
      for (let dx = -reach; dx <= reach; dx++) {
        const xx = x + dx;
        if (xx >= 0 && xx < W) value = pick(value, picture[y * W + xx]);
      }
      out[y * W + x] = value;
    }
  }
  return out;
}

/**
 * Ways to show the same staff to the reader. On clean print they read alike; on worn or
 * faint print one often succeeds where another fails, so the page reader (reader.ts)
 * tries the next when a staff's bars do not add up, and keeps the best.
 *
 * - `mended`: gaps in broken staff lines closed (ink spread sideways, then pulled back).
 * - `darkened`: faint ink made darker.
 * - `plain`: as photographed.
 */
export const STAFF_VIEWS = {
  mended: (picture: Uint8Array) => soften(alongRows(alongRows(picture, Math.min, 2), Math.max, 2)),
  darkened: (picture: Uint8Array) => soften(picture.map(value => Math.round(255 * (value / 255) ** 1.6))),
  plain: (picture: Uint8Array) => picture,
} as const;

export type StaffView = keyof typeof STAFF_VIEWS;
