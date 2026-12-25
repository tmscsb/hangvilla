/**
 * Preferences: small settings remembered on this device (zoom, practice speed, voice names,
 * entry mode, tracer view…). Each has one key here; reading falls back to a default
 * when nothing usable is stored, and writing never fails (private mode, no storage).
 * Scores are not preferences: they live in the workspace (workspace-storage.ts).
 */
export const PREF_KEYS = {
  zoom: 'hangvilla-zoom',
  pageZoom: 'hangvilla-page-zoom',
  scoreView: 'hangvilla-score-view',
  pageLayout: 'hangvilla-page-layout',
  partNames: 'hangvilla-part-names',
  piano: 'hangvilla-piano',
  keyHints: 'hangvilla-key-hints',
  others: 'hangvilla-others',
  practisedPart: 'hangvilla-practised-part',
  practiceSpeed: 'hangvilla-practice-speed',
  loop: 'hangvilla-loop',
  metronome: 'hangvilla-metronome',
  entry: 'hangvilla-entry',
  traceGuides: 'hangvilla-trace-guides',
  traceView: 'hangvilla-trace-view',
  traceDarkness: 'hangvilla-trace-darkness',
  detectLayout: 'hangvilla-detect-layout',
  mode: 'hangvilla-mode',
  libraryOrder: 'hangvilla-library-order',
  midi: 'hangvilla-midi',
  lastBackup: 'hangvilla-last-backup',
} as const;

export type PrefName = keyof typeof PREF_KEYS;

function stored(name: PrefName): string | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(PREF_KEYS[name]);
  } catch {
    return null;
  }
}

/** One of `allowed`, or `fallback`. */
export function readChoice<T extends string>(name: PrefName, allowed: readonly T[], fallback: T): T {
  const value = stored(name) as T | null;
  return value !== null && allowed.includes(value) ? value : fallback;
}

/** A number in [min, max] (whole numbers only with `integer`), or `fallback`. */
export function readNumber(name: PrefName, min: number, max: number, fallback: number, integer = false): number {
  const text = stored(name);
  if (text === null || text.trim() === '') return fallback;
  const value = Number(text);
  return Number.isFinite(value) && value >= min && value <= max && (!integer || Number.isInteger(value)) ? value : fallback;
}

/** A stored object, unchecked (the caller makes it usable), or `null`. */
export function readJson(name: PrefName): unknown {
  try {
    return JSON.parse(stored(name) ?? 'null');
  } catch {
    return null;
  }
}

export function writePref(name: PrefName, value: string | number): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(PREF_KEYS[name], String(value));
  } catch { /* preferences are optional */ }
}
