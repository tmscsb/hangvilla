/**
 * Practice speed in beats per minute. The app keeps the speed as a factor of the written tempo
 * (`AppState.tempoFactor`, half to double), so it carries over from score to score and through
 * tempo changes; people see and choose it in bpm, at the written tempo of the bar they are in.
 */
/** Practice speed limits, as a factor of the written tempo: half to double. */
export const PRACTICE_SPEED_MIN = 0.5;
export const PRACTICE_SPEED_MAX = 2;

/** Steps of the − / + buttons, in bpm. */
export const BPM_STEP = 5;

/** The slowest and fastest bpm for a written tempo, in whole beats. */
export function bpmRange(tempo: number): { min: number; max: number } {
  return { min: Math.ceil(tempo * PRACTICE_SPEED_MIN), max: Math.floor(tempo * PRACTICE_SPEED_MAX) };
}

/** The bpm heard at a written tempo and a practice factor. */
export function practiceBpm(tempo: number, factor: number): number {
  return Math.round(tempo * factor);
}

/** The factor that plays a written tempo at `bpm`, kept within the range. */
export function factorForBpm(tempo: number, bpm: number): number {
  const { min, max } = bpmRange(tempo);
  return Math.max(min, Math.min(max, bpm)) / tempo;
}

/** The bpm one − / + press away: the next multiple of the step, kept within the range. */
export function nudgedBpm(tempo: number, bpm: number, direction: 1 | -1): number {
  const { min, max } = bpmRange(tempo);
  const next = direction > 0
    ? Math.floor(bpm / BPM_STEP) * BPM_STEP + BPM_STEP
    : Math.ceil(bpm / BPM_STEP) * BPM_STEP - BPM_STEP;
  return Math.max(min, Math.min(max, next));
}

/** One-tap choices: half, three quarters, as written, and faster up to double, in round numbers. */
export function bpmChoices(tempo: number): number[] {
  const { min, max } = bpmRange(tempo);
  const round = (bpm: number) => Math.max(min, Math.min(max, Math.round(bpm / BPM_STEP) * BPM_STEP));
  const choices = [min, round(tempo * 0.75), Math.round(tempo), round(tempo * 1.25), round(tempo * 1.5), max];
  return [...new Set(choices)].sort((a, b) => a - b);
}
