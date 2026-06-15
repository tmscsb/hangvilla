export interface StaffPathPoint {
  x: number;
  y: number;
  confidence?: number;
}

export interface CurvedStaffGeometry {
  lines: number[];
  slopes?: number[];
  paths?: StaffPathPoint[][];
  spacing: number;
  x1: number;
  x2: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function pathYAt(points: StaffPathPoint[] | undefined, x: number, fallback: number): number {
  if (!points?.length) return fallback;
  if (points.length === 1) return points[0].y;
  if (x <= points[0].x) return points[0].y;
  const last = points[points.length - 1];
  if (x >= last.x) return last.y;

  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].x <= x) lo = mid;
    else hi = mid;
  }
  const left = points[lo];
  const right = points[hi];
  const t = (x - left.x) / Math.max(1e-6, right.x - left.x);
  return left.y + (right.y - left.y) * t;
}

export function staffLineYAt(staff: CurvedStaffGeometry, lineIndex: number, x: number): number {
  const centerX = (staff.x1 + staff.x2) / 2;
  const fallback = staff.lines[lineIndex] + (staff.slopes?.[lineIndex] ?? 0) * (x - centerX);
  return pathYAt(staff.paths?.[lineIndex], x, fallback);
}

export function staffLocalSpacingAt(staff: CurvedStaffGeometry, x: number): number {
  const gaps: number[] = [];
  for (let line = 0; line < 4; line++) {
    const gap = staffLineYAt(staff, line + 1, x) - staffLineYAt(staff, line, x);
    if (gap > 0) gaps.push(gap);
  }
  if (!gaps.length) return staff.spacing;
  gaps.sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)];
}

export function staffStepYAt(staff: CurvedStaffGeometry, step: number, x: number): number {
  const bottom = staffLineYAt(staff, 4, x);
  return bottom - step * staffLocalSpacingAt(staff, x) / 2;
}

export function nearestStaffStepAt(
  staff: CurvedStaffGeometry,
  x: number,
  y: number,
  minStep = -8,
  maxStep = 16,
): { step: number; y: number; error: number } {
  const spacing = staffLocalSpacingAt(staff, x);
  const rawStep = Math.round((staffLineYAt(staff, 4, x) - y) / Math.max(1, spacing / 2));
  const step = clamp(rawStep, minStep, maxStep);
  const snappedY = staffStepYAt(staff, step, x);
  return { step, y: snappedY, error: Math.abs(y - snappedY) };
}

export function staffEnvelopeAt(staff: CurvedStaffGeometry, x: number): { top: number; bottom: number } {
  return {
    top: staffLineYAt(staff, 0, x),
    bottom: staffLineYAt(staff, 4, x),
  };
}

export function staffStepPathPoints(staff: CurvedStaffGeometry, step: number): string {
  const source = staff.paths?.[4];
  if (!source?.length) {
    return `${staff.x1},${staffStepYAt(staff, step, staff.x1)} ${staff.x2},${staffStepYAt(staff, step, staff.x2)}`;
  }
  return source.map(point => `${point.x},${staffStepYAt(staff, step, point.x)}`).join(' ');
}
