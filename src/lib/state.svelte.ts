/**
 * App state: the reactive adapter around the pure modules.
 *
 * Score edits and note entry are decided by `entry.ts` / `editor.ts`; undo by
 * `history.ts`. This class holds the results in runes, persists the workspace
 * (debounced) and performs side effects (notices, auditioning pitches).
 * Sheets, cursor and palette are immutable values: replace them, never mutate.
 */
import { readChoice, readJson, readNumber, writePref } from '$lib/prefs';
import { clampKey, clampTempo } from '$lib/score';
import type { PartNameStyle } from '$lib/musicxml';
import { normalizePageLayout, type PageLayout } from '$lib/page-layout';
import { nextSyllableNote, setPartVerse } from '$lib/lyrics';
import {
  type Sheet, type Measure, type Clef, type ChoirVoice, type SharedLyrics,
  createNewSheet, sheetWithoutVerses, verseCount, createEmptyStaff, genId, choirVoiceClef, CHOIR_VOICES,
  type TimeSignature,
} from '$lib/music';
import {
  cloneMeasureContent, deleteMeasure, equalizeMeasureCounts, groupOf, insertMeasure, locateNote, measureCount,
  choirOnTwoStaves, mergeStavesAsVoices, pasteMeasures, replaceStaffVoices, splitStaffVoices, transposeSheet,
  voiceNotes, type StaffVoiceUpdate, changePickup, changeTimeSignature, copySheet, insertStaff, moveStaff, patchStaff, type StaffPatch,
} from '$lib/editor';
import {
  DEFAULT_PALETTE, applyEntry, focusNoteId, initialCursor, insertionPoint, normalizeCursor,
  type Cursor, type EntryCommand, type EntryResult, type EntryState, type InsertionPoint, type Palette,
} from '$lib/entry';
import { beginGesture, createHistory, endGesture, record, redo, undo, type History } from '$lib/history';
import { focusTargets, partKey, scoreParts, sheetWithoutParts, unusedRoles, type OthersLevel, type PlaybackFocus, type Voice } from '$lib/parts';
import { normalizeSheet } from '$lib/score';
import { normalizeWorkspace, type StoredWorkspace } from '$lib/workspace-storage';
import type { LibraryStore } from '$lib/library-storage';
import { deleteTraceProject } from '$lib/trace-storage';
import { deleteReadingCheck } from '$lib/reading-check.svelte';

export type { PlaybackFocus, OthersLevel };

const SEGMENT_CLIPBOARD_KIND = 'hangvilla.segment';

const SAVE_DELAY_MS = 400;

type Snapshot = { sheets: Sheet[]; currentSheetId: string; cursor: Cursor; pageLayout: PageLayout };

export interface Notice {
  id: number;
  text: string;
  tone: 'info' | 'warn';
}

export type AppMode = 'view' | 'edit';

function sheetHasNotes(sheet: Sheet): boolean {
  return sheet.staves.some(staff => staff.measures.some(measure => measure.notes.some(note => !note.isRest)));
}

/** The score as sheets of paper (exactly what is printed), or filling the width of the screen. */
export type ScoreViewStyle = 'page' | 'flow';

export const SCORE_ZOOM_MIN = 0.5;
/** Paper can be magnified more: on a phone a whole page width is small. */
export const SCORE_ZOOM_MAX: Record<ScoreViewStyle, number> = { page: 4, flow: 2 };

/** Practice speed, relative to the score's tempo. */
export const PRACTICE_SPEED_MIN = 0.4;
export const PRACTICE_SPEED_MAX = 1.5;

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
  cursor = $state.raw<Cursor>({ staffId: null, measureIndex: 0, voice: 1, selectedNoteId: null, lastInputNoteId: null, measureSelected: false });
  /** Duration, dot, triplet and chord mode for the next note. */
  palette = $state.raw<Palette>({ ...DEFAULT_PALETTE });
  /** Tap on the staff to place notes (MuseScore "note input" mode). */
  inputMode = $state(false);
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
  /** The page layout panel. */
  pageSettingsOpen = $state(false);
  scoreView = $state<ScoreViewStyle>(readChoice('scoreView', ['page', 'flow'] as const, 'page'));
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
  segmentClipboard = $state.raw<Measure[] | null>(null);

  /** Sounds pitches the user just entered or selected (set by the app shell). */
  onAudition: (midis: number[]) => void = () => {};

  private history = $state.raw<History<Snapshot>>(createHistory(150));
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private library: LibraryStore | undefined;
  private saveRun = 0;
  private askedToPersist = false;

  constructor(workspace: StoredWorkspace) {
    this.show(workspace);
  }

  private show(workspace: StoredWorkspace): void {
    this.sheets = workspace.sheets;
    this.currentSheetId = workspace.currentSheetId;
    this.lastSavedAt = workspace.updatedAt;
    this.cursor = initialCursor(this.currentSheet);
    this.history = createHistory(150);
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

  toggleInputMode(on = !this.inputMode): void {
    this.inputMode = on;
    if (!on) this.hoveredMidi = null;
  }

  /** Switch between looking at the score and changing it. */
  setMode(mode: AppMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    writePref('mode', mode);
    if (mode === 'view') {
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
      library.journal(this.sheets, this.currentSheetId);
    } catch (error) {
      journalError = error instanceof Error ? error.message : 'Browser storage is unavailable';
    }
    const done = (error: string) => {
      this.storageError = error;
      this.storageStatus = error ? 'error' : 'saved';
      if (!error) this.lastSavedAt = Date.now();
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
    this.keepStorage();
    return true;
  }

  /** Ask the browser (once) not to clear the scores when the device runs low on space. */
  private keepStorage(): void {
    if (this.askedToPersist || typeof navigator === 'undefined') return;
    this.askedToPersist = true;
    void navigator.storage?.persist?.().catch(() => false);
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
    return { sheets: this.sheets, currentSheetId: this.currentSheetId, cursor: this.cursor, pageLayout: this.lastPageLayout };
  }

  /** Replace all sheets; records one undo step when anything changed. */
  private setSheets(next: Sheet[]): boolean {
    if (next.length === this.sheets.length && next.every((sheet, index) => sheet === this.sheets[index])) return false;
    if (JSON.stringify(next) === JSON.stringify(this.sheets)) return false;
    this.history = record(this.history, this.snapshot());
    const before = new Map(this.sheets.map(sheet => [sheet.id, sheet]));
    this.sheets = next;
    this.touch(...next.filter(sheet => before.get(sheet.id) !== sheet).map(sheet => sheet.id));
    this.scheduleSave();
    return true;
  }

  private setCurrentSheet(next: Sheet): boolean {
    const current = this.currentSheet;
    if (next === current || JSON.stringify(next) === JSON.stringify(current)) return false;
    this.history = record(this.history, this.snapshot());
    this.sheets = this.sheets.map(sheet => sheet.id === current.id ? next : sheet);
    this.touch(current.id);
    this.scheduleSave();
    return true;
  }

  /** Apply an edit to the current sheet. `null` rejects it. Returns whether the score changed. */
  private edit(fn: (sheet: Sheet) => Sheet | null): boolean {
    const next = fn(this.currentSheet);
    if (!next) return false;
    const changed = this.setCurrentSheet(equalizeMeasureCounts(next));
    this.cursor = normalizeCursor(this.currentSheet, this.cursor);
    return changed;
  }

  private moveCursor(patch: Partial<Cursor>): void {
    this.cursor = normalizeCursor(this.currentSheet, { ...this.cursor, ...patch });
  }

  /** Group the changes of a gesture (e.g. dragging a note) into one undo step. */
  beginGesture(): void {
    this.history = beginGesture(this.history, this.snapshot());
  }

  endGesture(): void {
    this.history = endGesture(this.history);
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
    this.history = history;
    const before = new Map(this.sheets.map(sheet => [sheet.id, sheet]));
    this.touch(...snapshot.sheets.filter(sheet => before.get(sheet.id) !== sheet).map(sheet => sheet.id));
    this.sheets = snapshot.sheets;
    this.currentSheetId = snapshot.currentSheetId;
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
    if (!sheetHasNotes(this.currentSheet)) this.mode = 'edit';
    this.scheduleSave();
  }

  addSheet(title: string): void {
    const sheet = createNewSheet(title || 'Untitled');
    this.setSheets([...this.sheets, sheet]);
    this.selectSheet(sheet.id);
    this.setMode('edit');
  }

  duplicateSheet(id: string): void {
    const source = this.sheets.find(sheet => sheet.id === id);
    if (!source) return;
    this.setSheets([...this.sheets, copySheet(source)]);
  }

  deleteSheet(id: string): void {
    if (this.sheets.length <= 1) return;
    const index = this.sheets.findIndex(sheet => sheet.id === id);
    const nextId = this.sheets[index === 0 ? 1 : index - 1]?.id ?? this.sheets[0].id;
    this.setSheets(this.sheets.filter(sheet => sheet.id !== id));
    if (this.currentSheetId === id) this.selectSheet(nextId);
    void deleteTraceProject(id).catch(() => { /* score deletion must still succeed without browser storage */ });
    void deleteReadingCheck(id);
  }

  renameSheet(id: string, title: string): void {
    const value = title.trim();
    if (!value) return;
    this.setSheets(this.sheets.map(sheet => sheet.id === id ? { ...sheet, title: value } : sheet));
  }

  /** Add a normalised score (from interchange.ts) under a fresh id and open it. */
  addImportedSheet(sheet: Sheet): Sheet {
    const imported = { ...sheet, id: genId() };
    this.setSheets([...this.sheets, imported]);
    this.selectSheet(imported.id);
    return imported;
  }

  exportSheet(id: string): string {
    return JSON.stringify(this.sheets.find(sheet => sheet.id === id), null, 2);
  }

  // ───────────────────────────── score properties

  setTimeSignature(ts: TimeSignature): void {
    this.edit(sheet => changeTimeSignature(sheet, ts));
    const location = locateNote(this.currentSheet, this.cursor.selectedNoteId);
    if (location) this.moveCursor({ measureIndex: location.measureIndex });
  }

  /** Make the first bar a pickup of `beats` quarter beats, or a full bar again with 0. */
  setPickup(beats: number): void {
    this.edit(sheet => changePickup(sheet, beats));
  }

  setKeySignature(keySignature: number): void {
    this.edit(sheet => ({ ...sheet, keySignature: clampKey(keySignature) }));
  }

  setTempo(bpm: number): void {
    if (!Number.isFinite(bpm)) return;
    const tempo = clampTempo(bpm);
    this.edit(sheet => ({ ...sheet, tempo }));
  }

  transposeScore(semitones: number): void {
    if (this.edit(sheet => transposeSheet(sheet, semitones))) {
      this.notify(`Transposed ${semitones > 0 ? 'up' : 'down'} ${Math.abs(semitones)} semitone${Math.abs(semitones) === 1 ? '' : 's'}`);
    }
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
    this.notify(`Measure ${count + 1} added`);
  }

  deleteMeasureAt(index: number): void {
    this.edit(sheet => deleteMeasure(sheet, index));
    this.moveCursor({ measureIndex: index, selectedNoteId: null, lastInputNoteId: null, measureSelected: false });
  }

  toggleRepeat(kind: 'start' | 'end', index = this.cursor.measureIndex): void {
    this.edit(sheet => {
      const current = sheet.staves[0]?.measures[index];
      if (!current) return sheet;
      const value = kind === 'start' ? !current.repeatStart : !current.repeatEnd;
      return {
        ...sheet,
        staves: sheet.staves.map(staff => ({
          ...staff,
          measures: staff.measures.map((measure, measureIndex) => {
            if (measureIndex !== index) return measure;
            const next = { ...measure };
            if (kind === 'start') { if (value) next.repeatStart = true; else delete next.repeatStart; }
            else { if (value) next.repeatEnd = true; else delete next.repeatEnd; }
            return next;
          }),
        })),
      };
    });
  }

  copyMeasure(): string | null {
    const measure = this.activeStaff?.measures[this.cursor.measureIndex];
    if (!measure) return null;
    this.segmentClipboard = [cloneMeasureContent(measure)];
    this.notify(`Copied measure ${this.cursor.measureIndex + 1}`);
    return JSON.stringify({ kind: SEGMENT_CLIPBOARD_KIND, version: 2, measures: this.segmentClipboard });
  }

  async copyMeasureToClipboard(): Promise<boolean> {
    const text = this.copyMeasure();
    if (!text) return false;
    try {
      await navigator.clipboard?.writeText(text);
    } catch { /* the in-app clipboard still works */ }
    return true;
  }

  async pasteMeasureFromClipboard(): Promise<boolean> {
    try {
      const text = await navigator.clipboard?.readText();
      if (text && this.pasteMeasureText(text)) return true;
    } catch { /* fall back to the in-app clipboard */ }
    return this.pasteMeasure();
  }

  pasteMeasureText(text: string): boolean {
    try {
      const payload = JSON.parse(text) as { kind?: string; measures?: unknown };
      if (payload.kind !== SEGMENT_CLIPBOARD_KIND || !Array.isArray(payload.measures)) return false;
      this.segmentClipboard = normalizeSheet({ staves: [{ measures: payload.measures }] }).staves[0].measures;
      return this.pasteMeasure();
    } catch {
      return false;
    }
  }

  pasteMeasure(): boolean {
    const staff = this.activeStaff;
    if (!staff || !this.segmentClipboard?.length) return false;
    const content = this.segmentClipboard;
    const index = this.cursor.measureIndex;
    const changed = this.edit(sheet => pasteMeasures(sheet, staff.id, index, content));
    if (changed) {
      this.moveCursor({ selectedNoteId: null });
      this.notify(`Pasted into measure ${index + 1}`);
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
