import { keySignatureAccidentalFor, midiToNoteInKey, staffStepOf, type Clef } from '$lib/music';

/** Ledger lines drawn at most, above or below the staff; pitches further out get no hint. */
export const HINT_MAX_LEDGERS = 3;
export const HINT_LOWEST_STEP = -2 * HINT_MAX_LEDGERS;
export const HINT_HIGHEST_STEP = 8 + 2 * HINT_MAX_LEDGERS;

export interface KeyHint {
  /** Staff step of the notehead: 0 = bottom line, 8 = top line. */
  step: number;
  /**
   * Sounding accidental to draw before the notehead ('' for none), spelled for the key.
   * The hint has no key signature, so a B♭ in F major still shows its flat.
   */
  accidental: '' | '♯' | '♭';
  /** Steps of the ledger lines the notehead needs. */
  ledgers: number[];
}

/** Where a sounding pitch sits on a staff in the given clef, for the little staff drawn on an input key. */
export function keyHint(midi: number, clef: Clef, keySignature: number): KeyHint | null {
  const spelled = midiToNoteInKey(midi, keySignature);
  const step = staffStepOf(spelled.name, spelled.octave, clef);
  if (step < HINT_LOWEST_STEP || step > HINT_HIGHEST_STEP) return null;
  const ledgers: number[] = [];
  for (let s = -2; s >= step; s -= 2) ledgers.push(s);
  for (let s = 10; s <= step; s += 2) ledgers.push(s);
  const sounding = spelled.accidental === '' ? keySignatureAccidentalFor(spelled.name, keySignature) : spelled.accidental;
  return { step, accidental: sounding === '#' ? '♯' : sounding === 'b' ? '♭' : '', ledgers };
}
