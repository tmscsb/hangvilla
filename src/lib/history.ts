/**
 * Undo history over immutable snapshots.
 *
 * Snapshots are stored by reference, so callers must never mutate a snapshot
 * after handing it over. A *gesture* (e.g. dragging a note) groups every change
 * made between `begin` and `end` into a single undo step.
 */
export interface History<T> {
  past: T[];
  future: T[];
  /** State before the open gesture, and whether anything changed during it. */
  gesture: { before: T; depth: number; changed: boolean } | null;
  limit: number;
}

export function createHistory<T>(limit = 150): History<T> {
  return { past: [], future: [], gesture: null, limit };
}

/** Note that the state is about to change from `before`. */
export function record<T>(history: History<T>, before: T): History<T> {
  if (history.gesture) {
    return history.gesture.changed ? history : { ...history, gesture: { ...history.gesture, changed: true } };
  }
  return { ...history, past: [...history.past, before].slice(-history.limit), future: [] };
}

export function beginGesture<T>(history: History<T>, current: T): History<T> {
  if (history.gesture) return { ...history, gesture: { ...history.gesture, depth: history.gesture.depth + 1 } };
  return { ...history, gesture: { before: current, depth: 1, changed: false } };
}

export function endGesture<T>(history: History<T>): History<T> {
  const gesture = history.gesture;
  if (!gesture) return history;
  if (gesture.depth > 1) return { ...history, gesture: { ...gesture, depth: gesture.depth - 1 } };
  const closed = { ...history, gesture: null };
  return gesture.changed ? { ...closed, past: [...closed.past, gesture.before].slice(-history.limit), future: [] } : closed;
}

export function undo<T>(history: History<T>, current: T): { history: History<T>; restore: T } | null {
  const restore = history.past[history.past.length - 1];
  if (restore === undefined) return null;
  return {
    history: { ...history, gesture: null, past: history.past.slice(0, -1), future: [...history.future, current].slice(-history.limit) },
    restore,
  };
}

export function redo<T>(history: History<T>, current: T): { history: History<T>; restore: T } | null {
  const restore = history.future[history.future.length - 1];
  if (restore === undefined) return null;
  return {
    history: { ...history, gesture: null, future: history.future.slice(0, -1), past: [...history.past, current].slice(-history.limit) },
    restore,
  };
}
