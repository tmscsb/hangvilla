// Image preprocessing for OMR model input.
// Mirrors oemer/inference.py resize_image + tiling logic.

import type { RasterImage } from './types';

export function createImageDataFromBuffer(
  data: Uint8ClampedArray | number[],
  width: number,
  height: number,
): ImageData {
  // Note: ImageData constructor requires Uint8ClampedArray in browsers.
  const clamped = data instanceof Uint8ClampedArray ? data : new Uint8ClampedArray(data);
  return new ImageData(clamped, width, height);
}

export function toImageData(image: RasterImage): ImageData {
  return createImageDataFromBuffer(image.data, image.width, image.height);
}

export function resizeToTarget(
  image: RasterImage,
  targetMinPixels = 3_000_000,
  targetMaxPixels = 4_350_000,
  maxSide = 2048,
): RasterImage {
  // oemer scales to 3M-4.35M pixels. We do similar but cap side length.
  const { width, height } = image;
  const pixels = width * height;

  if (pixels >= targetMinPixels && pixels <= targetMaxPixels) {
    if (Math.max(width, height) <= maxSide) return image;
  }

  const targetPixels = (targetMinPixels + targetMaxPixels) / 2;
  let scale = Math.sqrt(targetPixels / pixels);
  const maxScale = maxSide / Math.max(width, height);
  if (scale > maxScale) scale = maxScale;

  const newW = Math.max(1, Math.round(width * scale));
  const newH = Math.max(1, Math.round(height * scale));

  return resizeImage(image, newW, newH);
}

function resizeImage(image: RasterImage, newW: number, newH: number): RasterImage {
  const srcData = image.data instanceof Uint8ClampedArray ? image.data : new Uint8ClampedArray(image.data);
  const srcW = image.width;
  const srcH = image.height;
  const out = new Uint8ClampedArray(newW * newH * 4);

  for (let y = 0; y < newH; y++) {
    for (let x = 0; x < newW; x++) {
      const sx = (x + 0.5) * srcW / newW - 0.5;
      const sy = (y + 0.5) * srcH / newH - 0.5;
      const ix = Math.floor(sx);
      const iy = Math.floor(sy);
      const fx = sx - ix;
      const fy = sy - iy;

      const x0 = Math.max(0, Math.min(ix, srcW - 1));
      const x1 = Math.max(0, Math.min(ix + 1, srcW - 1));
      const y0 = Math.max(0, Math.min(iy, srcH - 1));
      const y1 = Math.max(0, Math.min(iy + 1, srcH - 1));

      const oi = (y * newW + x) * 4;
      for (let c = 0; c < 4; c++) {
        const v00 = srcData[(y0 * srcW + x0) * 4 + c] ?? 255;
        const v10 = srcData[(y0 * srcW + x1) * 4 + c] ?? 255;
        const v01 = srcData[(y1 * srcW + x0) * 4 + c] ?? 255;
        const v11 = srcData[(y1 * srcW + x1) * 4 + c] ?? 255;
        out[oi + c] = Math.round(
          (1 - fx) * (1 - fy) * v00 +
          fx * (1 - fy) * v10 +
          (1 - fx) * fy * v01 +
          fx * fy * v11,
        );
      }
    }
  }
  return { width: newW, height: newH, data: out };
}

export function grayscale(image: RasterImage): Uint8Array {
  const { width, height, data } = image;
  const src = data instanceof Uint8ClampedArray ? data : new Uint8ClampedArray(data);
  const out = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    out[p] = Math.round(
      0.299 * (src[i] ?? 255) +
      0.587 * (src[i + 1] ?? 255) +
      0.114 * (src[i + 2] ?? 255),
    );
  }
  return out;
}

export function otsuThreshold(gray: Uint8Array, width: number, height: number): Uint8Array {
  const total = width * height;
  const hist = new Array<number>(256).fill(0);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;

  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];

  let sumB = 0, wB = 0, maxVariance = 0, threshold = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const variance = wB * wF * (mB - mF) * (mB - mF);
    if (variance > maxVariance) { maxVariance = variance; threshold = t; }
  }

  const mask = new Uint8Array(total);
  for (let i = 0; i < gray.length; i++) {
    mask[i] = gray[i] <= threshold ? 1 : 0;
  }
  return mask;
}

export function connectedComponents(
  mask: Uint8Array,
  width: number,
  height: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): Array<{
  x: number; y: number; w: number; h: number;
  area: number; cx: number; cy: number;
}> {
  const ax1 = Math.max(0, Math.round(x1));
  const ay1 = Math.max(0, Math.round(y1));
  const ax2 = Math.min(width - 1, Math.round(x2));
  const ay2 = Math.min(height - 1, Math.round(y2));
  const visited = new Uint8Array(mask.length);
  const components: Array<{
    x: number; y: number; w: number; h: number;
    area: number; cx: number; cy: number;
  }> = [];

  for (let y = ay1; y <= ay2; y++) {
    for (let x = ax1; x <= ax2; x++) {
      const idx = y * width + x;
      if (!mask[idx] || visited[idx]) continue;

      const queue = [idx];
      visited[idx] = 1;
      let q = 0, minX = x, maxX = x, minY = y, maxY = y, area = 0, sumX = 0, sumY = 0;

      while (q < queue.length) {
        const cur = queue[q++];
        const cx = cur % width;
        const cy = Math.floor(cur / width);
        area++;
        sumX += cx;
        sumY += cy;
        minX = Math.min(minX, cx);
        maxX = Math.max(maxX, cx);
        minY = Math.min(minY, cy);
        maxY = Math.max(maxY, cy);

        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const nx = cx + dx, ny = cy + dy;
            if (nx < ax1 || nx > ax2 || ny < ay1 || ny > ay2) continue;
            const ni = ny * width + nx;
            if (!mask[ni] || visited[ni]) continue;
            visited[ni] = 1;
            queue.push(ni);
          }
        }
      }

      components.push({
        x: minX, y: minY,
        w: maxX - minX + 1, h: maxY - minY + 1,
        area,
        cx: sumX / area, cy: sumY / area,
      });
    }
  }
  return components;
}
