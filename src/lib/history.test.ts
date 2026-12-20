import { describe, expect, test } from 'bun:test';
import { beginGesture, createHistory, endGesture, record, redo, undo } from './history';

describe('history', () => {
  test('undo and redo walk back and forth', () => {
    let h = createHistory<number>();
    h = record(h, 1); // 1 -> 2
    h = record(h, 2); // 2 -> 3
    const u = undo(h, 3)!;
    expect(u.restore).toBe(2);
    const r = redo(u.history, 2)!;
    expect(r.restore).toBe(3);
    expect(undo(createHistory<number>(), 0)).toBeNull();
    expect(redo(h, 3)).toBeNull();
  });

  test('a new change clears redo', () => {
    let h = createHistory<number>();
    h = record(h, 1);
    h = undo(h, 2)!.history;
    expect(h.future).toEqual([2]);
    h = record(h, 1);
    expect(h.future).toEqual([]);
  });

  test('a gesture is one undo step, and an empty gesture none', () => {
    let h = createHistory<number>();
    h = beginGesture(h, 10);
    h = record(h, 10);
    h = record(h, 11);
    h = beginGesture(h, 12); // nested
    h = record(h, 12);
    h = endGesture(h);
    expect(h.past).toEqual([]);
    h = endGesture(h);
    expect(h.past).toEqual([10]);
    h = endGesture(beginGesture(h, 13));
    expect(h.past).toEqual([10]);
  });

  test('keeps at most `limit` steps', () => {
    let h = createHistory<number>(3);
    for (let i = 0; i < 5; i++) h = record(h, i);
    expect(h.past).toEqual([2, 3, 4]);
  });
});
