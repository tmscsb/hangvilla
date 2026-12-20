/**
 * Score interchange: every way a score comes into the app.
 *
 * Saved JSON, MusicXML, share links (all versions) and pasted text all go
 * through `importScore` / `sheetFromLink` and come out as a normalised score
 * (valid fields, legacy rows migrated, equal measure counts) or a readable error.
 */
import { pageTextToSheet, parsePageText } from './score-text';
import { BEAT_EPS, getMeasureCapacity, noteDurationBeats, pickupBeats, type Measure, type Sheet } from './music';
import { voiceNotes } from './editor';
import { parseMusicXml } from './musicxml';
import { decodeSheet, encodeSheet } from './sheet-url';
import { normalizeSheet } from './workspace-storage';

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
  if (pickupBeats(sheet) || (sheet.staves[0]?.measures.length ?? 0) < 2) return sheet;
  const full = getMeasureCapacity(sheet.timeSignature);
  const filled = (measure: Measure | undefined) => Math.max(0, ...[1, 2].map(voice => voiceNotes(measure, voice as 1 | 2).reduce((sum, note) => sum + (note.chord ? 0 : noteDurationBeats(note)), 0)));
  const first = Math.max(...sheet.staves.map(staff => filled(staff.measures[0])));
  const secondFull = sheet.staves.some(staff => Math.abs(filled(staff.measures[1]) - full) < BEAT_EPS);
  return first > BEAT_EPS && first < full - BEAT_EPS && secondFull ? { ...sheet, pickup: first } : sheet;
}

/** Import pasted or uploaded text: MusicXML, a saved score (JSON), a share link or page text. */
export function importScore(text: string): ImportResult {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, error: 'Nothing to import' };
  try {
    if (trimmed.startsWith('<')) return { ok: true, sheet: normalizeImported(parseMusicXml(trimmed)) };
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
      if (page.page.systems.length) return { ok: true, sheet: normalizeImported(pageTextToSheet(page.page), page.page.title) };
    }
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

/** Identity of a score's content for links: equal for the same music, whatever the ids or link version. */
export function linkIdentity(sheet: Sheet): string {
  return encodeSheet(normalizeImported(sheet));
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
