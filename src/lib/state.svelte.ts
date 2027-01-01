/**
 * App state: the reactive adapter around the pure modules.
 *
 * Score edits and note entry are decided by `entry.ts` / `editor.ts`; undo by
 * `history.ts`. This class holds the results in runes, persists the workspace
 * (debounced) and performs side effects (notices, auditioning pitches).
 * Sheets, cursor and palette are immutable values: replace them, never mutate.
 */
import { readChoice, readJson, readNumber, writePref } from '$lib/prefs';
import { clampKey, clampTempo, cleanText } from '$lib/score';
import type { PartNameStyle } from '$lib/musicxml';
import { normalizePageLayout, type PageLayout } from '$lib/page-layout';
import { nextSyllableNote, setPartVerse } from '$lib/lyrics';
import {
  barsLabel,
  type Sheet, type Measure, type Clef, type ChoirVoice, type SharedLyrics,
  createNewSheet, sheetWithoutVerses, verseCount, createEmptyStaff, genId, choirVoiceClef, CHOIR_VOICES,
  keyAt, measureCapacity, noteInKey, type Note, type TimeSignature,
} from '$lib/music';
import { fitBars, setBarChange, type ChangeKind, type ChangeValues } from '$lib/bar-changes';
import {
  cloneMeasureContent, deleteMeasures, equalizeMeasureCounts, groupOf, insertMeasure, locateNote, measureCount,
  choirOnTwoStaves, mergeStavesAsVoices, pasteMeasures, replaceStaffVoices, splitStaffVoices, transposeSheetToKey, semitonesBetweenKeys, setBarSigns, toggleEnding,
  voiceNotes, type StaffVoiceUpdate, changePickup, copySheet, insertStaff, moveStaff, patchStaff, type StaffPatch,
} from '$lib/editor';
import {
  DEFAULT_PALETTE, applyEntry, focusNoteId, initialCursor, insertionPoint, keyOfNote, normalizeCursor,
  type Cursor, type EntryCommand, type EntryResult, type EntryState, type InsertionPoint, type Palette,
} from '$lib/entry';
import { tidyNotes, tidySpans, type SelectedPart } from '$lib/expression';
import { selectedBars, selectedParts, selectedRun, type BarBlock } from '$lib/selection';
import { beginGesture, createHistory, endGesture, record, redo, undo, type History } from '$lib/history';
import { focusTargets, partKey, scoreParts, sheetWithoutParts, unusedRoles, type OthersLevel, type PlaybackFocus, type Voice } from '$lib/parts';
import { normalizeSheet } from '$lib/score';
import { PRACTICE_SPEED_MAX, PRACTICE_SPEED_MIN } from '$lib/practice-speed';
import { withLowerParts, type Harmony } from '$lib/harmonize';
import { normalizeWorkspace, type StoredWorkspace } from '$lib/workspace-storage';
import type { DeletedScore, LibraryStore } from '$lib/library-storage';
import { mergeBackup } from '$lib/backup';
import { deleteTraceProject } from '$lib/trace-storage';
import { deleteReadingCheck } from '$lib/reading-check.svelte';

export type { PlaybackFocus, OthersLevel };

const SEGMENT_CLIPBOARD_KIND = 'hangvilla.segment';

const SAVE_DELAY_MS = 400;
/** How long a deleted score can be brought back. */
export const KEEP_DELETED_DAYS = 30;
/** Scores that could not be read when the app opened are looked for again this often. */
const LOOK_AGAIN_MS = 2000;

/**
 * Copied music: a block of bars (staff by staff), or a run of notes of one part, with the
 * key each bar or the notes are written in (absent when an older version copied them).
 */
type Clip = { kind: 'bars'; staves: Measure[][]; keys?: number[] } | { kind: 'notes'; notes: Note[]; key?: number };

/** Bars as copied: fresh ids, and no slur or hairpin that began or ended outside them. */
function copiedBars(measures: Measure[]): Measure[] {
  const kept = new Map(tidyNotes(measures.flatMap(measure => measure.notes)).map(note => [note.id, note]));
  return measures.map(measure => cloneMeasureContent({ ...measure, notes: measure.notes.map(note => kept.get(note.id) ?? note) }));
}

function countOf(count: number, one: string): string {
  return `${count} ${one}${count === 1 ? '' : 's'}`;
}

/** One undo step: of one score. Undo never adds, removes or switches scores. */
type Snapshot = { sheet: Sheet; cursor: Cursor; pageLayout: PageLayout };

export interface Notice {
  id: number;
  text: string;
  tone: 'info' | 'warn';
}

export type AppMode = 'view' | 'edit';

export function sheetHasNotes(sheet: Sheet): boolean {
  return sheet.staves.some(staff => staff.measures.some(measure => measure.notes.some(note => !note.isRest)));
}

/** The score as sheets of paper (exactly what is printed), or filling the width of the screen. */
export type ScoreViewStyle = 'page' | 'flow';

export const SCORE_ZOOM_MIN = 0.5;
/** Paper can be magnified more: on a phone a whole page width is small. */
export const SCORE_ZOOM_MAX: Record<ScoreViewStyle, number> = { page: 4, flow: 2 };

/** Practice speed, relative to the score's tempo. */

export class AppState {
  sheets = $state.raw<Sheet[]>([]);
  currentSheetId = $state<string>('');
  storageStatus = $state<'saved' | 'saving' | 'error'>('saved');
  storageError = $state<string>('');
  lastSavedAt = $state<number | null>(null);
  /** When each score was last changed (ms), by score id: the library lists the newest first. */
  sheetTimes = $state.raw<Record<string, number>>({});
  /** Looking at a score (and listening), or changing it. */
  mode = $state<AppMode>('view');

  /** Input cursor and selection (see entry.ts). */
  cursor = $state.raw<Cursor>({ staffId: null, measureIndex: 0, voice: 1, selectedNoteId: null, lastInputNoteId: null, measureSelected: false, rangeEndNoteId: null, barRangeEnd: null });
  /** Duration, dot, triplet and chord mode for the next note. */
  palette = $state.raw<Palette>({ ...DEFAULT_PALETTE });
  /** Tap on the staff to place notes (MuseScore "note input" mode). */
  inputMode = $state(false);
  /** Taps stretch the selection instead of starting a new one (Shift does the same on a keyboard). */
  selecting = $state(false);
  /** The panel with dynamics, marks, slurs, words and bar signs, in the place of the note keys. */
  marksOpen = $state(false);
  lyricEditing = $state(false);
  /** The import dialog (pick a file or paste). */
  importOpen = $state(false);
  /** Which verse the lyrics bar types into (1-based). */
  lyricVerse = $state(1);
  /** The part whose words the lyric editor is writing (shown on the score while it is open). */
  lyricPart = $state<{ staffId: string; voice: Voice } | null>(null);
  hoveredMidi = $state<number | null>(null);

  // Playback
  isPlaying = $state(false);
  playingNoteIds = $state.raw<string[]>([]);
  playingMeasureIndex = $state<number | null>(null);
  playbackFocus = $state<PlaybackFocus>('all');
  /** Parts hidden while reading (keys from partKey), by score id. Not saved: the score is not changed. */
  private hiddenParts = $state.raw<Record<string, string[]>>({});
  /** Verses hidden while reading (1-based), by score id. Not saved either. */
  private hiddenVerses = $state.raw<Record<string, number[]>>({});
  othersLevel = $state<OthersLevel>(readChoice('others', ['mute', 'soft', 'full'] as const, 'soft'));
  /** Practice speed (1 = the score's own tempo). */
  tempoFactor = $state(readNumber('practiceSpeed', PRACTICE_SPEED_MIN, PRACTICE_SPEED_MAX, 1));
  loopPlayback = $state(readChoice('loop', ['on', 'off'] as const, 'off') === 'on');
  metronome = $state(readChoice('metronome', ['on', 'off'] as const, 'off') === 'on');

  // Chrome
  sidebarOpen = $state(false);
  traceOpen = $state(false);
  scoreSettingsOpen = $state(false);
  /** The dialog that writes alto, tenor and bass under the soprano. */
  harmonizeOpen = $state(false);
  /** The page layout panel. */
  pageSettingsOpen = $state(false);
  /** On a phone a whole sheet of paper is too small to read or to point at: there the music fills the screen. */
  scoreView = $state<ScoreViewStyle>(readChoice('scoreView', ['page', 'flow'] as const,
    typeof window !== 'undefined' && Math.min(window.innerWidth, window.innerHeight) < 500 ? 'flow' : 'page'));
  /** Magnifying the paper (1 = the page fits the window), and the size of the music when it fills the screen. */
  private zooms = $state.raw<Record<ScoreViewStyle, number>>({
    page: readNumber('pageZoom', SCORE_ZOOM_MIN, SCORE_ZOOM_MAX.page, 1),
    flow: readNumber('zoom', SCORE_ZOOM_MIN, SCORE_ZOOM_MAX.flow, 1),
  });
  /** The page layout chosen last: scores without one of their own are laid out this way. */
  private lastPageLayout = $state.raw<PageLayout>(normalizePageLayout(readJson('pageLayout')));
  /** How many sheets of paper the score takes (0 when it is not shown as pages). */
  pageCount = $state(0);
  /** Voice names before the staves, on screen and in print. Phones start with letters. */
  partNames = $state<PartNameStyle>(readChoice('partNames', ['full', 'letters', 'none'] as const,
    typeof window !== 'undefined' && window.innerWidth < 640 ? 'letters' : 'full'));
  /** The note keys at the bottom; hidden gives the score more room. */
  pianoVisible = $state(readChoice('piano', ['shown', 'hidden'] as const, 'shown') === 'shown');
  /** Little staves on the input keys showing where each pitch is written. */
  keyHints = $state(readChoice('keyHints', ['on', 'off'] as const, 'on') === 'on');
  notice = $state<Notice | null>(null);
  private clip = $state.raw<Clip | null>(null);

  /** Sounds pitches the user just entered or selected (set by the app shell). */
  onAudition: (midis: number[]) => void = () => {};
  /** For the copy of the scores in a folder of the device (folder.svelte.ts). */
  onSaved: () => void = () => {};
  onDeleted: (sheet: Sheet) => void = () => {};
  onForgotten: (id: string) => void = () => {};

  /** Undo history, by score id. */
  private histories = $state.raw<Record<string, History<Snapshot>>>({});
  /** Scores deleted in the last days, latest first (read when the scores drawer opens). */
  deletedScores = $state.raw<DeletedScore[]>([]);
  /** The browser has promised not to clear the scores by itself; null while not known. */
  storageKept = $state<boolean | null>(null);
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private library: LibraryStore | undefined;
  private saveRun = 0;

  constructor(workspace: StoredWorkspace) {
    this.show(workspace);
  }

  private show(workspace: StoredWorkspace): void {
    this.sheets = workspace.sheets;
    this.currentSheetId = workspace.currentSheetId;
    this.lastSavedAt = workspace.updatedAt;
    this.cursor = initialCursor(this.currentSheet);
    this.histories = {};
  }

  private historyOf(id: string): History<Snapshot> {
    return this.histories[id] ?? createHistory(150);
  }

  private get history(): History<Snapshot> {
    return this.historyOf(this.currentSheet.id);
  }

  private setHistory(id: string, history: History<Snapshot>): void {
    this.histories = { ...this.histories, [id]: history };
  }

  /** Open this device's library (once, before the app is shown) and save into it from now on. */
  async open(library: LibraryStore): Promise<void> {
    const loaded = await library.load();
    this.library = library;
    this.show(loaded);
    this.sheetTimes = loaded.changed;
    // A score with music opens for reading; an empty one is there to be written.
    this.mode = sheetHasNotes(this.currentSheet) ? readChoice('mode', ['view', 'edit'] as const, 'view') : 'edit';
    // The voice practised last time, if this score has it (otherwise every part would be "the others").
    const practised = readChoice('practisedPart', ['all', ...CHOIR_VOICES], 'all');
    this.playbackFocus = focusTargets(this.currentSheet).some(target => target.focus === practised) ? practised : 'all';
    void this.keepStorage();
    void this.readDeleted(true);
    if (loaded.problem) {
      this.notify('Some scores could not be opened yet. They are safe on this device; trying again…', 'warn');
      this.lookAgain();
    }
  }

  private lookAgain(): void {
    setTimeout(() => { void this.refresh().then(read => { if (!read) this.lookAgain(); }); }, LOOK_AGAIN_MS);
  }

  /**
   * Catch up with what another open copy of the app saved (the installed app and a browser
   * tab share their scores). Returns whether the scores could be read.
   */
  async refresh(): Promise<boolean> {
    try {
      const news = await this.library?.refresh(() => this.sheets);
      if (!news) return true;
      const before = this.currentSheet;
      this.sheets = news.sheets;
      const times = { ...this.sheetTimes };
      for (const [id, time] of Object.entries(news.changed)) times[id] = Math.max(times[id] ?? 0, time);
      this.sheetTimes = times;
      if (!news.sheets.some(sheet => sheet.id === this.currentSheetId)) this.currentSheetId = news.sheets[0].id;
      if (this.currentSheet.id !== before.id) this.cursor = initialCursor(this.currentSheet);
      else if (this.currentSheet !== before) this.cursor = normalizeCursor(this.currentSheet, this.cursor);
      if (news.unsaved) this.scheduleSave();
      return true;
    } catch {
      return false;
    }
  }

  // ───────────────────────────── reads

  get currentSheet(): Sheet {
    return this.sheets.find(s => s.id === this.currentSheetId) ?? this.sheets[0];
  }

  /** How the open score sits on paper: its own layout, or the one chosen last. */
  get pageLayout(): PageLayout {
    const own = this.currentSheet.page;
    return own ? normalizePageLayout(own) : this.lastPageLayout;
  }

  /** Zoom of the view in use. */
  get scoreZoom(): number {
    return this.zooms[this.scoreView];
  }

  /** The parts of the open score hidden while reading. */
  get hiddenPartKeys(): string[] {
    const hidden = this.hiddenParts[this.currentSheet.id];
    if (!hidden?.length) return [];
    const present = new Set(scoreParts(this.currentSheet).map(partKey));
    return hidden.filter(key => present.has(key));
  }

  /** The verses (1-based) of the open score hidden while reading. */
  get hiddenVerseNumbers(): number[] {
    const hidden = this.hiddenVerses[this.currentSheet.id];
    if (!hidden?.length) return [];
    const count = verseCount(this.currentSheet);
    return hidden.filter(verse => verse <= count);
  }

  /** The score as it is drawn: while reading, without the hidden parts and verses. */
  get drawnSheet(): Sheet {
    if (this.mode !== 'view') return this.currentSheet;
    return sheetWithoutVerses(sheetWithoutParts(this.currentSheet, this.hiddenPartKeys), this.hiddenVerseNumbers);
  }

  /** Show or hide a verse while reading. */
  toggleVerseHidden(verse: number): void {
    const hidden = this.hiddenVerseNumbers;
    const next = hidden.includes(verse) ? hidden.filter(other => other !== verse) : [...hidden, verse];
    this.hiddenVerses = { ...this.hiddenVerses, [this.currentSheet.id]: next };
  }

  /** Only this verse stays on the page. */
  showOnlyVerse(verse: number): void {
    const all = Array.from({ length: verseCount(this.currentSheet) }, (_, index) => index + 1);
    this.hiddenVerses = { ...this.hiddenVerses, [this.currentSheet.id]: all.filter(other => other !== verse) };
  }

  /** Show or hide a part while reading. The last part on the page stays. */
  togglePartHidden(key: string): void {
    const hidden = this.hiddenPartKeys;
    const next = hidden.includes(key) ? hidden.filter(other => other !== key) : [...hidden, key];
    if (next.length >= scoreParts(this.currentSheet).length) return;
    this.hiddenParts = { ...this.hiddenParts, [this.currentSheet.id]: next };
  }

  /** Every part and verse back on the page. */
  showEverything(): void {
    this.hiddenParts = { ...this.hiddenParts, [this.currentSheet.id]: [] };
    this.hiddenVerses = { ...this.hiddenVerses, [this.currentSheet.id]: [] };
  }

  get entryState(): EntryState {
    return { sheet: this.currentSheet, cursor: this.cursor, palette: this.palette };
  }

  get canUndo(): boolean { return this.history.past.length > 0; }
  get canRedo(): boolean { return this.history.future.length > 0; }

  get activeStaffId(): string | null { return this.cursor.staffId; }
  get cursorMeasureIndex(): number { return this.cursor.measureIndex; }
  get selectedNoteId(): string | null { return this.cursor.selectedNoteId; }
  get lastInputNoteId(): string | null { return this.cursor.lastInputNoteId; }
  get measureSelected(): boolean { return this.cursor.measureSelected; }
  get selectedVoice(): 1 | 2 { return this.cursor.voice; }
  get selectedDuration() { return this.palette.duration; }
  get isDotted(): boolean { return this.palette.dotted; }
  get isTriplet(): boolean { return this.palette.triplet; }
  get chordMode(): boolean { return this.palette.chordMode; }

  get activeStaff() {
    const sheet = this.currentSheet;
    return sheet.staves.find(staff => staff.id === this.cursor.staffId) ?? sheet.staves[0] ?? null;
  }

  /** The block of bars that is selected. */
  get selectedBars(): BarBlock | null {
    return selectedBars(this.entryState);
  }

  /** The run of notes that is selected (two or more in one part). */
  get selectedRun(): SelectedPart | null {
    return selectedRun(this.entryState);
  }

  /** Everything marks and dynamics go on: the selection, or the note just entered. */
  get selectedParts(): SelectedPart[] {
    return selectedParts(this.entryState);
  }

  /** The bars that bar commands act on: the selected ones, or the one the cursor is in. */
  get barsInHand(): { from: number; to: number } {
    const index = this.cursor.measureIndex;
    return this.selectedBars ?? { from: index, to: index };
  }

  /** The note that palette changes apply to: the selection, or the note just entered. */
  get focusNoteId(): string | null {
    return focusNoteId(this.entryState);
  }

  /** Where the next note goes (also where the caret is drawn). */
  get insertionPoint(): InsertionPoint | null {
    return insertionPoint(this.entryState);
  }

  // ───────────────────────────── note entry

  /** Run a note-entry command (typing, piano, tapping, navigation, palette). */
  run(command: EntryCommand, options: { silent?: boolean } = {}): EntryResult {
    const result = applyEntry(this.entryState, command);
    this.setCurrentSheet(result.state.sheet);
    this.cursor = result.state.cursor;
    this.palette = result.state.palette;
    if (result.notice) this.notify(result.notice.text, result.notice.tone);
    if (result.audition.length && !options.silent) this.onAudition(result.audition);
    return result;
  }

  /** Turn "Select more" on or off. */
  setSelecting(on: boolean): void {
    this.selecting = on;
    if (on) this.toggleInputMode(false);
  }

  clearSelection(): void {
    this.selecting = false;
    this.run({ kind: 'clearSelection' });
  }

  setMarksOpen(open: boolean): void {
    this.marksOpen = open;
    if (open) this.lyricEditing = false;
  }

  toggleInputMode(on = !this.inputMode): void {
    this.inputMode = on;
    if (on) this.selecting = false;
    if (!on) this.hoveredMidi = null;
  }

  /** Switch between looking at the score and changing it. */
  setMode(mode: AppMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    writePref('mode', mode);
    if (mode === 'view') {
      this.selecting = false;
      this.marksOpen = false;
      this.inputMode = false;
      this.lyricEditing = false;
      this.hoveredMidi = null;
      this.cursor = normalizeCursor(this.currentSheet, { ...this.cursor, selectedNoteId: null, lastInputNoteId: null, measureSelected: false });
    }
  }

  // ───────────────────────────── notices

  notify(text: string, tone: Notice['tone'] = 'info'): void {
    this.notice = { id: Date.now(), text, tone };
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => { this.notice = null; }, 2600);
  }

  // ───────────────────────────── persistence & history

  /**
   * Save now (also flushes a pending debounced save): the journal at once, so nothing is
   * lost when the page closes this instant, then the score files.
   */
  saveNow(): boolean {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const library = this.library;
    if (!library) return true;
    let journalError = '';
    try {
      library.journal(this.sheets, this.currentSheetId, this.sheetTimes);
    } catch (error) {
      journalError = error instanceof Error ? error.message : 'Browser storage is unavailable';
    }
    const done = (error: string) => {
      this.storageError = error;
      this.storageStatus = error ? 'error' : 'saved';
      if (!error) {
        this.lastSavedAt = Date.now();
        this.onSaved();
      }
    };
    if (library.kind === 'browser') {
      done(journalError);
      return !journalError;
    }
    const run = ++this.saveRun;
    library.save(this.sheets, this.currentSheetId, this.sheetTimes).then(
      () => { if (run === this.saveRun) done(''); },
      // The journal still holds the changes when only the files could not be written.
      error => { if (run === this.saveRun) done(journalError && (error instanceof Error ? error.message : 'Could not save on this device')); },
    );
    return true;
  }

  /** Ask the browser not to clear the scores when the device runs low on space. */
  private async keepStorage(): Promise<void> {
    if (typeof navigator === 'undefined') return;
    this.storageKept = await navigator.storage?.persist?.().catch(() => false) ?? false;
  }

  private touch(...ids: string[]): void {
    const now = Date.now();
    this.sheetTimes = { ...this.sheetTimes, ...Object.fromEntries(ids.map(id => [id, now])) };
  }

  private scheduleSave(): void {
    this.storageStatus = 'saving';
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), SAVE_DELAY_MS);
  }

  private snapshot(): Snapshot {
    return { sheet: this.currentSheet, cursor: this.cursor, pageLayout: this.lastPageLayout };
  }

  /** Put new scores into the library. Not an undo step: only deleting takes a score away. */
  private addSheets(sheets: Sheet[]): void {
    this.sheets = [...this.sheets, ...sheets];
    this.touch(...sheets.map(sheet => sheet.id));
    this.scheduleSave();
  }

  private setCurrentSheet(next: Sheet): boolean {
    const current = this.currentSheet;
    if (next === current || JSON.stringify(next) === JSON.stringify(current)) return false;
    this.setHistory(current.id, record(this.history, this.snapshot()));
    this.sheets = this.sheets.map(sheet => sheet.id === current.id ? next : sheet);
    this.touch(current.id);
    this.scheduleSave();
    return true;
  }

  /** Apply an edit to the current sheet. `null` rejects it. Returns whether the score changed. */
  private edit(fn: (sheet: Sheet) => Sheet | null): boolean {
    const next = fn(this.currentSheet);
    if (!next) return false;
    const changed = this.setCurrentSheet(tidySpans(equalizeMeasureCounts(next)));
    this.cursor = normalizeCursor(this.currentSheet, this.cursor);
    return changed;
  }

  private moveCursor(patch: Partial<Cursor>): void {
    this.cursor = normalizeCursor(this.currentSheet, { ...this.cursor, ...patch });
  }

  /** Group the changes of a gesture (e.g. dragging a note) into one undo step. */
  beginGesture(): void {
    this.setHistory(this.currentSheet.id, beginGesture(this.history, this.snapshot()));
  }

  endGesture(): void {
    this.setHistory(this.currentSheet.id, endGesture(this.history));
  }

  undo(): void {
    const result = undo(this.history, this.snapshot());
    if (result) this.restore(result.history, result.restore);
  }

  redo(): void {
    const result = redo(this.history, this.snapshot());
    if (result) this.restore(result.history, result.restore);
  }

  private restore(history: History<Snapshot>, snapshot: Snapshot): void {
    const { id } = snapshot.sheet;
    this.setHistory(id, history);
    this.sheets = this.sheets.map(sheet => sheet.id === id ? snapshot.sheet : sheet);
    this.touch(id);
    this.cursor = normalizeCursor(this.currentSheet, snapshot.cursor);
    this.rememberPageLayout(snapshot.pageLayout);
    this.scheduleSave();
  }

  // ───────────────────────────── sheets

  selectSheet(id: string): void {
    if (!this.sheets.some(sheet => sheet.id === id)) return;
    this.currentSheetId = id;
    this.cursor = initialCursor(this.currentSheet);
    this.lyricEditing = false;
    this.selecting = false;
    if (!sheetHasNotes(this.currentSheet)) this.mode = 'edit';
    this.scheduleSave();
  }

  addSheet(title: string): void {
    const sheet = createNewSheet(title || 'Untitled');
    this.addSheets([sheet]);
    this.selectSheet(sheet.id);
    this.setMode('edit');
  }

  duplicateSheet(id: string): void {
    const source = this.sheets.find(sheet => sheet.id === id);
    if (!source) return;
    this.addSheets([copySheet(source)]);
  }

  /** Move a score to the recently deleted ones, where it stays for KEEP_DELETED_DAYS. */
  async deleteSheet(id: string): Promise<void> {
    const index = this.sheets.findIndex(sheet => sheet.id === id);
    const sheet = this.sheets[index];
    if (!sheet || this.sheets.length <= 1) return;
    const nextId = this.sheets[index === 0 ? 1 : index - 1].id;
    const removed = this.library?.remove(sheet);
    if (this.currentSheetId === id) this.selectSheet(nextId);
    this.sheets = this.sheets.filter(candidate => candidate.id !== id);
    this.scheduleSave();
    try {
      await removed;
      this.onDeleted(sheet);
    } catch {
      this.addSheets([sheet]);
      this.notify(`“${sheet.title}” could not be deleted just now`, 'warn');
    }
    await this.readDeleted();
  }

  /** Read the recently deleted scores; `tidy` also lets go of those deleted long ago, with their photos. */
  async readDeleted(tidy = false): Promise<void> {
    const entries = await this.library?.deleted().catch(() => []) ?? [];
    const until = Date.now() - KEEP_DELETED_DAYS * 24 * 60 * 60_000;
    this.deletedScores = entries.filter(entry => entry.deletedAt > until);
    if (tidy) for (const entry of entries) if (entry.deletedAt <= until) await this.forgetSheet(entry.sheet.id);
  }

  async restoreSheet(id: string): Promise<void> {
    const sheet = await this.library?.restore(id).catch(() => null);
    if (!sheet) {
      this.notify('This score could not be brought back just now', 'warn');
      return;
    }
    this.sheets = [...this.sheets.filter(candidate => candidate.id !== id), sheet];
    this.touch(id);
    this.scheduleSave();
    this.notify(`“${sheet.title}” is back in your scores`);
    await this.readDeleted();
  }

  /** Delete a recently deleted score for good, with its photos. */
  async forgetSheet(id: string): Promise<void> {
    await this.library?.forget(id).catch(() => {});
    this.deletedScores = this.deletedScores.filter(entry => entry.sheet.id !== id);
    this.onForgotten(id);
    if (this.sheets.some(sheet => sheet.id === id)) return; // it lives on: the photos are still its own
    await deleteTraceProject(id).catch(() => { /* nothing kept */ });
    await deleteReadingCheck(id);
  }

  renameSheet(id: string, title: string): void {
    const value = title.trim();
    if (!value) return;
    if (!this.sheets.some(sheet => sheet.id === id && sheet.title !== value)) return;
    this.sheets = this.sheets.map(sheet => sheet.id === id ? { ...sheet, title: value } : sheet);
    this.touch(id);
    this.scheduleSave();
  }

  /** Add a normalised score (from interchange.ts) under a fresh id and open it. */
  addImportedSheet(sheet: Sheet): Sheet {
    const imported = { ...sheet, id: genId() };
    this.addSheets([imported]);
    this.selectSheet(imported.id);
    this.saveNow(); // a score just read or received is on the device at once
    return imported;
  }

  /** The scores deleted lately; when they cannot be read, none (a score too many is better than one too few). */
  async deletedIds(): Promise<Set<string>> {
    return new Set((await this.library?.deleted().catch(() => []) ?? []).map(entry => entry.sheet.id));
  }

  /** Bring in scores only the user's folder has (after the browser's data was cleared, or from another device). */
  addFromFolder(found: Sheet[]): void {
    const here = new Set(this.sheets.map(sheet => sheet.id));
    const added = found.filter(sheet => !here.has(sheet.id));
    if (!added.length) return;
    this.addSheets(added);
    if (!sheetHasNotes(this.currentSheet)) {
      this.selectSheet(added[0].id);
      this.setMode('view');
    }
    this.saveNow();
    this.notify(`${countOf(added.length, 'score')} brought in from your folder`);
  }

  /** Bring in the scores of a backup file. Nothing here is replaced or removed. */
  addBackup(backup: Sheet[]): void {
    const { added, present } = mergeBackup(this.sheets, backup);
    if (added.length) {
      this.addSheets(added);
      this.saveNow();
    }
    this.notify([added.length ? `${countOf(added.length, 'score')} brought back` : '', present ? `${present} already here` : ''].filter(Boolean).join(', '));
  }

  exportSheet(id: string): string {
    return JSON.stringify(this.sheets.find(sheet => sheet.id === id), null, 2);
  }

  // ───────────────────────────── score properties

  /**
   * Another key, time signature or tempo from the bars in hand on (`only`: just for them);
   * `undefined` takes it back to what held before. The cursor stays at the first of them.
   */
  setBarChange<K extends ChangeKind>(kind: K, value: ChangeValues[K] | undefined, only = false): void {
    const { from, to } = this.barsInHand;
    const count = measureCount(this.currentSheet);
    if (!this.changeBars(kind, from, value, only ? to : undefined) || kind !== 'time') return;
    // The notes are in other bars now.
    const moved = locateNote(this.currentSheet, this.cursor.selectedNoteId);
    const end = this.cursor.barRangeEnd;
    this.moveCursor({
      measureIndex: from,
      ...(moved && moved.measureIndex !== from ? { selectedNoteId: null, rangeEndNoteId: null } : {}),
      ...(end ? { barRangeEnd: { ...end, measureIndex: Math.max(from, to + (only ? measureCount(this.currentSheet) - count : 0)) } } : {}),
    });
  }

  private changeBars<K extends ChangeKind>(kind: K, from: number, value: ChangeValues[K] | undefined, to?: number): boolean {
    const next = setBarChange(this.currentSheet, kind, from, value, to);
    if (!next) this.notify('Not possible here: a bar line would cut a triplet in two', 'warn');
    return !!next && this.edit(() => next);
  }

  setTimeSignature(ts: TimeSignature): void {
    this.changeBars('time', 0, ts);
    const location = locateNote(this.currentSheet, this.cursor.selectedNoteId);
    if (location) this.moveCursor({ measureIndex: location.measureIndex });
  }

  /** Make the first bar a pickup of `beats` quarter beats, or a full bar again with 0. */
  setPickup(beats: number): void {
    this.edit(sheet => changePickup(sheet, beats));
  }

  setKeySignature(keySignature: number): void {
    this.changeBars('key', 0, clampKey(keySignature));
  }

  setTempo(bpm: number): void {
    if (!Number.isFinite(bpm)) return;
    this.changeBars('tempo', 0, clampTempo(bpm));
  }

  setCredit(kind: 'composer' | 'lyricist', name: string): void {
    const value = cleanText(name);
    this.edit(sheet => {
      const { [kind]: _previous, ...rest } = sheet;
      return value ? { ...rest, [kind]: value } : rest;
    });
  }

  /** Move the whole score, its key signature with it. */
  transposeScore(semitones: number, key?: number): void {
    if (this.edit(sheet => transposeSheetToKey(sheet, semitones, key))) {
      this.notify(semitones ? `Transposed ${semitones > 0 ? 'up' : 'down'} ${countOf(Math.abs(semitones), 'semitone')}` : 'Written in the other key');
    }
  }

  /** Move the whole score into another key, the shorter way up or down. */
  transposeToKey(key: number): void {
    const target = clampKey(key);
    this.transposeScore(semitonesBetweenKeys(this.currentSheet.keySignature, target), target);
  }

  // ───────────────────────────── staves

  addStaff(choirVoice?: ChoirVoice, clef?: Clef): void {
    const sheet = this.currentSheet;
    const role = choirVoice ?? unusedRoles(sheet, CHOIR_VOICES)[0];
    const staff = createEmptyStaff(clef ?? (role ? choirVoiceClef(role) : 'treble'), role);
    const activeIndex = sheet.staves.findIndex(candidate => candidate.id === this.cursor.staffId);
    this.edit(current => insertStaff(current, staff, activeIndex));
    this.moveCursor({ staffId: staff.id, selectedNoteId: null, lastInputNoteId: null, measureSelected: false, voice: 1 });
  }

  removeStaff(staffId: string): void {
    if (this.currentSheet.staves.length <= 1) {
      this.notify('A score needs at least one staff', 'warn');
      return;
    }
    this.edit(sheet => ({ ...sheet, staves: sheet.staves.filter(staff => staff.id !== staffId) }));
    if (typeof this.playbackFocus === 'object' && this.playbackFocus.staffId === staffId) this.playbackFocus = 'all';
  }

  moveStaff(staffId: string, direction: -1 | 1): void {
    this.edit(sheet => moveStaff(sheet, staffId, direction));
  }

  updateStaff(staffId: string, patch: StaffPatch): void {
    this.edit(sheet => patchStaff(sheet, staffId, patch));
  }

  mergeWithNextAsVoices(staffId: string): void {
    const sheet = this.currentSheet;
    const index = sheet.staves.findIndex(staff => staff.id === staffId);
    const next = sheet.staves[index + 1];
    if (!next) return;
    const changed = this.edit(current => {
      const merged = mergeStavesAsVoices(current, staffId, next.id);
      return merged === current ? null : merged;
    });
    if (!changed) {
      this.notify('Only staves without a second voice can be merged', 'warn');
      return;
    }
    this.moveCursor({ staffId, selectedNoteId: null });
    if (typeof this.playbackFocus === 'object' && this.playbackFocus.staffId === next.id) this.playbackFocus = { staffId };
  }

  /** Put alto, tenor and bass parts under the soprano (written by the harmoniser or an assistant). One undo step. */
  writeLowerParts(parts: Pick<Harmony, 'alto' | 'tenor' | 'bass'>, notice: string): boolean {
    const changed = this.edit(sheet => withLowerParts(sheet, parts));
    if (changed) this.notify(notice);
    return changed;
  }

  /**
   * Try written lower parts on a copy of the score, "<title> (harmonised)", and open it. The
   * score itself stays as it is, to compare with. Returns the copy's id.
   */
  writeLowerPartsOnCopy(parts: Pick<Harmony, 'alto' | 'tenor' | 'bass'>, notice: string): string {
    const original = this.currentSheet;
    const copy = { ...copySheet(original), title: `${original.title} (harmonised)` };
    const next = tidySpans(equalizeMeasureCounts(withLowerParts(copy, parts)));
    this.addSheets([next]);
    this.selectSheet(next.id);
    this.notify(notice);
    return next.id;
  }

  /** Soprano + Alto on one staff, Tenor + Bass on another (see choirOnTwoStaves). */
  choirOnTwoStaves(): void {
    const changed = this.edit(sheet => choirOnTwoStaves(sheet));
    if (!changed) {
      this.notify('Needs four staves: Soprano, Alto, Tenor, Bass, one part each', 'warn');
      return;
    }
    this.moveCursor({ staffId: this.currentSheet.staves[0].id, selectedNoteId: null, voice: 1 });
    this.playbackFocus = 'all';
  }

  /** Print the words once for everyone (between the staves, or also at the bottom), or per part. */
  setSharedLyrics(value: SharedLyrics | null): void {
    this.edit(sheet => {
      if ((sheet.sharedLyrics ?? null) === value) return null;
      const { sharedLyrics: _previous, ...rest } = sheet;
      return value ? { ...rest, sharedLyrics: value } : rest;
    });
  }

  /** Change how the score sits on paper: on screen, in the PDF and in print alike. Kept with the score, and remembered for scores without a layout. */
  setPageLayout(patch: Partial<PageLayout>): void {
    const page = normalizePageLayout({ ...this.pageLayout, ...patch });
    this.edit(sheet => ({ ...sheet, page }));
    this.rememberPageLayout(page);
  }

  private rememberPageLayout(layout: PageLayout): void {
    if (layout === this.lastPageLayout) return;
    this.lastPageLayout = layout;
    writePref('pageLayout', JSON.stringify(layout));
  }

  splitVoices(staffId: string): void {
    const changed = this.edit(sheet => splitStaffVoices(sheet, staffId)?.sheet ?? null);
    if (changed) this.moveCursor({ selectedNoteId: null, lastInputNoteId: null, voice: 1 });
  }

  // ───────────────────────────── measures

  insertMeasureAt(index: number): void {
    this.edit(sheet => insertMeasure(sheet, index));
    this.moveCursor({ measureIndex: index, selectedNoteId: null, lastInputNoteId: null });
  }

  /** Put the cursor in a bar and show it as selected (e.g. while comparing with the photo). */
  goToMeasure(index: number): void {
    this.moveCursor({ measureIndex: index, selectedNoteId: null, lastInputNoteId: null, measureSelected: true });
  }

  appendMeasure(): void {
    const count = measureCount(this.currentSheet);
    this.insertMeasureAt(count);
    this.notify(`Added ${barsLabel(this.currentSheet, count)}`);
  }

  /** Delete the bars in hand from every staff. */
  deleteBars(): void {
    const { from: index, to } = this.barsInHand;
    this.edit(sheet => deleteMeasures(sheet, index, to - index + 1));
    this.selecting = false;
    this.moveCursor({ measureIndex: index, selectedNoteId: null, lastInputNoteId: null, measureSelected: false });
  }

  /** A repeat sign at the start or the end of the bars in hand. */
  toggleRepeat(kind: 'start' | 'end'): void {
    const { from, to } = this.barsInHand;
    const bars = this.currentSheet.staves[0]?.measures ?? [];
    if (kind === 'start') this.edit(sheet => setBarSigns(sheet, from, { repeatStart: !bars[from]?.repeatStart }));
    else this.edit(sheet => setBarSigns(sheet, to, { repeatEnd: !bars[to]?.repeatEnd }));
  }

  /** The bars in hand under the bracket of the 1st or 2nd ending. */
  toggleEnding(ending: number): void {
    const { from, to } = this.barsInHand;
    this.edit(sheet => toggleEnding(sheet, from, to, ending));
  }

  toggleDoubleBar(): void {
    const { to } = this.barsInHand;
    const on = !!this.currentSheet.staves[0]?.measures[to]?.doubleBar;
    this.edit(sheet => setBarSigns(sheet, to, { doubleBar: !on }));
  }

  // ───────────────────────────── copy & paste

  /** Copy the selected notes or bars (or the bar of the cursor); the text is for the system's clipboard. */
  copy(): string | null {
    const run = this.selectedRun;
    const single = this.cursor.selectedNoteId ? this.selectedParts[0] : null;
    const notes = (run ?? single)?.groups.flat();
    if (notes) {
      // In one key, also when they go over a change of key.
      const key = keyOfNote(this.currentSheet, notes[0].id);
      this.clip = { kind: 'notes', notes: tidyNotes(notes).map(note => noteInKey(note, keyOfNote(this.currentSheet, note.id), key)), key };
      this.notify(`Copied ${countOf((run ?? single)!.groups.length, 'note')}`);
    } else {
      const staff = this.currentSheet.staves.findIndex(candidate => candidate.id === this.activeStaff?.id);
      if (staff < 0) return null;
      const index = this.cursor.measureIndex;
      const block = this.selectedBars ?? { from: index, to: index, topStaff: staff, bottomStaff: staff };
      const staves = this.currentSheet.staves.slice(block.topStaff, block.bottomStaff + 1).map(row => copiedBars(row.measures.slice(block.from, block.to + 1)));
      this.clip = { kind: 'bars', staves, keys: staves[0].map((_, at) => keyAt(this.currentSheet, block.from + at)) };
      this.notify(`Copied ${barsLabel(this.currentSheet, block.from, block.to)}${staves.length > 1 ? ` of ${staves.length} staves` : ''}`);
    }
    // The next tap chooses where to paste.
    this.selecting = false;
    // `measures` is what versions before blocks could be copied read.
    const clip = this.clip!;
    return JSON.stringify({ kind: SEGMENT_CLIPBOARD_KIND, version: 3, ...(clip.kind === 'bars' ? { measures: clip.staves[0], staves: clip.staves, keys: clip.keys } : { notes: clip.notes, key: clip.key }) });
  }

  async copyToClipboard(): Promise<boolean> {
    const text = this.copy();
    if (!text) return false;
    try {
      await navigator.clipboard?.writeText(text);
    } catch { /* the in-app clipboard still works */ }
    return true;
  }

  async cutToClipboard(): Promise<void> {
    if (!this.cursor.selectedNoteId && !this.selectedBars) return;
    // Taken away at once, not after the system's clipboard has answered.
    const copied = this.copyToClipboard();
    this.run({ kind: 'delete', whole: true });
    await copied;
  }

  async pasteFromClipboard(): Promise<boolean> {
    try {
      const text = await navigator.clipboard?.readText();
      if (text && this.readClip(text)) return this.paste();
    } catch { /* fall back to the in-app clipboard */ }
    return this.paste();
  }

  /** Take over music copied in another window; false when the text is something else. */
  private readClip(text: string): boolean {
    try {
      const payload = JSON.parse(text) as { kind?: string; measures?: unknown; staves?: unknown; notes?: unknown; keys?: unknown; key?: unknown };
      const keyFrom = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? clampKey(value) : undefined);
      if (payload.kind !== SEGMENT_CLIPBOARD_KIND) return false;
      const read = (rows: unknown[]) => normalizeSheet({ staves: rows.map(measures => ({ measures })) }).staves.map(staff => staff.measures);
      if (Array.isArray(payload.notes)) {
        const [[bar]] = read([[{ notes: payload.notes }]]);
        if (!bar.notes.length) return false;
        this.clip = { kind: 'notes', notes: bar.notes, key: keyFrom(payload.key) };
        return true;
      }
      const rows = Array.isArray(payload.staves) ? payload.staves : Array.isArray(payload.measures) ? [payload.measures] : [];
      if (!rows.length || !rows.every(Array.isArray)) return false;
      const staves = read(rows);
      const keys = (Array.isArray(payload.keys) ? payload.keys : []).map(keyFrom).filter(key => key !== undefined);
      this.clip = { kind: 'bars', staves, keys: keys.length === staves[0].length ? keys : undefined };
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Paste: bars over those from the cursor on, a block staff by staff downwards; notes
   * after the selected note, moving on what follows.
   */
  paste(): boolean {
    const clip = this.clip;
    if (!clip) {
      this.notify('Copy some notes or bars first', 'warn');
      return false;
    }
    this.selecting = false;
    if (clip.kind === 'notes') {
      const before = this.currentSheet;
      const { notice } = this.run({ kind: 'pasteNotes', notes: clip.notes, key: clip.key }, { silent: true });
      const changed = this.currentSheet !== before;
      if (changed && !notice) this.notify(`Pasted ${countOf(clip.notes.filter(note => !note.chord).length, 'note')}`);
      return changed;
    }
    const block = this.selectedBars;
    const top = block?.topStaff ?? this.currentSheet.staves.findIndex(staff => staff.id === this.activeStaff?.id);
    const index = block?.from ?? this.cursor.measureIndex;
    const targets = this.currentSheet.staves.slice(Math.max(0, top), Math.max(0, top) + clip.staves.length);
    // Bars from another time signature are divided into the bars that are here.
    const fitted = fitBars(this.currentSheet, index, clip.staves, clip.keys, bar => measureCapacity(this.currentSheet, bar));
    if (!fitted) {
      this.notify('Does not fit here: a bar line would cut a triplet in two', 'warn');
      return false;
    }
    const changed = this.edit(sheet => targets.reduce((current, staff, row) => pasteMeasures(current, staff.id, index, fitted.rows[row], fitted.keys), sheet));
    if (changed) {
      this.moveCursor({ selectedNoteId: null });
      const left = clip.staves.length - targets.length;
      if (left > 0) this.notify(`${countOf(left, 'copied staff').replace('staffs', 'staves')} did not fit below`, 'warn');
      else this.notify(`Pasted into ${barsLabel(this.currentSheet, index)}`);
    }
    return changed;
  }

  // ───────────────────────────── lyrics

  /**
   * Set a part's words in the current verse from plain text ("Csen-des éj"). Returns how
   * many syllables found no note.
   */
  setVerseText(staffId: string, voice: Voice, text: string): number {
    let extra = 0;
    const verse = this.lyricVerse;
    this.edit(sheet => {
      const result = setPartVerse(sheet, staffId, voice, verse, text);
      extra = result.extra;
      return result.sheet;
    });
    return extra;
  }

  /** Give every other part the same words in the current verse. */
  copyVerseToAllParts(staffId: string, voice: Voice, text: string): void {
    const verse = this.lyricVerse;
    this.edit(sheet => scoreParts(sheet)
      .filter(part => part.staffId !== staffId || part.voice !== voice)
      .reduce((current, part) => setPartVerse(current, part.staffId, part.voice, verse, text).sheet, sheet));
    this.notify('The same words are now under every part');
  }

  /** The next note of the part that takes a syllable (skipping rests and tied-over notes). */
  nextLyricTarget(noteId: string, direction: 1 | -1 = 1): string | null {
    return nextSyllableNote(this.currentSheet, noteId, direction);
  }

  startLyrics(): void {
    let target = this.focusNoteId;
    if (!target) {
      const first = this.activeStaff?.measures
        .flatMap(measure => voiceNotes(measure, this.cursor.voice))
        .find(note => !note.isRest && !note.chord);
      target = first?.id ?? null;
    }
    if (!target) {
      this.notify('Enter some notes first, then add lyrics', 'warn');
      return;
    }
    if (locateNote(this.currentSheet, target)?.note.isRest) target = this.nextLyricTarget(target) ?? target;
    const location = locateNote(this.currentSheet, target);
    const root = location ? groupOf(location.measure, target)[0]?.id ?? target : target;
    this.run({ kind: 'select', noteId: root }, { silent: true });
    this.marksOpen = false;
    this.selecting = false;
    this.lyricEditing = true;
  }

  // ───────────────────────────── preferences & playback

  /** Magnify the view. Never changes the printed page (see setPageLayout for that). */
  setScoreZoom(zoom: number): void {
    const value = Math.max(SCORE_ZOOM_MIN, Math.min(SCORE_ZOOM_MAX[this.scoreView], Math.round(zoom * 20) / 20));
    this.zooms = { ...this.zooms, [this.scoreView]: value };
    writePref(this.scoreView === 'page' ? 'pageZoom' : 'zoom', value);
  }

  setScoreView(view: ScoreViewStyle): void {
    this.scoreView = view;
    writePref('scoreView', view);
  }

  setPartNames(style: PartNameStyle): void {
    this.partNames = style;
    writePref('partNames', style);
  }

  setPianoVisible(visible: boolean): void {
    this.pianoVisible = visible;
    writePref('piano', visible ? 'shown' : 'hidden');
  }

  setKeyHints(on: boolean): void {
    this.keyHints = on;
    writePref('keyHints', on ? 'on' : 'off');
  }

  setOthersLevel(level: OthersLevel): void {
    this.othersLevel = level;
    writePref('others', level);
  }

  setPlaybackFocus(focus: PlaybackFocus): void {
    this.playbackFocus = focus;
    // A staff without a choir role means nothing in another score: only roles are remembered.
    writePref('practisedPart', typeof focus === 'object' ? 'all' : focus);
  }

  setTempoFactor(factor: number): void {
    if (!Number.isFinite(factor)) return;
    this.tempoFactor = Math.max(PRACTICE_SPEED_MIN, Math.min(PRACTICE_SPEED_MAX, factor));
    writePref('practiceSpeed', this.tempoFactor);
  }

  setLoopPlayback(on: boolean): void {
    this.loopPlayback = on;
    writePref('loop', on ? 'on' : 'off');
  }

  setMetronome(on: boolean): void {
    this.metronome = on;
    writePref('metronome', on ? 'on' : 'off');
  }

  /** Playback progress, written by the playback scheduler. */
  showPlayback(state: { playing: boolean; noteIds?: string[]; measureIndex?: number | null }): void {
    this.isPlaying = state.playing;
    this.playingNoteIds = state.playing ? state.noteIds ?? this.playingNoteIds : [];
    this.playingMeasureIndex = state.playing ? state.measureIndex ?? this.playingMeasureIndex : null;
  }

  // ───────────────────────────── reading a score from pictures

  /** The "read from a photo" dialog, and pictures handed to it (shared from another app). */
  readerOpen = $state(false);
  readerFiles = $state.raw<File[]>([]);

  openReader(files: File[] = []): void {
    this.readerFiles = files;
    this.readerOpen = true;
    this.sidebarOpen = false;
  }

  closeReader(): void {
    this.readerOpen = false;
    this.readerFiles = [];
  }

  /** The "New score from a hum or a recording" dialog. */
  melodyOpen = $state(false);

  openMelody(): void {
    this.melodyOpen = true;
    this.sidebarOpen = false;
  }

  closeMelody(): void {
    this.melodyOpen = false;
  }

  // ───────────────────────────── reference tracing

  openTrace(): void {
    this.setMode('edit');
    this.traceOpen = true;
  }
  closeTraceImage(): void { this.traceOpen = false; }

  /** Replace whole parts (e.g. from the picture tracer). Returns how many staves changed. */
  replaceStaffVoices(updates: StaffVoiceUpdate[]): number {
    let staves = 0;
    this.edit(sheet => {
      const result = replaceStaffVoices(sheet, updates);
      staves = result.staves;
      return result.sheet;
    });
    const first = updates[0];
    if (first && staves) {
      this.cursor = normalizeCursor(this.currentSheet, { ...initialCursor(this.currentSheet), staffId: first.staffId });
      this.lyricEditing = false;
    }
    return staves;
  }
}

export const app = new AppState(normalizeWorkspace(null));
