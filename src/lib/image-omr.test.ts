import { describe, expect, test } from 'bun:test';
import { recognizeBinaryMask } from './image-omr';
import { staffLineYAt } from './image-omr-geometry';

function set(mask: Uint8Array, width: number, height: number, x: number, y: number): void {
  const xx = Math.round(x);
  const yy = Math.round(y);
  if (xx >= 0 && xx < width && yy >= 0 && yy < height) mask[yy * width + xx] = 1;
}

function ellipse(mask: Uint8Array, width: number, height: number, cx: number, cy: number, rx: number, ry: number): void {
  for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
    for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
      if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) set(mask, width, height, x, y);
    }
  }
}

function hollowEllipse(mask: Uint8Array, width: number, height: number, cx: number, cy: number, rx: number, ry: number): void {
  for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
    for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
      const outer = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
      const inner = ((x - cx) / (rx * 0.52)) ** 2 + ((y - cy) / (ry * 0.52)) ** 2;
      if (outer <= 1 && inner >= 1) set(mask, width, height, x, y);
    }
  }
}

function syntheticCurvedStaff(): { mask: Uint8Array; width: number; height: number; lineY: (line: number, x: number) => number } {
  const width = 420;
  const height = 150;
  const mask = new Uint8Array(width * height);
  const lineY = (line: number, x: number) => 38 + line * 12 + 4 * Math.sin((x - 20) / 90);
  for (let x = 20; x <= 400; x++) {
    for (let line = 0; line < 5; line++) set(mask, width, height, x, lineY(line, x));
  }
  for (const [x, step] of [[130, 0], [220, 3], [310, 6]] as Array<[number, number]>) {
    const y = lineY(4, x) - step * 6;
    ellipse(mask, width, height, x, y, 7, 4.5);
    for (let yy = Math.round(y - 28); yy <= Math.round(y); yy++) set(mask, width, height, x + 7, yy);
  }
  hollowEllipse(mask, width, height, 360, lineY(4, 360) - 4 * 6, 7, 4.5);
  for (const step of [1, 2]) ellipse(mask, width, height, 270, lineY(4, 270) - step * 6, 7, 4.5);
  return { mask, width, height, lineY };
}

function syntheticTwoStaffPage(): { mask: Uint8Array; width: number; height: number } {
  const width = 560;
  const height = 270;
  const mask = new Uint8Array(width * height);
  const upperY = (line: number, x: number) => 45 + line * 11 + x * 0.006;
  const lowerY = (line: number, x: number) => 165 + line * 11 + 2 * Math.sin(x / 150);

  for (let x = 25; x <= 535; x++) {
    for (let line = 0; line < 5; line++) {
      // Upper staff is lighter/broken; lower staff is strong and cluttered.
      if (x % 5 !== 0) set(mask, width, height, x, upperY(line, x));
      set(mask, width, height, x, lowerY(line, x));
    }
  }
  for (const x of [110, 180, 260, 350, 440]) {
    ellipse(mask, width, height, x, lowerY(4, x) - 12, 7, 4.5);
    for (let y = lowerY(4, x) - 38; y <= lowerY(4, x); y++) set(mask, width, height, x + 7, y);
  }
  for (let x = 90; x <= 280; x++) set(mask, width, height, x, lowerY(0, x) - 18);
  return { mask, width, height };
}

function syntheticEarlyFirstNote(): { mask: Uint8Array; width: number; height: number } {
  const width = 360;
  const height = 130;
  const mask = new Uint8Array(width * height);
  const spacing = 12;
  const x1 = 24;
  const x2 = 340;
  const bottom = 82;
  for (let x = x1; x <= x2; x++) {
    for (let line = 0; line < 5; line++) set(mask, width, height, x, bottom - (4 - line) * spacing);
  }
  const noteX = x1 + spacing * 6.7;
  ellipse(mask, width, height, noteX, bottom - spacing / 2, 7, 4.5);
  for (let y = bottom - spacing / 2 - 28; y <= bottom - spacing / 2; y++) set(mask, width, height, noteX + 7, y);
  return { mask, width, height };
}

function syntheticStaffWithLyricLoops(): { mask: Uint8Array; width: number; height: number } {
  const width = 420;
  const height = 180;
  const mask = new Uint8Array(width * height);
  const spacing = 12;
  const bottom = 82;
  for (let x = 20; x <= 400; x++) {
    for (let line = 0; line < 5; line++) set(mask, width, height, x, bottom - (4 - line) * spacing);
  }
  ellipse(mask, width, height, 140, bottom - spacing, 7, 4.5);
  for (let y = bottom - spacing - 28; y <= bottom - spacing; y++) set(mask, width, height, 147, y);
  for (const x of [230, 280, 330]) hollowEllipse(mask, width, height, x, bottom + spacing * 3.5, 7, 5);
  return { mask, width, height };
}

describe('image OMR curved staff pipeline', () => {
  test('tracks local staff curvature', () => {
    const fixture = syntheticCurvedStaff();
    const result = recognizeBinaryMask(fixture.mask, fixture.width, fixture.height);
    expect(result.debug.staves.length).toBe(1);
    const staff = result.debug.staves[0];
    for (const x of [40, 120, 220, 320, 390]) {
      expect(Math.abs(staffLineYAt(staff, 2, x) - fixture.lineY(2, x))).toBeLessThan(3);
    }
  });

  test('finds filled oval noteheads on the curved pitch grid', () => {
    const fixture = syntheticCurvedStaff();
    const result = recognizeBinaryMask(fixture.mask, fixture.width, fixture.height);
    const steps = result.debug.notes.map(note => note.step);
    expect(steps).toContain(0);
    expect(steps).toContain(3);
    expect(steps).toContain(6);
  });

  test('finds a hollow oval notehead without requiring a stem', () => {
    const fixture = syntheticCurvedStaff();
    const result = recognizeBinaryMask(fixture.mask, fixture.width, fixture.height);
    const note = result.debug.notes.find(candidate => Math.abs(candidate.x - 360) < 12);
    expect(note?.duration).toBe('1');
  });

  test('finds a stemless hollow notehead centered on a staff line', () => {
    const width = 420;
    const height = 140;
    const mask = new Uint8Array(width * height);
    const spacing = 12;
    const bottom = 86;
    for (let x = 20; x <= 400; x++) {
      for (let line = 0; line < 5; line++) set(mask, width, height, x, bottom - (4 - line) * spacing);
    }
    hollowEllipse(mask, width, height, 320, bottom - spacing * 2, 8, 5);

    const result = recognizeBinaryMask(mask, width, height);
    const note = result.debug.notes.find(candidate => Math.abs(candidate.x - 320) < 12);
    expect(note?.duration).toBe('1');
  });

  test('preserves adjacent pitch steps in a chord', () => {
    const fixture = syntheticCurvedStaff();
    const result = recognizeBinaryMask(fixture.mask, fixture.width, fixture.height);
    const chordSteps = result.debug.notes
      .filter(note => Math.abs(note.x - 270) < 10)
      .map(note => note.step);
    expect(chordSteps).toContain(1);
    expect(chordSteps).toContain(2);
  });

  test('keeps a weaker first staff when a stronger lower staff is present', () => {
    const fixture = syntheticTwoStaffPage();
    const result = recognizeBinaryMask(fixture.mask, fixture.width, fixture.height);
    expect(result.debug.staves.length).toBe(2);
    expect(result.debug.staves[0].lines[2]).toBeLessThan(100);
    expect(result.debug.staves[1].lines[2]).toBeGreaterThan(150);
  });

  test('keeps each tracked staff line parallel and smooth through note clutter', () => {
    const fixture = syntheticTwoStaffPage();
    const result = recognizeBinaryMask(fixture.mask, fixture.width, fixture.height);
    const lower = result.debug.staves[1];
    if (!lower.paths || !lower.paths[0]) return;
    for (let point = 0; point < lower.paths[0].length; point++) {
      const gaps = [0, 1, 2, 3].map(line => lower.paths![line + 1][point].y - lower.paths![line][point].y);
      expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThan(0.01);
      if (point > 0) {
        expect(Math.abs(lower.paths![2][point].y - lower.paths![2][point - 1].y)).toBeLessThan(4);
      }
    }
  });

  test('finds first note immediately after clef and time signature area', () => {
    const fixture = syntheticEarlyFirstNote();
    const result = recognizeBinaryMask(fixture.mask, fixture.width, fixture.height);
    expect(result.debug.notes.length).toBeGreaterThan(0);
  });

  test('provides every heuristic debug overlay', () => {
    const fixture = syntheticCurvedStaff();
    const stages = recognizeBinaryMask(fixture.mask, fixture.width, fixture.height).debug.omrStages;
    expect(stages?.staffPred).not.toBeNull();
    expect(stages?.symbolPred).not.toBeNull();
    expect(stages?.noteheadPred).not.toBeNull();
    expect(stages?.stemsRestsPred).not.toBeNull();
    expect(stages?.clefsKeysPred).not.toBeNull();
  });

  test('does not detect lyric loops below the staff as hollow notes', () => {
    const fixture = syntheticStaffWithLyricLoops();
    const result = recognizeBinaryMask(fixture.mask, fixture.width, fixture.height);
    expect(result.debug.notes.every(note => note.y < 110)).toBe(true);
  });
});
