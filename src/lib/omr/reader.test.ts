import { describe, expect, test } from 'bun:test';
import { barsThatAddUp } from './reader';

describe('which bars add up (the others make the reader look again)', () => {
  test('a full bar does, a short one does not', () => {
    expect(barsThatAddUp([192, 192, 144, 192], 192)).toBe(3);
  });

  test('a pickup does when the joined staff has the same one', () => {
    expect(barsThatAddUp([48, 192, 192], 192, [[48, 192, 192]])).toBe(3);
    expect(barsThatAddUp([48, 192, 192], 192, [[96, 192, 192]])).toBe(2);
    expect(barsThatAddUp([48, 192, 192], 192)).toBe(2);
  });

  test('so does a last bar that goes on in the next line', () => {
    expect(barsThatAddUp([192, 192, 144], 192, [[192, 192, 144]])).toBe(3);
  });

  test('a short bar inside the line, or a bar too long, does not, whatever the other staff says', () => {
    expect(barsThatAddUp([192, 144, 192], 192, [[192, 144, 192]])).toBe(2);
    expect(barsThatAddUp([216, 192], 192, [[216, 192]])).toBe(1);
  });

  test('a staff read with another number of bars confirms nothing', () => {
    expect(barsThatAddUp([48, 192, 192], 192, [[48, 192]])).toBe(2);
  });
});
