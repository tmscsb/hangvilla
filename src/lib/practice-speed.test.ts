import { describe, expect, test } from 'bun:test';
import { factorForBpm, nudgedBpm, practiceBpm } from './practice-speed';

describe('practice speed in bpm', () => {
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
});
