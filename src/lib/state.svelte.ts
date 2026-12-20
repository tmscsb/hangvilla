/**
 * App state: the reactive adapter around the pure modules.
 *
 * Score edits and note entry are decided by `entry.ts` / `editor.ts`; undo by
 * `history.ts`. This class holds the results in runes, persists the workspace
 * (debounced) and performs side effects (notices, auditioning pitches).
 * Sheets, cursor and palette are immutable values: replace them, never mutate.
 */
import type { PartNameStyle } from '$lib/musicxml';
import {
  type Sheet, type Measure, type Clef, type ChoirVoice, type SharedLyrics,
  createNewSheet, createEmptyStaff, genId, choirVoiceClef, CHOIR_VOICES, measureCapacity,
} from '$lib/music';
import {
  cloneMeasureContent, deleteMeasure, equalizeMeasureCounts, groupOf, insertMeasure, locateNote, measureCount,
  choirOnTwoStaves, mergeStavesAsVoices, neighborGroup, pasteMeasures, pushReflow, reflowMeasuresForTimeSignature, replaceStaffVoices, setLyric, splitStaffVoices, transposeSheet,
  voiceNotes, type StaffVoiceUpdate,
} from '$lib/editor';
import {
  DEFAULT_PALETTE, applyEntry, focusNoteId, initialCursor, insertionPoint, normalizeCursor,
  type Cursor, type EntryCommand, type EntryResult, type EntryState, type InsertionPoint, type Palette,
} from '$lib/entry';
import { beginGesture, createHistory, endGesture, record, redo, undo, type History } from '$lib/history';
import { unusedRoles, type OthersLevel, type PlaybackFocus } from '$lib/parts';
import { loadWorkspace, normalizeSheet, saveWorkspace, type StoredWorkspace, type WorkspaceStorage } from '$lib/workspace-storage';
import { deleteTraceProject } from '$lib/trace-storage';

export type { PlaybackFocus, OthersLevel };

const SEGMENT_CLIPBOARD_KIND = 'hangvilla.segment';

function withoutPickup(sheet: Sheet): Sheet {
  const { pickup: _pickup, ...rest } = sheet;
  return rest;
}
const SAVE_DELAY_MS = 400;

type Snapshot = { sheets: Sheet[]; currentSheetId: string; cursor: Cursor };

export interface Notice {
  id: number;
  text: string;
  tone: 'info' | 'warn';
}

function readPref<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  if (typeof localStorage === 'undefined') return fallback;
  const value = localStorage.getItem(key) as T | null;
  return value && allowed.includes(value) ? value : fallback;
}

function writePref(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
  } catch { /* preferences are optional */ }
}

export const SCORE_ZOOM_MIN = 0.5;
export const SCORE_ZOOM_MAX = 2;

function readZoomPref(): number {
  if (typeof localStorage === 'undefined') return 1;
  const value = Number(localStorage.getItem('hangvilla-zoom'));
  return Number.isFinite(value) && value >= SCORE_ZOOM_MIN && value <= SCORE_ZOOM_MAX ? value : 1;
}

export class AppState {
  sheets = $state.raw<Sheet[]>([]);
  currentSheetId = $state<string>('');
  storageStatus = $state<'saved' | 'saving' | 'error'>('saved');
  storageError = $state<string>('');
  lastSavedAt = $state<number | null>(null);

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
  hoveredMidi = $state<number | null>(null);

  // Playback
  isPlaying = $state(false);
  playingNoteIds = $state.raw<string[]>([]);
  playingMeasureIndex = $state<number | null>(null);
  playbackFocus = $state<PlaybackFocus>('all');
  othersLevel = $state<OthersLevel>(readPref('hangvilla-others', ['mute', 'soft', 'full'] as const, 'soft'));
  tempoFactor = $state(1);
  loopPlayback = $state(false);
  metronome = $state(false);

  // Chrome
  sidebarOpen = $state(false);
  traceOpen = $state(false);
  scoreSettingsOpen = $state(false);
  scoreZoom = $state(readZoomPref());
  /** Voice names before the staves, on screen and in print. Phones start with letters. */
  partNames = $state<PartNameStyle>(readPref('hangvilla-part-names', ['full', 'letters', 'none'] as const,
    typeof window !== 'undefined' && window.innerWidth < 640 ? 'letters' : 'full'));
  /** The note keys at the bottom; hidden gives the score more room. */
  pianoVisible = $state(readPref('hangvilla-piano', ['shown', 'hidden'] as const, 'shown') === 'shown');
  /** Little staves on the input keys showing where each pitch is written. */
  keyHints = $state(readPref('hangvilla-key-hints', ['on', 'off'] as const, 'on') === 'on');
  notice = $state<Notice | null>(null);
  segmentClipboard = $state.raw<Measure[] | null>(null);

  /** Sounds pitches the user just entered or selected (set by the app shell). */
  onAudition: (midis: number[]) => void = () => {};

  private history = $state.raw<History<Snapshot>>(createHistory(150));
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private storage: WorkspaceStorage | undefined;

  constructor(workspace: StoredWorkspace, storage?: WorkspaceStorage) {
    this.storage = storage;
    this.sheets = workspace.sheets;
    this.currentSheetId = workspace.currentSheetId;
    this.lastSavedAt = workspace.updatedAt;
    this.cursor = initialCursor(this.currentSheet);
  }

  // ───────────────────────────── reads

  get currentSheet(): Sheet {
    return this.sheets.find(s => s.id === this.currentSheetId) ?? this.sheets[0];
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

  // ───────────────────────────── notices

  notify(text: string, tone: Notice['tone'] = 'info'): void {
    this.notice = { id: Date.now(), text, tone };
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => { this.notice = null; }, 2600);
  }

  // ───────────────────────────── persistence & history

  /** Write the workspace now (also flushes a pending debounced save). */
  saveNow(): boolean {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    try {
      const saved = saveWorkspace(this.sheets, this.currentSheetId, this.storage);
      this.lastSavedAt = saved.updatedAt;
      this.storageError = '';
      this.storageStatus = 'saved';
      return true;
    } catch (error) {
      this.storageError = error instanceof Error ? error.message : 'Browser storage is unavailable';
      this.storageStatus = 'error';
      return false;
    }
  }

  private scheduleSave(): void {
    this.storageStatus = 'saving';
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), SAVE_DELAY_MS);
  }

  private snapshot(): Snapshot {
    return { sheets: this.sheets, currentSheetId: this.currentSheetId, cursor: this.cursor };
  }

  /** Replace all sheets; records one undo step when anything changed. */
  private setSheets(next: Sheet[]): boolean {
    if (next.length === this.sheets.length && next.every((sheet, index) => sheet === this.sheets[index])) return false;
    if (JSON.stringify(next) === JSON.stringify(this.sheets)) return false;
    this.history = record(this.history, this.snapshot());
    this.sheets = next;
    this.scheduleSave();
    return true;
  }

  private setCurrentSheet(next: Sheet): boolean {
    const current = this.currentSheet;
    if (next === current || JSON.stringify(next) === JSON.stringify(current)) return false;
    this.history = record(this.history, this.snapshot());
    this.sheets = this.sheets.map(sheet => sheet.id === current.id ? next : sheet);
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
    this.sheets = snapshot.sheets;
    this.currentSheetId = snapshot.currentSheetId;
    this.cursor = normalizeCursor(this.currentSheet, snapshot.cursor);
    this.scheduleSave();
  }

  // ───────────────────────────── sheets

  selectSheet(id: string): void {
    if (!this.sheets.some(sheet => sheet.id === id)) return;
    this.currentSheetId = id;
    this.cursor = initialCursor(this.currentSheet);
    this.lyricEditing = false;
    this.scheduleSave();
  }

  addSheet(title: string): void {
    const sheet = createNewSheet(title || 'Untitled');
    this.setSheets([...this.sheets, sheet]);
    this.selectSheet(sheet.id);
  }

  duplicateSheet(id: string): void {
    const source = this.sheets.find(sheet => sheet.id === id);
    if (!source) return;
    const copy: Sheet = JSON.parse(JSON.stringify(source));
    copy.id = genId();
    copy.title = `${source.title} (copy)`;
    for (const staff of copy.staves) {
      staff.id = genId();
      for (const measure of staff.measures) {
        measure.id = genId();
        for (const note of measure.notes) note.id = genId();
      }
    }
    this.setSheets([...this.sheets, copy]);
  }

  deleteSheet(id: string): void {
    if (this.sheets.length <= 1) return;
    const index = this.sheets.findIndex(sheet => sheet.id === id);
    const nextId = this.sheets[index === 0 ? 1 : index - 1]?.id ?? this.sheets[0].id;
    this.setSheets(this.sheets.filter(sheet => sheet.id !== id));
    if (this.currentSheetId === id) this.selectSheet(nextId);
    void deleteTraceProject(id).catch(() => { /* score deletion must still succeed without browser storage */ });
  }

  renameSheet(id: string, title: string): void {
    const value = title.trim();
    if (!value) return;
    this.setSheets(this.sheets.map(sheet => sheet.id === id ? { ...sheet, title: value } : sheet));
  }

  /** Add a normalised score (from interchange.ts) under a fresh id and open it. */
  addImportedSheet(sheet: Sheet): void {
    const imported = { ...sheet, id: genId() };
    this.setSheets([...this.sheets, imported]);
    this.selectSheet(imported.id);
  }

  exportSheet(id: string): string {
    return JSON.stringify(this.sheets.find(sheet => sheet.id === id), null, 2);
  }

  // ───────────────────────────── score properties

  setTimeSignature(ts: [number, number]): void {
    this.edit(sheet => ({
      ...withoutPickup(sheet),
      timeSignature: ts,
      staves: sheet.staves.map(staff => ({ ...staff, measures: reflowMeasuresForTimeSignature(staff.measures, ts) })),
    }));
    const location = locateNote(this.currentSheet, this.cursor.selectedNoteId);
    if (location) this.moveCursor({ measureIndex: location.measureIndex });
  }

  /**
   * Make the first bar a pickup (upbeat) of `beats` quarter beats, or a full bar again
   * with 0. Notes that no longer fit the pickup move on into bar 1.
   */
  setPickup(beats: number): void {
    this.edit(sheet => {
      const next: Sheet = beats > 0 ? { ...sheet, pickup: beats } : withoutPickup(sheet);
      const capacityAt = (index: number) => measureCapacity(next, index);
      return equalizeMeasureCounts({
        ...next,
        staves: next.staves.map(staff => {
          let measures = staff.measures;
          for (const voice of [1, 2] as const) measures = pushReflow(measures, 0, voice, capacityAt) ?? measures;
          return { ...staff, measures };
        }),
      });
    });
  }

  setKeySignature(keySignature: number): void {
    this.edit(sheet => ({ ...sheet, keySignature: Math.max(-7, Math.min(7, Math.trunc(keySignature))) }));
  }

  setTempo(bpm: number): void {
    if (!Number.isFinite(bpm)) return;
    const tempo = Math.max(20, Math.min(300, Math.trunc(bpm)));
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
    this.edit(current => {
      const staves = [...current.staves];
      staves.splice(activeIndex >= 0 ? activeIndex + 1 : staves.length, 0, staff);
      return { ...current, staves };
    });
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
    this.edit(sheet => {
      const index = sheet.staves.findIndex(staff => staff.id === staffId);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= sheet.staves.length) return sheet;
      const staves = [...sheet.staves];
      [staves[index], staves[target]] = [staves[target], staves[index]];
      return { ...sheet, staves };
    });
  }

  updateStaff(staffId: string, patch: { choirVoice?: ChoirVoice | null; clef?: Clef; name?: string; voice2ChoirVoice?: ChoirVoice | null; voice2Clef?: Clef }): void {
    this.edit(sheet => ({
      ...sheet,
      staves: sheet.staves.map(staff => {
        if (staff.id !== staffId) return staff;
        const next = { ...staff };
        if (patch.choirVoice !== undefined) {
          if (patch.choirVoice) next.choirVoice = patch.choirVoice;
          else delete next.choirVoice;
        }
        if (patch.voice2ChoirVoice !== undefined) {
          if (patch.voice2ChoirVoice) next.voice2ChoirVoice = patch.voice2ChoirVoice;
          else delete next.voice2ChoirVoice;
        }
        if (patch.clef) next.clef = patch.clef;
        if (patch.voice2Clef) next.voice2Clef = patch.voice2Clef;
        if (patch.name !== undefined) {
          const name = patch.name.trim().slice(0, 40);
          if (name) next.name = name;
          else delete next.name;
        }
        return next;
      }),
    }));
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

  splitVoices(staffId: string): void {
    const changed = this.edit(sheet => splitStaffVoices(sheet, staffId)?.sheet ?? null);
    if (changed) this.moveCursor({ selectedNoteId: null, lastInputNoteId: null, voice: 1 });
  }

  // ───────────────────────────── measures

  insertMeasureAt(index: number): void {
    this.edit(sheet => insertMeasure(sheet, index));
    this.moveCursor({ measureIndex: index, selectedNoteId: null, lastInputNoteId: null });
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

  setLyricFor(noteId: string, text: string): void {
    const verse = this.lyricVerse;
    this.edit(sheet => setLyric(sheet, noteId, text, verse));
  }

  /** Next pitched chord group after `noteId` in the same staff voice (rests are skipped). */
  nextLyricTarget(noteId: string, direction: 1 | -1 = 1): string | null {
    let current: string | null = noteId;
    for (let guard = 0; guard < 2000 && current; guard++) {
      const neighbor = neighborGroup(this.currentSheet, current, direction);
      if (!neighbor) return null;
      const location = locateNote(this.currentSheet, neighbor.noteId);
      if (location && !location.note.isRest) return neighbor.noteId;
      current = neighbor.noteId;
    }
    return null;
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

  setScoreZoom(zoom: number): void {
    const value = Math.max(SCORE_ZOOM_MIN, Math.min(SCORE_ZOOM_MAX, Math.round(zoom * 20) / 20));
    this.scoreZoom = value;
    writePref('hangvilla-zoom', String(value));
  }

  setPartNames(style: PartNameStyle): void {
    this.partNames = style;
    writePref('hangvilla-part-names', style);
  }

  setPianoVisible(visible: boolean): void {
    this.pianoVisible = visible;
    writePref('hangvilla-piano', visible ? 'shown' : 'hidden');
  }

  setKeyHints(on: boolean): void {
    this.keyHints = on;
    writePref('hangvilla-key-hints', on ? 'on' : 'off');
  }

  setOthersLevel(level: OthersLevel): void {
    this.othersLevel = level;
    writePref('hangvilla-others', level);
  }

  setPlaybackFocus(focus: PlaybackFocus): void {
    this.playbackFocus = focus;
  }

  /** Playback progress, written by the playback scheduler. */
  showPlayback(state: { playing: boolean; noteIds?: string[]; measureIndex?: number | null }): void {
    this.isPlaying = state.playing;
    this.playingNoteIds = state.playing ? state.noteIds ?? this.playingNoteIds : [];
    this.playingMeasureIndex = state.playing ? state.measureIndex ?? this.playingMeasureIndex : null;
  }

  // ───────────────────────────── reference tracing

  openTrace(): void { this.traceOpen = true; }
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

export const app = new AppState(loadWorkspace());
