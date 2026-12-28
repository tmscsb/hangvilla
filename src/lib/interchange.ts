/**
 * Score interchange: every way a score comes into the app.
 *
 * Saved JSON, MusicXML, share links (all versions) and pasted text all go
 * through `importScore` / `sheetFromLink` and come out as a normalised score
 * (valid fields, legacy rows migrated, equal measure counts) or a readable error.
 */
import { pageTextToSheet, parsePageText } from './score-text';
import { BEAT_EPS, genId, getMeasureCapacity, measureCapacity, noteDurationBeats, pickupBeats, sameTime, timeAt, type Measure, type Note, type Sheet } from './music';
import { choirOnTwoStaves, voiceNotes } from './editor';
import { parseMusicXml } from './musicxml';
import { decodeSheet, encodeSheet } from './sheet-url';
import { isShortLink } from './short-link';
import { normalizeSheet } from './score';

export type ImportResult = { ok: true; sheet: Sheet } | { ok: false; error: string };

/** Make any decoded or parsed score safe to edit. */
export function normalizeImported(value: unknown, fallbackTitle = 'Imported score'): Sheet {
  return withDetectedPickup(normalizeSheet(value, fallbackTitle));
}

/**
 * A score whose first bar is short in every part while the second bar is full starts
 * with a pickup (upbeat): mark it, so it is drawn and played as one instead of being
 * padded with rests.
 */
export function withDetectedPickup(sheet: Sheet): Sheet {
  if (!sheet.timeSignature || pickupBeats(sheet) || (sheet.staves[0]?.measures.length ?? 0) < 2) return sheet;
  const full = getMeasureCapacity(sheet.timeSignature);
  const filled = (measure: Measure | undefined) => Math.max(0, ...[1, 2].map(voice => voiceNotes(measure, voice as 1 | 2).reduce((sum, note) => sum + (note.chord ? 0 : noteDurationBeats(note)), 0)));
  const first = Math.max(...sheet.staves.map(staff => filled(staff.measures[0])));
  const secondFull = sheet.staves.some(staff => Math.abs(filled(staff.measures[1]) - measureCapacity(sheet, 1)) < BEAT_EPS);
  return first > BEAT_EPS && first < full - BEAT_EPS && secondFull ? { ...sheet, pickup: first } : sheet;
}

/** How long the notes of a bar last, in quarter beats: its longer voice, across all staves. */
function barFilled(sheet: Sheet, index: number): number {
  return Math.max(0, ...sheet.staves.flatMap(staff => [1, 2].map(voice => voiceNotes(staff.measures[index], voice as 1 | 2).reduce((sum, note) => sum + (note.chord ? 0 : noteDurationBeats(note)), 0))));
}

/** Two bars as one: each voice's notes in turn; the signs at the left of the first and the right of the second. */
function joinBars(first: Measure, second: Measure): Measure {
  const voice = (measure: Measure, which: 1 | 2) => measure.notes.filter(note => (note.voice === 2 ? 2 : 1) === which);
  const joined: Measure = { ...first, notes: [...voice(first, 1), ...voice(second, 1), ...voice(first, 2), ...voice(second, 2)] };
  delete joined.repeatEnd;
  delete joined.doubleBar;
  if (second.repeatEnd) joined.repeatEnd = true;
  if (second.doubleBar) joined.doubleBar = true;
  return joined;
}

/** A copy of a bar with new ids, its words as given. */
function copyBar(measure: Measure, words: (note: Note) => Pick<Note, 'lyric' | 'verses'>): Measure {
  return {
    ...measure,
    id: genId(),
    notes: measure.notes.map(note => {
      const { lyric: _lyric, verses: _verses, ...rest } = note;
      return { ...rest, ...words(note), id: genId() };
    }),
  };
}

/** A bar as long as its notes, in a time of its own (3/4 among 4/4), and the time it interrupts again after it. */
function withTimeOfItsOwn(sheet: Sheet, index: number, time: NonNullable<Sheet['timeSignature']>): Sheet {
  const beats = barFilled(sheet, index);
  const own: Measure['timeChange'] = Number.isInteger(beats) ? [beats, 4] : Number.isInteger(beats * 2) ? [beats * 2, 8] : undefined;
  if (!own || index === 0) return sheet;
  return {
    ...sheet,
    staves: sheet.staves.map(staff => ({
      ...staff,
      measures: staff.measures.map((measure, at) => (at === index ? { ...measure, timeChange: own } : at === index + 1 && !measure.timeChange ? { ...measure, timeChange: time } : measure)),
    })),
  };
}

/**
 * Bars a file splits in two (3 + 1 beats of 4/4, often numbered "4" and "4a"), mostly where a
 * repeat sign or a line of the hymn ends in the middle of a bar: joined back into whole bars,
 * so they are drawn and played as bars of their time. A repeat sign cannot stand in the middle
 * of a bar, so such a repeat is written out: the first time through runs on into the repeated
 * upbeat, the second into what follows; a bar left short becomes a bar of its own time. The
 * second time through sings the second line of words where the repeated part has two and the
 * rest one.
 */
export function withWholeBars(sheet: Sheet): Sheet {
  if (!sheet.timeSignature || !sheet.staves.length) return sheet;
  let current = sheet;
  const full = (index: number) => getMeasureCapacity(timeAt(current, index));
  const short = (index: number) => {
    const filled = barFilled(current, index);
    return filled > BEAT_EPS && filled < full(index) - BEAT_EPS;
  };
  const fits = (index: number, other: number) => short(index) && short(other) && Math.abs(barFilled(current, index) + barFilled(current, other) - full(index)) < BEAT_EPS;
  const plain = (measure: Measure | undefined) => !!measure && !measure.ending && !measure.keyChange && !measure.timeChange && !measure.tempoChange && !measure.repeatStart;
  const bars = () => current.staves[0].measures;
  const pickup = pickupBeats(current) > 0;
  const joinsNext = (index: number) => plain(bars()[index + 1]) && sameTime(timeAt(current, index), timeAt(current, index + 1)) && fits(index, index + 1);
  for (let index = pickup ? 1 : 0; index < bars().length - 1; index++) {
    const here = bars()[index];
    if (here.ending || !short(index)) continue;
    if (!here.repeatEnd) {
      if (!joinsNext(index)) continue;
      current = { ...current, staves: current.staves.map(staff => ({ ...staff, measures: [...staff.measures.slice(0, index), joinBars(staff.measures[index], staff.measures[index + 1]), ...staff.measures.slice(index + 2)] })) };
      continue;
    }
    // A repeat in the middle of a bar: written out.
    let from = index;
    while (from >= 0 && !bars()[from].repeatStart) from--;
    const section = Math.max(0, from);
    if (bars().slice(section, index + 1).some(measure => measure.ending) || bars()[index + 1]?.ending) continue;
    const verses = (measures: Measure[]) => Math.max(0, ...measures.flatMap(measure => measure.notes.map(note => (note.lyric ? 1 : 0) + (note.verses?.length ?? 0))));
    const twoLines = verses(bars().slice(section, index + 1)) === 2 && verses(bars().slice(index + 1)) <= 1;
    const firstTime = (note: Note) => (twoLines ? (note.lyric ? { lyric: note.lyric } : {}) : { lyric: note.lyric, verses: note.verses });
    const secondTime = (note: Note) => (twoLines ? (note.verses?.[0] ? { lyric: note.verses[0] } : {}) : { lyric: note.lyric, verses: note.verses });
    const clean = (measure: Measure) => {
      const next = { ...measure };
      delete next.repeatStart;
      delete next.repeatEnd;
      return next;
    };
    const time = timeAt(current, index)!;
    const intoUpbeat = section === 0 && pickup && fits(index, 0);
    const intoNext = joinsNext(index);
    const last = index - section;
    const written = current.staves.map(staff => {
      const m = staff.measures;
      const once = m.slice(section, index + 1).map(measure => clean(copyBar(measure, firstTime)));
      const again = m.slice(section, index + 1).map(measure => clean(copyBar(measure, secondTime)));
      return [
        ...m.slice(0, section),
        ...once.slice(0, last),
        intoUpbeat ? joinBars(once[last], again[0]) : once[last],
        ...again.slice(intoUpbeat ? 1 : 0, last),
        intoNext ? joinBars(again[last], m[index + 1]) : again[last],
      ];
    });
    const rest = intoNext ? index + 2 : index + 1;
    current = { ...current, staves: current.staves.map((staff, at) => ({ ...staff, measures: [...written[at], ...staff.measures.slice(rest)] })) };
    const secondEnd = written[0].length - 1;
    // Bars left short: the first time through at `index`, the second at its end.
    if (!intoNext) current = withTimeOfItsOwn(current, secondEnd, time);
    if (!intoUpbeat) current = withTimeOfItsOwn(current, index, time);
    index = secondEnd;
  }
  return current;
}

/** Import pasted or uploaded text: MusicXML, a saved score (JSON), a share link or page text. */
export function importScore(text: string): ImportResult {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, error: 'Nothing to import' };
  try {
    if (trimmed.startsWith('<')) return { ok: true, sheet: withWholeBars(normalizeImported(parseMusicXml(trimmed))) };
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      const value = JSON.parse(trimmed) as unknown;
      if (!value || typeof value !== 'object' || !Array.isArray((value as { staves?: unknown }).staves)) {
        return { ok: false, error: 'That file is not a saved score' };
      }
      return { ok: true, sheet: normalizeImported(value) };
    }
    const linked = sheetFromLink(trimmed);
    if (linked) return { ok: true, sheet: linked };
    if (/^\s*[SATB]\s*:/im.test(trimmed)) {
      const page = parsePageText(trimmed);
      if (!page.ok) return { ok: false, error: `Page text: ${page.error}` };
      if (page.page.systems.length) {
        const sheet = normalizeImported(pageTextToSheet(page.page), page.page.title);
        return { ok: true, sheet: (page.page.staves === 2 ? choirOnTwoStaves(sheet) : null) ?? sheet };
      }
    }
    if (isShortLink(trimmed)) return { ok: false, error: 'Open this short link in the browser: it opens the score here' };
    return { ok: false, error: 'Paste a share link, a saved score, MusicXML or page text' };
  } catch (error) {
    return { ok: false, error: error instanceof Error && error.message ? error.message : 'Import failed' };
  }
}

/** A share link (full URL, `?s=…` query or the bare code) as a normalised score. */
export function sheetFromLink(link: string): Sheet | null {
  const code = linkCode(link);
  if (!code) return null;
  const decoded = decodeSheet(code);
  return decoded ? normalizeImported(decoded, decoded.title || 'Shared score') : null;
}

/**
 * A link that carries a score as page text, as a chat assistant writes it
 * (assistant-guide.ts): `…/#page=title:%20X;key:%200;S:%20C5:q…`, lines separated
 * by ";" (or real line breaks, percent-encoded). Null when the link is not one of these.
 */
export function scoreFromPageLink(link: string): ImportResult | null {
  const at = link.indexOf('#page=');
  if (at < 0) return null;
  const decode = (piece: string) => {
    try { return decodeURIComponent(piece); } catch { return piece.replace(/%20/g, ' ').replace(/%0A/gi, '\n').replace(/%23/g, '#').replace(/%7C/gi, '|'); }
  };
  const text = link.slice(at + '#page='.length).split(';').map(decode).join('\n');
  return importScore(text);
}

/** Identity of a score's content for links: equal for the same music, whatever the ids, page layout or link version. */
export function linkIdentity(sheet: Sheet): string {
  const { page: _layout, ...music } = normalizeImported(sheet);
  return encodeSheet(music);
}

/** The saved score a link points to, if it is already in the workspace. */
export function findLinkedSheet(sheets: Sheet[], linked: Sheet): Sheet | undefined {
  const identity = linkIdentity(linked);
  return sheets.find(sheet => linkIdentity(sheet) === identity);
}

function linkCode(link: string): string | null {
  const trimmed = link.trim();
  if (!trimmed) return null;
  if (/^[A-Za-z0-9_-]+$/.test(trimmed)) return trimmed;
  try {
    const url = new URL(trimmed, 'https://example.invalid/');
    return url.searchParams.get('s');
  } catch {
    return null;
  }
}
