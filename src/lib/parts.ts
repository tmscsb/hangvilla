/**
 * Parts: who sings what.
 *
 * A **part** is one notation voice of one staff, sung by (at most) one choir
 * role. A plain staff carries one part; a merged staff (e.g. S+A) carries two.
 * Every question of the form "which role / clef / label belongs to this staff
 * voice?" is answered here, so entry, rendering, playback focus, the tracer and
 * the settings all agree.
 */
import {
  CHOIR_VOICE_LABELS,
  choirVoiceClef,
  staffLabel,
  staffShortLabel,
  type ChoirVoice,
  type Clef,
  type Note,
  type Sheet,
  type Staff,
} from './music';

export type Voice = 1 | 2;

export interface Part {
  staffId: string;
  staffIndex: number;
  voice: Voice;
  role?: ChoirVoice;
  /** Clef this part is written in on its own staff (used for reference pitch and when splitting). */
  homeClef: Clef;
  /** Full label, e.g. "Soprano", "Alto", "Staff 3". */
  label: string;
  /** One- to three-letter label for tight spaces. */
  shortLabel: string;
}

/** What a practice run concentrates on. */
export type PlaybackFocus = 'all' | ChoirVoice | { staffId: string };
export type OthersLevel = 'mute' | 'soft' | 'full';

/** Normalise a note's notation voice. */
export function noteVoice(note: Pick<Note, 'voice'>): Voice {
  return note.voice === 2 ? 2 : 1;
}

/** A staff has a second part when it was merged from two staves or already holds voice-2 notes. */
export function staffHasVoice2(staff: Staff): boolean {
  return !!staff.voice2ChoirVoice
    || !!staff.voice2Clef
    || staff.measures.some(measure => measure.notes.some(note => note.voice === 2));
}

export function partRole(staff: Staff, voice: Voice): ChoirVoice | undefined {
  return voice === 2 ? staff.voice2ChoirVoice : staff.choirVoice;
}

/**
 * The clef a staff is drawn in. Both voices of a merged staff are engraved in
 * it, so pitch ↔ staff-position conversions on screen always use this clef.
 */
export function drawnClef(staff: Staff): Clef {
  return staff.clef;
}

/** The clef a part would have on a staff of its own. */
export function homeClef(staff: Staff, voice: Voice): Clef {
  if (voice === 1) return staff.voice1Clef ?? staff.clef;
  if (staff.voice2Clef) return staff.voice2Clef;
  return staff.voice2ChoirVoice ? choirVoiceClef(staff.voice2ChoirVoice) : staff.clef;
}

export function staffParts(staff: Staff, staffIndex: number): Part[] {
  const parts: Part[] = [makePart(staff, staffIndex, 1)];
  if (staffHasVoice2(staff)) parts.push(makePart(staff, staffIndex, 2));
  return parts;
}

export function scoreParts(sheet: Pick<Sheet, 'staves'>): Part[] {
  return sheet.staves.flatMap((staff, index) => staffParts(staff, index));
}

/** The part sung by a choir role: its own staff first, otherwise the lower voice of a merged staff. */
export function partForRole(sheet: Pick<Sheet, 'staves'>, role: ChoirVoice): Part | null {
  const parts = scoreParts(sheet).filter(part => part.role === role);
  return parts.find(part => part.voice === 1) ?? parts[0] ?? null;
}

/** Roles not yet sung by any part, in S-A-T-B order. */
export function unusedRoles(sheet: Pick<Sheet, 'staves'>, all: readonly ChoirVoice[]): ChoirVoice[] {
  const used = new Set(scoreParts(sheet).map(part => part.role).filter(Boolean));
  return all.filter(role => !used.has(role));
}

/** Whether a staff voice is the one being practised. */
export function partIsFocused(sheet: Pick<Sheet, 'staves'>, focus: PlaybackFocus, staffId: string, voice: Voice): boolean {
  if (focus === 'all') return true;
  if (typeof focus === 'object') return focus.staffId === staffId;
  const staff = sheet.staves.find(candidate => candidate.id === staffId);
  return !!staff && partRole(staff, voice) === focus;
}

/** Playback gain for a staff voice under a focus. */
export function partGain(sheet: Pick<Sheet, 'staves'>, focus: PlaybackFocus, others: OthersLevel, staffId: string, voice: Voice): number {
  if (partIsFocused(sheet, focus, staffId, voice)) return 1;
  return othersGain(others);
}

/** Playback gain of the voices not being practised. */
export function othersGain(others: OthersLevel): number {
  return others === 'mute' ? 0 : others === 'soft' ? 0.32 : 0.9;
}

/** Whether two practice focuses are the same (a staff focus is compared by its staff). */
export function sameFocus(a: PlaybackFocus, b: PlaybackFocus): boolean {
  if (typeof a === 'object' || typeof b === 'object') {
    return typeof a === 'object' && typeof b === 'object' && a.staffId === b.staffId;
  }
  return a === b;
}

/** Focus targets for the practice bar: one per role, plus one per staff without a role. */
export interface FocusTarget {
  key: string;
  focus: PlaybackFocus;
  label: string;
  shortLabel: string;
}

export function focusTargets(sheet: Pick<Sheet, 'staves'>): FocusTarget[] {
  const targets: FocusTarget[] = [];
  const seenRoles = new Set<ChoirVoice>();
  const seenStaves = new Set<string>();
  for (const part of scoreParts(sheet)) {
    if (part.role) {
      if (seenRoles.has(part.role)) continue;
      seenRoles.add(part.role);
      targets.push({ key: part.role, focus: part.role, label: CHOIR_VOICE_LABELS[part.role], shortLabel: CHOIR_VOICE_LABELS[part.role][0] });
    } else if (part.voice === 1 && !seenStaves.has(part.staffId)) {
      seenStaves.add(part.staffId);
      targets.push({ key: part.staffId, focus: { staffId: part.staffId }, label: part.label, shortLabel: part.shortLabel });
    }
  }
  return targets;
}

/** Staff label including the second part, e.g. "Soprano / Alto". */
export function staffPartsLabel(staff: Staff, staffIndex: number, short = false): string {
  const parts = staffParts(staff, staffIndex).filter(part => part.voice === 1 || part.role);
  if (short) return parts.map(part => part.shortLabel).join('');
  return parts.map(part => part.label).join(' / ');
}

function makePart(staff: Staff, staffIndex: number, voice: Voice): Part {
  const role = partRole(staff, voice);
  const label = voice === 1
    ? staffLabel(staff, staffIndex)
    : staff.voice2Name?.trim() || (role ? CHOIR_VOICE_LABELS[role] : `${staffLabel(staff, staffIndex)} (voice 2)`);
  const shortLabel = voice === 1
    ? staffShortLabel(staff, staffIndex)
    : role ? CHOIR_VOICE_LABELS[role][0] : '2';
  return { staffId: staff.id, staffIndex, voice, role, homeClef: homeClef(staff, voice), label, shortLabel };
}

/** A part's key: "staffId:voice". */
export function partKey(part: Pick<Part, 'staffId' | 'voice'>): string {
  return `${part.staffId}:${part.voice}`;
}

/**
 * The score without some parts (keys from partKey), e.g. to print only the women's
 * parts. A staff that loses both parts goes; a shared staff that loses one keeps the
 * other, and a lower voice left alone moves up into voice 1 with its own clef and role.
 * Leaving out every part gives the score back unchanged.
 */
export function sheetWithoutParts<T extends Pick<Sheet, 'staves'>>(sheet: T, hidden: readonly string[]): T {
  if (!hidden.length) return sheet;
  const hide = new Set(hidden);
  const staves: Staff[] = [];
  for (const staff of sheet.staves) {
    const keep1 = !hide.has(`${staff.id}:1`);
    const keep2 = staffHasVoice2(staff) && !hide.has(`${staff.id}:2`);
    if (keep1 && (keep2 || !staffHasVoice2(staff))) {
      staves.push(staff);
    } else if (keep1) {
      const { voice2ChoirVoice: _role, voice2Clef: _clef, voice2Name: _name, voice1Clef, ...rest } = staff;
      staves.push({ ...rest, clef: voice1Clef ?? staff.clef, measures: staff.measures.map(measure => ({ ...measure, notes: measure.notes.filter(note => noteVoice(note) === 1) })) });
    } else if (keep2) {
      const { voice2ChoirVoice, voice2Clef: _clef, voice2Name, voice1Clef: _own1, choirVoice: _own, name: _name, ...rest } = staff;
      staves.push({
        ...rest,
        clef: homeClef(staff, 2),
        ...(voice2ChoirVoice ? { choirVoice: voice2ChoirVoice } : {}),
        ...(voice2Name ? { name: voice2Name } : {}),
        measures: staff.measures.map(measure => ({
          ...measure,
          notes: measure.notes.filter(note => noteVoice(note) === 2).map(({ voice: _voice, ...note }) => note),
        })),
      });
    }
  }
  return staves.length ? { ...sheet, staves } : sheet;
}
