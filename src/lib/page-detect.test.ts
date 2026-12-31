import { describe, expect, test } from 'bun:test';
import { detectPage, detectionToRows } from './page-detect';
import { choirVoiceClef } from './music';

/** A white page with one staff (line spacing 16px) and filled heads at the given steps. */
function page(steps: number[], { stems = true } = {}) {
  const W = 900, H = 300, sp = 16, top = 100;
  const gray = new Uint8Array(W * H).fill(235);
  const ink = (x: number, y: number) => { if (x >= 0 && y >= 0 && x < W && y < H) gray[Math.round(y) * W + Math.round(x)] = 20; };
  for (let k = 0; k < 5; k++) for (let x = 40; x < 860; x++) { ink(x, top + k * sp); ink(x, top + k * sp + 1); }
  for (let x = 450; x < 452; x++) for (let y = top; y <= top + 4 * sp; y++) ink(x, y); // barline
  steps.forEach((step, i) => {
    const cx = 200 + i * 60 + (i >= 4 ? 30 : 0);
    const cy = top + 4 * sp - (step * sp) / 2;
    for (let dy = -7; dy <= 7; dy++) for (let dx = -10; dx <= 10; dx++) if ((dx / 10) ** 2 + (dy / 6.5) ** 2 <= 1) ink(cx + dx, cy + dy);
    if (stems) for (let y = cy - 56; y <= cy; y++) { ink(cx + 9, y); ink(cx + 10, y); }
  });
  return { gray, W, H };
}

describe('detectPage', () => {
  test('finds the staff, the note heads with their pitch, and the barline', () => {
    const steps = [0, 2, 4, 6, 1, 3, 5, 8];
    const { gray, W, H } = page(steps);
    const result = detectPage(gray, W, H);
    expect(result.staffs).toHaveLength(1);
    expect(result.staffs[0].spacing).toBeCloseTo(16, 0);
    expect(result.heads.map(head => head.step)).toEqual(steps);
    expect(result.heads.every(head => head.duration === '4' && head.stem === 'up')).toBe(true);
    expect(result.barlines).toHaveLength(1);
    expect(result.barlines[0].x).toBeCloseTo(450, -1);
  });

  test('turns a staff into tracer rows (one voice per staff)', () => {
    const { gray, W, H } = page([0, 2, 4]);
    const rows = detectionToRows(detectPage(gray, W, H), 'one-per-staff', choirVoiceClef);
    expect(rows).toHaveLength(1);
    expect(rows[0].voice).toBe('soprano');
    expect(rows[0].marks.filter(mark => !mark.barline).map(mark => mark.staffStep)).toEqual([0, 2, 4]);
    expect(rows[0].x).toBeCloseTo(40 / W, 2);
    expect(rows[0].height).toBeCloseTo(64 / H, 2);
  });

  test('sees which staffs a line at the left joins', () => {
    const { gray: one, W, H } = page([0, 2, 4]);
    const stacked = (join: boolean) => {
      const gray = new Uint8Array(W * H * 3);
      for (let i = 0; i < 3; i++) gray.set(one, i * W * H);
      // From the first staff (lines from y=100) to the second (one page lower), leaning a little.
      if (join) for (let y = 100; y <= H + 164; y++) for (let x = 0; x < 3; x++) gray[y * W + 40 + x + Math.round((y - 100) / 90)] = 20;
      return detectPage(gray, W, H * 3);
    };
    expect(stacked(false).joined).toEqual([false, false]);
    expect(stacked(true).joined).toEqual([true, false]);
  });

  /** Staffs (line spacing 16px) from `left` to `right`, tilted; `blank`: stretches where the lines are too faint to follow. */
  function tilted(lines: Array<{ top: number; left: number; right: number }>, tilt: number, blank: Array<[number, number]> = []) {
    const W = 1400, H = 500;
    const gray = new Uint8Array(W * H).fill(235);
    for (const { top, left, right } of lines) for (let k = 0; k < 5; k++) for (let x = left; x < right; x++) {
      if (blank.some(([from, to]) => x > from && x < to) && (k === 1 || x % 3 === 0)) continue;
      const y = Math.round(top + k * 16 + (x - left) * tilt);
      gray[y * W + x] = 20;
      gray[(y + 1) * W + x] = 20;
    }
    return detectPage(gray, W, H);
  }

  test('a tilted staff found in two pieces is one staff', () => {
    const { staffs } = tilted([{ top: 100, left: 60, right: 1340 }], 0.03, [[560, 860]]);
    expect(staffs).toHaveLength(1);
    expect(staffs[0].left).toBeLessThan(70);
    expect(staffs[0].right).toBeGreaterThan(1330);
    const last = staffs[0].tops[staffs[0].tops.length - 1];
    expect(last.y).toBeCloseTo(100 + (last.x - 60) * 0.03, -1);
  });

  test('two staffs printed side by side stay two', () => {
    expect(tilted([{ top: 100, left: 60, right: 600 }, { top: 100, left: 760, right: 1340 }], 0).staffs).toHaveLength(2);
  });

  test('three staffs a system: soprano and alto share the first, tenor and bass have their own', () => {
    const { gray, W, H } = page([0, 2, 4]);
    const detection = detectPage(gray, W, H);
    const staffs = Array.from({ length: 6 }, () => detection.staffs[0]);
    const heads = detection.heads.flatMap(head => staffs.map((_, staff) => ({ ...head, staff, group: head.group + staff * 100 })));
    const rows = detectionToRows({ ...detection, staffs, heads }, 'sa-t-b', choirVoiceClef);
    expect(rows.map(row => row.voice)).toEqual(['soprano', 'alto', 'tenor', 'bass', 'soprano', 'alto', 'tenor', 'bass']);
    expect(rows.every(row => row.marks.filter(mark => !mark.barline).length === 3)).toBe(true);
    // The barline seen on one staff of the system counts for all of them.
    expect(rows.slice(0, 4).every(row => row.marks.some(mark => mark.barline))).toBe(true);
  });

  test('a melody is one voice on every staff', () => {
    const { gray, W, H } = page([0, 2, 4]);
    const detection = detectPage(gray, W, H);
    const two = { ...detection, staffs: [detection.staffs[0], detection.staffs[0]] };
    expect(detectionToRows(two, 'melody', choirVoiceClef).map(row => row.voice)).toEqual(['soprano', 'soprano']);
  });
});
