// Tests for the OMR neural network pipeline modules.
import { describe, expect, test } from 'bun:test';
import {
  extractStafflines, staffLineYAt, staffStepYAt, nearestStaffStep,
} from './staffline';
import { extractNoteheads, groupNoteheads } from './notehead';
import { extractSymbols } from './symbols';
import { buildMusicXml } from './build-xml';
import { connectedComponents, otsuThreshold, grayscale, resizeToTarget } from './preprocess';
import type { RasterImage, ExtractedStaff, NoteHead, NoteGroup } from './types';
import { NoteType } from './types';

// ---- Helpers ----

function makeStaffPred(yOffsets: number[], width = 500, height = 120, x1 = 20, x2 = 480): Uint8Array {
  const pred = new Uint8Array(width * height);
  for (const y of yOffsets) {
    for (let x = x1; x <= x2; x++) pred[y * width + x] = 1;
  }
  return pred;
}

function makeNoteheadPred(cx: number, cy: number, spacing: number, width: number, height: number): Uint8Array {
  const pred = new Uint8Array(width * height);
  const rx = spacing * 0.7;
  const ry = spacing * 0.5;
  for (let y = Math.max(0, Math.round(cy - ry)); y <= Math.min(height - 1, Math.round(cy + ry)); y++) {
    for (let x = Math.max(0, Math.round(cx - rx)); x <= Math.min(width - 1, Math.round(cx + rx)); x++) {
      const nx = (x - cx) / rx;
      const ny = (y - cy) / ry;
      if (nx * nx + ny * ny <= 1) pred[y * width + x] = 1;
    }
  }
  return pred;
}

function makeStaff(heads: Array<{ cx: number; cy: number }>, spacing = 10): ExtractedStaff {
  const lines = Array.from({ length: 5 }, (_, i) => {
    const yCenter = 45 + i * spacing;
    return {
      points: [[yCenter, 250]] as Array<[number, number]>,
      label: i,
      yCenter,
      yUpper: yCenter - 1,
      yLower: yCenter + 1,
      xCenter: 250,
      xLeft: 20,
      xRight: 480,
      slope: 0,
    };
  });
  return {
    lines,
    track: 0, group: 0,
    yCenter: lines[2].yCenter,
    yUpper: lines[0].yCenter - spacing,
    yLower: lines[4].yCenter + spacing,
    xCenter: 250, xLeft: 20, xRight: 480,
    unitSize: spacing, slope: 0, isInterp: false,
  };
}

describe('preprocess module', () => {
  test('grayscale converts RGBA', () => {
    const img: RasterImage = { width: 2, height: 1, data: new Uint8ClampedArray([255,0,0,255, 0,255,0,255]) };
    const gray = grayscale(img);
    expect(gray[0]).toBeLessThan(255);
    expect(gray[1]).toBeGreaterThan(0);
  });

  test('otsuThreshold', () => {
    const gray = new Uint8Array([0, 0, 0, 128, 128, 128, 255, 255, 255]);
    const mask = otsuThreshold(gray, 3, 3);
    expect(mask.reduce((s, v) => s + v, 0)).toBeGreaterThan(0);
  });

  test('resizeToTarget scales down', () => {
    const img: RasterImage = { width: 4000, height: 3000, data: new Uint8ClampedArray(4000 * 3000 * 4).fill(128) };
    const r = resizeToTarget(img);
    expect(r.width * r.height).toBeLessThan(4000 * 3000);
    expect(r.width).toBeLessThanOrEqual(2048);
  });

  test('connectedComponents', () => {
    const mask = new Uint8Array(100);
    mask[5] = 1; mask[6] = 1;
    mask[85] = 1;
    expect(connectedComponents(mask, 10, 10, 0, 0, 9, 9).length).toBe(2);
  });
});

describe('staffline extraction', () => {
  test('extracts 5-line staff from clean pred', () => {
    const pred = makeStaffPred([30, 40, 50, 60, 70]);
    const staffs = extractStafflines(pred, 500, 120);
    expect(staffs.length).toBeGreaterThanOrEqual(1);
    expect(staffs[0].lines.length).toBe(5);
    expect(staffs[0].unitSize).toBeGreaterThan(5);
  });

  test('staffLineYAt interpolates', () => {
    const pred = makeStaffPred([50, 60, 70, 80, 90]);
    const [staff] = extractStafflines(pred, 500, 120);
    const y0 = staffLineYAt(staff, 0, 250);
    const y4 = staffLineYAt(staff, 4, 250);
    expect(y0).toBeLessThan(y4);
    expect(Math.abs((y4 - y0) / 4 - staff.unitSize)).toBeLessThan(3);
  });

  test('staffStepYAt and nearestStaffStep', () => {
    const pred = makeStaffPred([50, 60, 70, 80, 90]);
    const [staff] = extractStafflines(pred, 500, 120);
    expect(staffStepYAt(staff, 2, 250)).toBeLessThan(staffStepYAt(staff, 0, 250));
    const bw = staffLineYAt(staff, 4, 250);
    const { step } = nearestStaffStep(staff, 250, bw - staff.unitSize);
    expect(Math.abs(step - 2)).toBeLessThanOrEqual(1);
  });
});

describe('notehead extraction', () => {
  test('detects notehead ellipses', () => {
    const width = 600, height = 120, spacing = 10;
    const staff = makeStaff([], spacing);
    const pred = makeNoteheadPred(200, 55, spacing, width, height);
    // Also add a notehead at 400
    const pred2 = makeNoteheadPred(400, 65, spacing, width, height);
    const combined = new Uint8Array(pred.length);
    for (let i = 0; i < combined.length; i++) combined[i] = pred[i] || pred2[i];
    const notes = extractNoteheads(combined, staff, width, height);
    expect(notes.length).toBeGreaterThanOrEqual(1);
    expect(notes.every((n) => n.label !== null)).toBe(true);
  });

  test('notehead track assignment', () => {
    const width = 600, height = 120, spacing = 10;
    const staff = makeStaff([], spacing);
    const pred = makeNoteheadPred(200, 55, spacing, width, height);
    const notes = extractNoteheads(pred, staff, width, height);
    for (const n of notes) {
      expect(n.track).toBe(staff.track);
      expect(n.group).toBe(staff.group);
    }
  });

  test('notehead grouping at same onset', () => {
    const width = 600, height = 120, spacing = 10;
    const staff = makeStaff([], spacing);
    const p1 = makeNoteheadPred(300, 40, spacing, width, height);
    const p2 = makeNoteheadPred(300, 75, spacing, width, height);
    const combined = new Uint8Array(p1.length);
    for (let i = 0; i < combined.length; i++) combined[i] = p1[i] || p2[i];
    const notes = extractNoteheads(combined, staff, width, height);
    const groups = groupNoteheads(notes, staff);
    expect(groups.some((g) => g.noteIds.length >= 2)).toBe(true);
  });
});

describe('build-xml module', () => {
  function testStaff(): ExtractedStaff {
    return makeStaff([]);
  }

  test('generates valid XML structure', () => {
    const staffs = [testStaff()];
    const notes: NoteHead[] = [{
      id: 0, bbox: [200, 50, 210, 60], centerX: 205, centerY: 55,
      track: 0, group: 0, staffLinePos: 2, label: NoteType.QUARTER,
      stemUp: true, hasStem: true, hasDot: false, sfn: null, invalid: false, forceLabel: null,
    }];
    const groups: NoteGroup[] = [{
      id: 0, bbox: [195, 45, 215, 65], noteIds: [0],
      stemUp: true, hasStem: true, topNoteIds: [], bottomNoteIds: [], allSameType: true,
    }];
    const xml = buildMusicXml(staffs, notes, groups, [], [], [], [], 'Test');
    expect(xml).toContain('<?xml');
    expect(xml).toContain('<score-partwise');
    expect(xml).toContain('<pitch>');
  });

  test('includes key signature and rests', () => {
    const staffs = [testStaff()];
    const sfns: import('./types').SfnSymbol[] = [{
      bbox: [30, 40, 40, 70], xCenter: 35, noteId: null,
      isKey: true, track: 0, group: 0, label: 'sharp',
    }];
    const rests: import('./types').RestSymbol[] = [{
      bbox: [120, 45, 135, 75], xCenter: 127, label: 'rest_quarter',
      hasDot: null, track: 0, group: 0,
    }];
    const xml = buildMusicXml(staffs, [], [], [], [], sfns, rests, 'Test');
    expect(xml).toContain('<fifths>');
    expect(xml).toContain('<rest/>');
  });
});

describe('symbol extraction', () => {
  test('returns all symbol categories', () => {
    const width = 600, height = 120;
    const z = new Uint8Array(width * height);
    const staff = makeStaff([]);
    const gm = new Int32Array(width * height).fill(-1);
    const result = extractSymbols(z, z, z, z, [staff], gm, width, height);
    expect(Array.isArray(result.barlines)).toBe(true);
    expect(Array.isArray(result.clefs)).toBe(true);
    expect(Array.isArray(result.sfns)).toBe(true);
    expect(Array.isArray(result.rests)).toBe(true);
  });
});
