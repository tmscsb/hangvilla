import { describe, expect, test } from 'bun:test';
import { enhanceGray, grayIntoRgba, rgbaToGray } from './page-enhance';

const W = 400;
const H = 200;

/**
 * A photographed page: paper lit unevenly (bright 230 on the left, dim 120 on
 * the right), a dark ink stroke at x≈100 and a faint pencil stroke at x≈300.
 */
function photo(): Uint8Array {
  const gray = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const paper = 230 - (110 * x) / W;
      let value = paper;
      if (x >= 98 && x <= 102 && y > 40 && y < 160) value = paper * 0.25; // ink
      if (x >= 298 && x <= 302 && y > 40 && y < 160) value = paper * 0.7; // pencil
      gray[y * W + x] = Math.round(value);
    }
  }
  return gray;
}

const at = (image: Uint8Array, x: number, y: number) => image[y * W + x];

describe('clean view', () => {
  test('evens out the lighting: paper is near white on both the bright and the dim side', () => {
    const out = enhanceGray(photo(), W, H, { mode: 'clean', darkness: 0.5 });
    expect(at(out, 40, 100)).toBeGreaterThan(235);
    expect(at(out, 360, 100)).toBeGreaterThan(235);
  });

  test('ink stays dark and pencil becomes clearly visible', () => {
    const out = enhanceGray(photo(), W, H, { mode: 'clean', darkness: 0.5 });
    expect(at(out, 100, 100)).toBeLessThan(40);
    expect(at(out, 300, 100)).toBeLessThan(at(out, 360, 100) - 80);
  });

  test('more darkness makes grey strokes darker', () => {
    const light = enhanceGray(photo(), W, H, { mode: 'clean', darkness: 0 });
    const dark = enhanceGray(photo(), W, H, { mode: 'clean', darkness: 1 });
    expect(at(dark, 300, 100)).toBeLessThan(at(light, 300, 100));
  });
});

describe('black and white view', () => {
  test('only black or white; ink is black and the dim paper is white', () => {
    const out = enhanceGray(photo(), W, H, { mode: 'bw', darkness: 0.5 });
    expect(new Set(out)).toEqual(new Set([0, 255]));
    expect(at(out, 100, 100)).toBe(0);
    expect(at(out, 360, 100)).toBe(255);
    expect(at(out, 40, 20)).toBe(255);
  });

  test('pencil counts as ink once darkness is raised', () => {
    expect(at(enhanceGray(photo(), W, H, { mode: 'bw', darkness: 1 }), 300, 100)).toBe(0);
  });
});

test('rgba round trip keeps gray values', () => {
  const rgba = new Uint8ClampedArray([10, 10, 10, 255, 200, 200, 200, 255]);
  const gray = rgbaToGray(rgba);
  expect([...gray]).toEqual([10, 200]);
  const out = new Uint8ClampedArray(8);
  grayIntoRgba(gray, out);
  expect([...out]).toEqual([...rgba]);
});
