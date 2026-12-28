import { describe, expect, test } from 'bun:test';
import { bpmChoices, bpmRange, factorForBpm, nudgedBpm, practiceBpm } from './practice-speed';

describe('practice speed in bpm', () => {
  test('half to double the written tempo, in whole beats', () => {
    expect(bpmRange(90)).toEqual({ min: 45, max: 180 });
    expect(bpmRange(93)).toEqual({ min: 47, max: 186 });
  });

  test('a bpm gives back the factor that plays it, kept in range', () => {
    expect(practiceBpm(90, factorForBpm(90, 115))).toBe(115);
    expect(factorForBpm(90, 300)).toBe(2);
    expect(factorForBpm(90, 10)).toBe(0.5);
  });

  test('− / + go to the next multiple of 5, and stop at the ends', () => {
    expect(nudgedBpm(93, 93, 1)).toBe(95);
    expect(nudgedBpm(93, 93, -1)).toBe(90);
    expect(nudgedBpm(90, 90, 1)).toBe(95);
    expect(nudgedBpm(90, 180, 1)).toBe(180);
    expect(nudgedBpm(93, 50, -1)).toBe(47);
  });

  test('the one-tap choices run from half to double, with the written tempo among them', () => {
    expect(bpmChoices(90)).toEqual([45, 70, 90, 115, 135, 180]);
    expect(bpmChoices(120)).toEqual([60, 90, 120, 150, 180, 240]);
    expect(bpmChoices(93)).toContain(93);
  });
});
