import { describe, expect, test } from 'bun:test';
import {
  nearestStaffStepAt,
  staffLineYAt,
  staffLocalSpacingAt,
  staffStepYAt,
  type CurvedStaffGeometry,
} from './image-omr-geometry';

function curvedStaff(): CurvedStaffGeometry {
  const xs = [0, 50, 100];
  const bend = [0, 4, 1];
  return {
    x1: 0,
    x2: 100,
    spacing: 10,
    lines: [20, 30, 40, 50, 60],
    paths: [0, 1, 2, 3, 4].map(line =>
      xs.map((x, index) => ({ x, y: 20 + line * 10 + bend[index] }))
    ),
  };
}

describe('curved staff geometry', () => {
  test('interpolates local line paths', () => {
    const staff = curvedStaff();
    expect(staffLineYAt(staff, 0, 25)).toBeCloseTo(22);
    expect(staffLineYAt(staff, 4, 75)).toBeCloseTo(62.5);
    expect(staffLocalSpacingAt(staff, 50)).toBeCloseTo(10);
  });

  test('maps pitch steps along a curved staff', () => {
    const staff = curvedStaff();
    expect(staffStepYAt(staff, 0, 50)).toBeCloseTo(64);
    expect(staffStepYAt(staff, 5, 50)).toBeCloseTo(39);
    expect(nearestStaffStepAt(staff, 50, 39.8).step).toBe(5);
    expect(nearestStaffStepAt(staff, 100, 56.2).step).toBe(1);
  });
});
