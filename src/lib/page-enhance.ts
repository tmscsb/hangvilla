/**
 * Page enhancement for reading blurry or handwritten scores: a display-only
 * copy of the page, the stored picture is never changed.
 *
 * - `clean`: grayscale, uneven lighting and shadows flattened (each pixel is
 *   divided by the local paper brightness), lightly sharpened, contrast raised.
 * - `bw`: the cleaned page cut to pure black and white.
 *
 * `darkness` (0..1, default 0.5) darkens grey strokes (pencil, faded ink) in
 * `clean`, and lets lighter strokes count as ink in `bw`.
 */
export type PageView = 'original' | 'clean' | 'bw';

export interface EnhanceOptions {
  mode: Exclude<PageView, 'original'>;
  darkness: number;
}

export const DEFAULT_DARKNESS = 0.5;

/** Paper brightness around each pixel, from a coarse grid of block maxima (ink is ignored). */
function paperBackground(gray: Uint8Array, width: number, height: number): { at: (x: number, y: number) => number; level: number } {
  const cell = Math.max(12, Math.round(Math.max(width, height) / 90));
  const gw = Math.ceil(width / cell);
  const gh = Math.ceil(height / cell);
  const grid = new Float32Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      let max = 0;
      const y1 = Math.min(height, (gy + 1) * cell);
      const x1 = Math.min(width, (gx + 1) * cell);
      // Brightest small neighbourhood (3x3 mean), not the brightest pixel: camera
      // noise and glare specks would set the paper too bright and grey it all.
      for (let y = Math.max(1, gy * cell); y < Math.min(height - 1, y1); y += 2) {
        for (let x = Math.max(1, gx * cell); x < Math.min(width - 1, x1); x += 2) {
          const i = y * width + x;
          const value = (gray[i - width - 1] + gray[i - width] + gray[i - width + 1] + gray[i - 1] + gray[i] + gray[i + 1] + gray[i + width - 1] + gray[i + width] + gray[i + width + 1]) / 9;
          if (value > max) max = value;
        }
      }
      grid[gy * gw + gx] = max;
    }
  }
  // Smooth the grid (3x3 mean, twice) so a single bright speck does not show.
  let current = grid;
  for (let pass = 0; pass < 2; pass++) {
    const next = new Float32Array(gw * gh);
    for (let gy = 0; gy < gh; gy++) {
      for (let gx = 0; gx < gw; gx++) {
        let sum = 0;
        let count = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = gx + dx;
            const ny = gy + dy;
            if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
            sum += current[ny * gw + nx];
            count += 1;
          }
        }
        next[gy * gw + gx] = sum / count;
      }
    }
    current = next;
  }
  const smooth = current;
  // The page's typical paper brightness: most cells are paper.
  const sorted = Array.from(smooth).sort((a, b) => a - b);
  const level = sorted[Math.floor(sorted.length * 0.75)] ?? 255;
  const at = (x: number, y: number) => {
    // Bilinear between cell centres.
    const fx = Math.min(gw - 1, Math.max(0, x / cell - 0.5));
    const fy = Math.min(gh - 1, Math.max(0, y / cell - 0.5));
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const x1 = Math.min(gw - 1, x0 + 1);
    const y1 = Math.min(gh - 1, y0 + 1);
    const tx = fx - x0;
    const ty = fy - y0;
    const top = smooth[y0 * gw + x0] * (1 - tx) + smooth[y0 * gw + x1] * tx;
    const bottom = smooth[y1 * gw + x0] * (1 - tx) + smooth[y1 * gw + x1] * tx;
    return Math.max(24, top * (1 - ty) + bottom * ty);
  };
  return { at, level };
}

/** Black pixels with at most one black neighbour are noise, not ink. */
function despeckle(bw: Uint8Array, width: number, height: number): Uint8Array {
  const out = bw.slice();
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      if (bw[i]) continue;
      let black = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && !bw[i + dy * width + dx]) black += 1;
      if (black <= 1) out[i] = 255;
    }
  }
  return out;
}

/** 3x3 box blur of an 8-bit image. */
function blur3(source: Uint8Array, width: number, height: number): Uint8Array {
  const rows = new Uint16Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const left = source[row + Math.max(0, x - 1)];
      const right = source[row + Math.min(width - 1, x + 1)];
      rows[row + x] = left + source[row + x] + right;
    }
  }
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const up = Math.max(0, y - 1) * width;
    const row = y * width;
    const down = Math.min(height - 1, y + 1) * width;
    for (let x = 0; x < width; x++) out[row + x] = (rows[up + x] + rows[row + x] + rows[down + x]) / 9;
  }
  return out;
}

/** Uneven lighting and shadows removed: paper ≈ 255, ink keeps its contrast against the paper around it. */
export function flattenLighting(gray: Uint8Array, width: number, height: number): Uint8Array {
  const background = paperBackground(gray, width, height);
  // Far darker than the paper is not paper (the table around the page, a hand): left
  // white instead of being brightened into grey mush.
  const notPaper = background.level * 0.38;
  const flat = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x += 4) {
      const paper = background.at(x, y);
      const end = Math.min(width, x + 4);
      if (paper < notPaper) {
        flat.fill(255, row + x, row + end);
        continue;
      }
      const scale = 255 / paper;
      for (let xx = x; xx < end; xx++) flat[row + xx] = Math.min(255, gray[row + xx] * scale);
    }
  }
  return flat;
}

/** Enhance an 8-bit grayscale page; returns a new 8-bit grayscale image of the same size. */
export function enhanceGray(gray: Uint8Array, width: number, height: number, options: EnhanceOptions): Uint8Array {
  const darkness = Math.min(1, Math.max(0, Number.isFinite(options.darkness) ? options.darkness : DEFAULT_DARKNESS));
  const flat = flattenLighting(gray, width, height);

  // Unsharp mask: strokes blurred by the camera get firmer edges.
  const soft = blur3(flat, width, height);
  const out = new Uint8Array(width * height);
  const amount = 0.8;

  if (options.mode === 'bw') {
    // Decided on the lightly smoothed page (not the sharpened one, which multiplies the
    // paper's grain into specks), then lone specks are cleared.
    const threshold = 255 * (0.5 + darkness * 0.4);
    for (let i = 0; i < out.length; i++) out[i] = soft[i] < threshold ? 0 : 255;
    return despeckle(out, width, height);
  }

  const black = 255 * 0.12;
  const white = 255 * 0.9;
  const gamma = 0.8 + darkness * 1.6;
  const curve = new Uint8Array(256);
  for (let value = 0; value < 256; value++) {
    const t = Math.min(1, Math.max(0, (value - black) / (white - black)));
    curve[value] = Math.round(255 * Math.pow(t, gamma));
  }
  for (let i = 0; i < out.length; i++) {
    const sharp = flat[i] + amount * (flat[i] - soft[i]);
    out[i] = curve[sharp <= 0 ? 0 : sharp >= 255 ? 255 : Math.round(sharp)];
  }
  return out;
}

/** RGBA pixels (as from getImageData) to 8-bit luminance. */
export function rgbaToGray(rgba: Uint8ClampedArray): Uint8Array {
  const gray = new Uint8Array(rgba.length / 4);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
  }
  return gray;
}

/** Write 8-bit gray back into RGBA pixels (opaque). */
export function grayIntoRgba(gray: Uint8Array, rgba: Uint8ClampedArray): void {
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    rgba[p] = rgba[p + 1] = rgba[p + 2] = gray[i];
    rgba[p + 3] = 255;
  }
}
