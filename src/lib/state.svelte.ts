import {
  type Sheet, type Note, type Measure, type Clef, type Duration, type Accidental, type NoteName,
  type ChoirVoice,
  createNewSheet, createEmptyStaff, genId, midiToNoteInKey, noteToMidiInKey, nearestPitchForLetter,
  clefDefaultMidi, reflowMeasuresForTimeSignature, choirVoiceClef, CHOIR_VOICES, normalizeChordFlags,
} from '$lib/music';
import {
  addChordTone, chordGroups, clearMeasure, cloneMeasureContent, deleteMeasure, equalizeMeasureCounts,
  groupOf, insertGroup, insertMeasure, lastGroupBefore, locateNote, measureCount, mergeStavesAsVoices,
  neighborGroup, pasteMeasures, removeGroup, removeNote, setGroupRest, setGroupRhythm, setLyric, setPitch,
  setTie, splitStaffVoices, transposePitch, transposeSheet, voiceNotes, patchNotes, midiOf,
  type Pitch, type Voice,
} from '$lib/editor';
import { loadWorkspace, normalizeSheet, saveWorkspace } from '$lib/workspace-storage';
import { deleteTraceProject } from '$lib/trace-storage';

const SEGMENT_CLIPBOARD_KIND = 'hangvilla.segment';
const HISTORY_LIMIT = 150;

type HistorySnapshot = {
  sheets: Sheet[];
  currentSheetId: string;
  activeStaffId: string | null;
  selectedNoteId: string | null;
  cursorMeasureIndex: number;
  selectedVoice: Voice;
  measureSelected: boolean;
};

export type PlaybackFocus = 'all' | ChoirVoice | { staffId: string };
export type OthersLevel = 'mute' | 'soft' | 'full';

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

/** Middle of each choir range: where letter entry starts in an empty part. */
const CHOIR_VOICE_CENTER_MIDI: Record<ChoirVoice, number> = {
  soprano: 71, // B4
  alto: 64, // E4
  tenor: 57, // A3
  bass: 50, // D3
};

function readZoomPref(): number {
  if (typeof localStorage === 'undefined') return 1;
  const value = Number(localStorage.getItem('hangvilla-zoom'));
  return Number.isFinite(value) && value >= 0.6 && value <= 1.4 ? value : 1;
}

const _workspace = loadWorkspace();

class AppState {
  sheets = $state<Sheet[]>(_workspace.sheets);
  currentSheetId = $state<string>(_workspace.currentSheetId);
  storageStatus = $state<'saved' | 'saving' | 'error'>('saved');
  storageError = $state<string>('');
  lastSavedAt = $state<number | null>(_workspace.updatedAt);

  // Input palette
  selectedDuration = $state<Duration>('4');
  isDotted = $state(false);
  isTriplet = $state(false);
  chordMode = $state(false);
  selectedVoice = $state<Voice>(1);
  /** Tap on the staff to place notes (MuseScore "note input" mode). */
  inputMode = $state(false);
  lyricEditing = $state(false);

  // Cursor and selection
  activeStaffId = $state<string | null>(null);
  cursorMeasureIndex = $state(0);
  selectedNoteId = $state<string | null>(null);
  /** The last note entered while nothing was selected (target for chord/tie/arrow keys). */
  lastInputNoteId = $state<string | null>(null);
  measureSelected = $state(false);
  hoveredMidi = $state<number | null>(null);

  // Playback
  isPlaying = $state(false);
  playingNoteIds = $state<string[]>([]);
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
  notice = $state<Notice | null>(null);
  segmentClipboard = $state<Measure[] | null>(null);
  undoHistory = $state<HistorySnapshot[]>([]);
  redoHistory = $state<HistorySnapshot[]>([]);

  private historyDepth = 0;
  private historyBefore: HistorySnapshot | null = null;
  private historyChanged = false;
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;

  get currentSheet(): Sheet {
    return this.sheets.find(s => s.id === this.currentSheetId) ?? this.sheets[0];
  }

  get canUndo(): boolean { return this.undoHistory.length > 0; }
  get canRedo(): boolean { return this.redoHistory.length > 0; }

  get activeStaff() {
    const sheet = this.currentSheet;
    return sheet.staves.find(staff => staff.id === this.activeStaffId) ?? sheet.staves[0] ?? null;
  }

  get selectedNote(): Note | null {
    return locateNote(this.currentSheet, this.selectedNoteId)?.note ?? null;
  }

  /** The note that palette changes apply to: the selection, or the note just entered. */
  get focusNoteId(): string | null {
    if (this.selectedNoteId && locateNote(this.currentSheet, this.selectedNoteId)) return this.selectedNoteId;
    if (this.lastInputNoteId && locateNote(this.currentSheet, this.lastInputNoteId)) return this.lastInputNoteId;
    return null;
  }

  // ───────────────────────────── notices

  notify(text: string, tone: Notice['tone'] = 'info'): void {
    this.notice = { id: Date.now(), text, tone };
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => { this.notice = null; }, 2600);
  }

  // ───────────────────────────── persistence & history

  private persistWorkspace(): boolean {
    this.storageStatus = 'saving';
    try {
      const saved = saveWorkspace(this.sheets, this.currentSheetId);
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

  saveNow(): boolean {
    return this.persistWorkspace();
  }

  private createSnapshot(): HistorySnapshot {
    return {
      sheets: JSON.parse(JSON.stringify(this.sheets)) as Sheet[],
      currentSheetId: this.currentSheetId,
      activeStaffId: this.activeStaffId,
      selectedNoteId: this.selectedNoteId,
      cursorMeasureIndex: this.cursorMeasureIndex,
      selectedVoice: this.selectedVoice,
      measureSelected: this.measureSelected,
    };
  }

  private restoreSnapshot(snapshot: HistorySnapshot): void {
    this.sheets = JSON.parse(JSON.stringify(snapshot.sheets)) as Sheet[];
    this.currentSheetId = snapshot.currentSheetId;
    this.activeStaffId = snapshot.activeStaffId;
    this.selectedNoteId = snapshot.selectedNoteId;
    this.cursorMeasureIndex = snapshot.cursorMeasureIndex;
    this.selectedVoice = snapshot.selectedVoice;
    this.measureSelected = snapshot.measureSelected;
    this.lastInputNoteId = null;
    this.syncInputFromSelection();
    this.persistWorkspace();
  }

  private pushUndo(snapshot: HistorySnapshot): void {
    this.undoHistory = [...this.undoHistory, snapshot].slice(-HISTORY_LIMIT);
    this.redoHistory = [];
  }

  /** Group several mutations into one undo step. */
  batch<T>(fn: () => T): T {
    this.beginHistoryBatch();
    try {
      return fn();
    } finally {
      this.endHistoryBatch();
    }
  }

  beginHistoryBatch(): void {
    if (this.historyDepth === 0) {
      this.historyBefore = this.createSnapshot();
      this.historyChanged = false;
    }
    this.historyDepth += 1;
  }

  endHistoryBatch(): void {
    if (this.historyDepth <= 0) return;
    this.historyDepth -= 1;
    if (this.historyDepth === 0) {
      if (this.historyChanged && this.historyBefore) this.pushUndo(this.historyBefore);
      this.historyBefore = null;
      this.historyChanged = false;
    }
  }

  private mutSheets(fn: (sheets: Sheet[]) => Sheet[]): boolean {
    const before = this.historyDepth > 0 ? null : this.createSnapshot();
    const beforeJson = JSON.stringify(this.sheets);
    const next = fn(this.sheets.map(sheet => sheet));
    if (JSON.stringify(next) === beforeJson) return false;
    if (this.historyDepth > 0) this.historyChanged = true;
    else if (before) this.pushUndo(before);
    this.sheets = next;
    this.persistWorkspace();
    return true;
  }

  /** Apply a change to the current sheet. Returns false when nothing changed. */
  private edit(fn: (sheet: Sheet) => Sheet | null): boolean {
    let rejected = false;
    const changed = this.mutSheets(sheets => sheets.map(sheet => {
      if (sheet.id !== this.currentSheetId) return sheet;
      const next = fn(sheet);
      if (!next) {
        rejected = true;
        return sheet;
      }
      return equalizeMeasureCounts(next);
    }));
    return changed && !rejected;
  }

  undo(): void {
    const previous = this.undoHistory[this.undoHistory.length - 1];
    if (!previous) return;
    this.redoHistory = [...this.redoHistory, this.createSnapshot()].slice(-HISTORY_LIMIT);
    this.undoHistory = this.undoHistory.slice(0, -1);
    this.restoreSnapshot(previous);
  }

  redo(): void {
    const next = this.redoHistory[this.redoHistory.length - 1];
    if (!next) return;
    this.undoHistory = [...this.undoHistory, this.createSnapshot()].slice(-HISTORY_LIMIT);
    this.redoHistory = this.redoHistory.slice(0, -1);
    this.restoreSnapshot(next);
  }

  // ───────────────────────────── sheets

  selectSheet(id: string): void {
    if (!this.sheets.some(sheet => sheet.id === id)) return;
    this.currentSheetId = id;
    this.activeStaffId = this.currentSheet.staves[0]?.id ?? null;
    this.resetCursor();
    this.persistWorkspace();
  }

  private resetCursor(): void {
    this.selectedNoteId = null;
    this.lastInputNoteId = null;
    this.cursorMeasureIndex = 0;
    this.measureSelected = false;
    this.selectedVoice = 1;
    this.lyricEditing = false;
  }

  addSheet(title: string): void {
    const sheet = createNewSheet(title || 'Untitled');
    this.mutSheets(sheets => [...sheets, sheet]);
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
    this.mutSheets(sheets => [...sheets, copy]);
  }

  deleteSheet(id: string): void {
    if (this.sheets.length <= 1) return;
    const index = this.sheets.findIndex(sheet => sheet.id === id);
    const nextId = this.sheets[index === 0 ? 1 : index - 1]?.id ?? this.sheets[0].id;
    this.mutSheets(sheets => sheets.filter(sheet => sheet.id !== id));
    if (this.currentSheetId === id) this.selectSheet(nextId);
    void deleteTraceProject(id).catch(() => { /* score deletion must still succeed without IndexedDB */ });
  }

  renameSheet(id: string, title: string): void {
    const value = title.trim();
    if (!value) return;
    this.mutSheets(sheets => sheets.map(sheet => sheet.id === id ? { ...sheet, title: value } : sheet));
  }

  importSheet(json: string): boolean {
    try {
      this.importSheetObject(JSON.parse(json) as Sheet);
      return true;
    } catch {
      return false;
    }
  }

  importSheetObject(sheet: Sheet): void {
    const imported = normalizeSheet(sheet, sheet?.title || 'Imported score');
    imported.id = genId();
    this.mutSheets(sheets => [...sheets, imported]);
    this.selectSheet(imported.id);
  }

  exportSheet(id: string): string {
    return JSON.stringify(this.sheets.find(sheet => sheet.id === id), null, 2);
  }

  // ───────────────────────────── score properties

  setTimeSignature(ts: [number, number]): void {
    this.edit(sheet => ({
      ...sheet,
      timeSignature: ts,
      staves: sheet.staves.map(staff => ({ ...staff, measures: reflowMeasuresForTimeSignature(staff.measures, ts) })),
    }));
    this.cursorMeasureIndex = Math.min(this.cursorMeasureIndex, measureCount(this.currentSheet) - 1);
    const location = locateNote(this.currentSheet, this.selectedNoteId);
    if (location) this.cursorMeasureIndex = location.measureIndex;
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
    const used = new Set(sheet.staves.flatMap(staff => [staff.choirVoice, staff.voice2ChoirVoice]).filter(Boolean));
    const voice = choirVoice ?? CHOIR_VOICES.find(candidate => !used.has(candidate));
    const staff = createEmptyStaff(clef ?? (voice ? choirVoiceClef(voice) : 'treble'), voice);
    const activeIndex = sheet.staves.findIndex(candidate => candidate.id === this.activeStaffId);
    this.edit(current => {
      const staves = [...current.staves];
      staves.splice(activeIndex >= 0 ? activeIndex + 1 : staves.length, 0, staff);
      return { ...current, staves };
    });
    this.activeStaffId = staff.id;
    this.selectedNoteId = null;
    this.measureSelected = false;
  }

  removeStaff(staffId: string): void {
    if (this.currentSheet.staves.length <= 1) {
      this.notify('A score needs at least one staff', 'warn');
      return;
    }
    this.edit(sheet => ({ ...sheet, staves: sheet.staves.filter(staff => staff.id !== staffId) }));
    if (this.activeStaffId === staffId) {
      this.activeStaffId = this.currentSheet.staves[0]?.id ?? null;
      this.selectedNoteId = null;
      this.lastInputNoteId = null;
      this.measureSelected = false;
    }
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
    this.activeStaffId = staffId;
    this.selectedNoteId = null;
    if (typeof this.playbackFocus === 'object' && this.playbackFocus.staffId === next.id) this.playbackFocus = { staffId };
  }

  splitVoices(staffId: string): void {
    let newStaffId: string | null = null;
    this.edit(sheet => {
      const result = splitStaffVoices(sheet, staffId);
      if (!result) return null;
      newStaffId = result.newStaffId;
      return result.sheet;
    });
    if (newStaffId) {
      this.selectedNoteId = null;
      this.selectedVoice = 1;
    }
  }

  // ───────────────────────────── cursor & selection

  private syncInputFromSelection(): void {
    const note = this.selectedNote;
    if (!note) return;
    this.selectedDuration = note.duration;
    this.isDotted = note.dotted;
    this.isTriplet = !!note.triplet;
    this.selectedVoice = note.voice === 2 ? 2 : 1;
  }

  selectNote(noteId: string | null, options: { toggle?: boolean } = {}): void {
    if (!noteId) {
      this.clearSelection();
      return;
    }
    if (options.toggle && this.selectedNoteId === noteId) {
      this.clearSelection();
      return;
    }
    const location = locateNote(this.currentSheet, noteId);
    if (!location) return;
    this.activeStaffId = location.staff.id;
    this.selectedNoteId = noteId;
    this.cursorMeasureIndex = location.measureIndex;
    this.measureSelected = false;
    this.lastInputNoteId = null;
    this.syncInputFromSelection();
  }

  clearSelection(): void {
    const location = locateNote(this.currentSheet, this.selectedNoteId);
    if (location) {
      this.cursorMeasureIndex = location.measureIndex;
      this.lastInputNoteId = location.note.id;
    }
    this.selectedNoteId = null;
    this.measureSelected = false;
  }

  /** Put the input cursor at the end of a measure for a staff. */
  placeCursor(staffId: string, measureIndex: number, options: { selectMeasure?: boolean; voice?: Voice } = {}): void {
    this.activeStaffId = staffId;
    this.cursorMeasureIndex = Math.max(0, Math.min(measureIndex, measureCount(this.currentSheet)));
    this.selectedNoteId = null;
    this.lastInputNoteId = null;
    this.measureSelected = !!options.selectMeasure;
    if (options.voice) this.selectedVoice = options.voice;
  }

  setSelectedVoice(voice: Voice): void {
    if (this.selectedVoice === voice) return;
    this.selectedVoice = voice;
    this.selectedNoteId = null;
    this.lastInputNoteId = null;
  }

  /** Arrow left/right navigation. */
  moveSelection(direction: 1 | -1): void {
    const sheet = this.currentSheet;
    if (this.selectedNoteId) {
      const neighbor = neighborGroup(sheet, this.selectedNoteId, direction);
      if (neighbor) this.selectNote(neighbor.noteId);
      else if (direction === 1) {
        const location = locateNote(sheet, this.selectedNoteId);
        this.selectedNoteId = null;
        if (location) this.cursorMeasureIndex = location.measureIndex;
      }
      return;
    }
    const staff = this.activeStaff;
    if (!staff) return;
    if (direction === -1) {
      const previous = this.lastInputNoteId && locateNote(sheet, this.lastInputNoteId)
        ? locateNote(sheet, this.lastInputNoteId)!.note.id
        : lastGroupBefore(staff, this.selectedVoice, this.cursorMeasureIndex)?.[0]?.id;
      if (previous) this.selectNote(groupRootId(sheet, previous));
      return;
    }
    const count = measureCount(sheet);
    if (this.cursorMeasureIndex < count - 1) this.placeCursor(staff.id, this.cursorMeasureIndex + 1);
  }

  /** Alt+arrow: move the cursor to the staff above/below at the same measure. */
  moveStaffFocus(direction: 1 | -1): void {
    const staves = this.currentSheet.staves;
    const index = staves.findIndex(staff => staff.id === this.activeStaffId);
    const target = staves[Math.max(0, Math.min(staves.length - 1, (index < 0 ? 0 : index) + direction))];
    if (!target) return;
    const measureIndex = locateNote(this.currentSheet, this.selectedNoteId)?.measureIndex ?? this.cursorMeasureIndex;
    this.placeCursor(target.id, measureIndex);
  }

  selectMeasure(staffId: string, measureIndex: number): void {
    this.placeCursor(staffId, measureIndex, { selectMeasure: true });
  }

  // ───────────────────────────── note entry

  private referenceMidi(): number {
    const sheet = this.currentSheet;
    const focus = locateNote(sheet, this.focusNoteId);
    if (focus && !focus.note.isRest) return midiOf(focus.note, sheet.keySignature);
    const staff = this.activeStaff;
    if (!staff) return 60;
    const previous = lastGroupBefore(staff, this.selectedVoice, this.cursorMeasureIndex)?.find(note => !note.isRest);
    if (previous) return midiOf(previous, sheet.keySignature);
    const role = this.selectedVoice === 2 ? staff.voice2ChoirVoice : staff.choirVoice;
    if (role) return CHOIR_VOICE_CENTER_MIDI[role];
    const clef = this.selectedVoice === 2 ? staff.voice2Clef ?? staff.clef : staff.clef;
    return clefDefaultMidi(clef);
  }

  pitchForMidi(midi: number): Pitch {
    const note = midiToNoteInKey(midi, this.currentSheet.keySignature);
    return { name: note.name, accidental: note.accidental, octave: note.octave };
  }

  /** Letter-name entry (A–G): nearest octave to the previous note. */
  enterLetter(name: NoteName, options: { chord?: boolean } = {}): void {
    const reference = this.referenceMidi();
    const pitch = nearestPitchForLetter(name, reference, this.currentSheet.keySignature);
    this.enterPitch({ name: pitch.name, accidental: pitch.accidental, octave: pitch.octave }, options);
  }

  enterMidi(midi: number, options: { chord?: boolean } = {}): void {
    this.enterPitch(this.pitchForMidi(midi), options);
  }

  /**
   * Enter a pitch:
   * - chord mode / Shift: add it to the selected (or last entered) chord;
   * - a note is selected: overwrite its pitch and move to the next note;
   * - otherwise: insert a new note at the input cursor.
   */
  enterPitch(pitch: Pitch, options: { chord?: boolean } = {}): void {
    const sheet = this.currentSheet;
    const staff = this.activeStaff;
    if (!staff) return;

    if (options.chord || this.chordMode) {
      const target = this.focusNoteId;
      if (target) {
        let added: string | null = null;
        const changed = this.edit(current => {
          const result = addChordTone(current, target, pitch);
          if (!result) return null;
          added = result.noteId;
          return result.sheet;
        });
        if (changed && added) {
          if (this.selectedNoteId) this.selectedNoteId = added;
          else this.lastInputNoteId = added;
        }
        return;
      }
    }

    if (this.selectedNoteId) {
      const location = locateNote(sheet, this.selectedNoteId);
      if (location) {
        const rootId = groupOf(location.measure, location.note.id)[0]?.id ?? location.note.id;
        this.batch(() => {
          this.edit(current => setGroupRest(current, rootId, false, pitch));
        });
        const next = neighborGroup(this.currentSheet, rootId, 1);
        if (next) {
          this.selectNote(next.noteId);
        } else {
          this.selectedNoteId = null;
          this.lastInputNoteId = rootId;
          this.cursorMeasureIndex = location.measureIndex;
        }
        return;
      }
    }

    this.insertAtCursor({ isRest: false, pitches: [pitch] });
  }

  enterRest(): void {
    const sheet = this.currentSheet;
    if (this.selectedNoteId) {
      const location = locateNote(sheet, this.selectedNoteId);
      if (!location) return;
      const rootId = groupRootId(sheet, location.note.id);
      this.edit(current => setGroupRest(current, rootId, true));
      const next = neighborGroup(this.currentSheet, rootId, 1);
      if (next) this.selectNote(next.noteId);
      else {
        this.selectedNoteId = null;
        this.lastInputNoteId = rootId;
        this.cursorMeasureIndex = location.measureIndex;
      }
      return;
    }
    this.insertAtCursor({ isRest: true, pitches: [] });
  }

  /** Tap-to-place in input mode. */
  placeNoteAt(staffId: string, measureIndex: number, midi: number | null, voice: Voice = this.selectedVoice): void {
    this.activeStaffId = staffId;
    this.cursorMeasureIndex = measureIndex;
    this.selectedVoice = voice;
    this.selectedNoteId = null;
    this.measureSelected = false;
    if (midi === null) this.insertAtCursor({ isRest: true, pitches: [] });
    else this.insertAtCursor({ isRest: false, pitches: [this.pitchForMidi(midi)] });
  }

  private insertAtCursor(content: { isRest: boolean; pitches: Pitch[] }, options: { beforeNoteId?: string | null; tie?: boolean } = {}): string | null {
    const staff = this.activeStaff;
    if (!staff) return null;
    // Sequential entry: the next note goes right after the last entered one,
    // in front of anything that already follows it in that measure.
    let beforeNoteId = options.beforeNoteId ?? undefined;
    let targetMeasure = this.cursorMeasureIndex;
    const sequential = !beforeNoteId;
    if (sequential && this.lastInputNoteId) {
      const last = locateNote(this.currentSheet, this.lastInputNoteId);
      if (last && last.staff.id === staff.id && last.voice === this.selectedVoice) {
        const next = neighborGroup(this.currentSheet, last.note.id, 1);
        targetMeasure = last.measureIndex;
        if (next && next.measureIndex === last.measureIndex) beforeNoteId = next.noteId;
      }
    }
    let result: { measureIndex: number; noteIds: string[] } | null = null;
    const changed = this.edit(sheet => {
      const inserted = insertGroup(sheet, {
        staffId: staff.id,
        voice: this.selectedVoice,
        measureIndex: targetMeasure,
        beforeNoteId,
        template: {
          duration: this.selectedDuration,
          dotted: this.isDotted,
          triplet: this.isTriplet,
          isRest: content.isRest,
          pitches: content.pitches,
          tie: options.tie,
        },
      });
      if (!inserted) return null;
      result = { measureIndex: inserted.measureIndex, noteIds: inserted.noteIds };
      return inserted.sheet;
    });
    if (!changed || !result) {
      this.notify('That note is longer than a measure', 'warn');
      return null;
    }
    const { measureIndex, noteIds } = result as { measureIndex: number; noteIds: string[] };
    this.activeStaffId = staff.id;
    this.cursorMeasureIndex = measureIndex;
    this.measureSelected = false;
    if (sequential) {
      this.selectedNoteId = null;
      this.lastInputNoteId = noteIds[0] ?? null;
    }
    return noteIds[0] ?? null;
  }

  /** Insert a note/rest with the current duration in front of the selection (Ctrl+Shift+letter / Insert). */
  insertBeforeSelection(pitch: Pitch | null): void {
    const selected = this.selectedNoteId;
    if (!selected) {
      if (pitch) this.enterPitch(pitch);
      else this.enterRest();
      return;
    }
    const location = locateNote(this.currentSheet, selected);
    if (!location) return;
    this.activeStaffId = location.staff.id;
    this.selectedVoice = location.voice;
    this.cursorMeasureIndex = location.measureIndex;
    this.insertAtCursor(pitch ? { isRest: false, pitches: [pitch] } : { isRest: true, pitches: [] }, { beforeNoteId: selected });
    const after = locateNote(this.currentSheet, selected);
    if (after) this.cursorMeasureIndex = after.measureIndex;
  }

  // ───────────────────────────── palette (applies to the focus note when there is one)

  setSelectedDuration(duration: Duration): void {
    this.selectedDuration = duration;
    this.applyRhythm({ duration, dotted: this.isDotted, triplet: this.isTriplet });
  }

  toggleDotted(): void {
    this.isDotted = !this.isDotted;
    this.applyRhythm({ duration: this.selectedDuration, dotted: this.isDotted, triplet: this.isTriplet });
  }

  toggleTriplet(): void {
    this.isTriplet = !this.isTriplet;
    this.applyRhythm({ duration: this.selectedDuration, dotted: this.isDotted, triplet: this.isTriplet });
  }

  private applyRhythm(patch: { duration: Duration; dotted: boolean; triplet: boolean }): void {
    const target = this.selectedNoteId;
    if (!target || !locateNote(this.currentSheet, target)) return;
    const ok = this.edit(sheet => setGroupRhythm(sheet, target, patch));
    const note = locateNote(this.currentSheet, target);
    if (!ok && note && (note.note.duration !== patch.duration || note.note.dotted !== patch.dotted || !!note.note.triplet !== patch.triplet)) {
      this.notify('That duration does not fit in a measure', 'warn');
    }
    this.syncInputFromSelection();
    if (note) this.cursorMeasureIndex = note.measureIndex;
  }

  /** ♯ ♭ ♮ buttons: re-spell the focus note with an explicit accidental. */
  setAccidental(accidental: Accidental): void {
    const target = this.focusNoteId;
    if (!target) return;
    const location = locateNote(this.currentSheet, target);
    if (!location || location.note.isRest) return;
    const next = location.note.accidental === accidental ? '' : accidental;
    this.edit(sheet => setPitch(sheet, target, { name: location.note.noteName, accidental: next, octave: location.note.octave }));
  }

  /** Arrow up/down (semitones) or Ctrl+arrow (octaves) on the focus note. */
  transposeFocus(semitones: number): void {
    const target = this.focusNoteId;
    if (!target) return;
    const location = locateNote(this.currentSheet, target);
    if (!location || location.note.isRest) return;
    const pitch = transposePitch(
      { name: location.note.noteName, accidental: location.note.accidental, octave: location.note.octave },
      semitones,
      this.currentSheet.keySignature,
    );
    this.edit(sheet => setPitch(sheet, target, pitch));
  }

  /** Drag a note head to a new pitch (one undo step per drag via batch). */
  setNotePitch(noteId: string, pitch: Pitch): void {
    this.edit(sheet => setPitch(sheet, noteId, pitch));
  }

  toggleTie(): void {
    const target = this.focusNoteId;
    if (!target) return;
    const sheet = this.currentSheet;
    const location = locateNote(sheet, target);
    if (!location || location.note.isRest) return;
    const group = groupOf(location.measure, target);
    const tied = group.some(note => note.tie);
    const next = neighborGroup(sheet, group[0].id, 1);
    if (tied || next) {
      this.edit(current => setTie(current, target, !tied));
      return;
    }
    // MuseScore behaviour: tie from the last entered note adds a tied copy.
    this.batch(() => {
      this.edit(current => setTie(current, target, true));
      this.activeStaffId = location.staff.id;
      this.selectedVoice = location.voice;
      this.cursorMeasureIndex = location.measureIndex;
      this.selectedNoteId = null;
      this.insertAtCursor({
        isRest: false,
        pitches: group.map(note => ({ name: note.noteName, accidental: note.accidental, octave: note.octave })),
      });
    });
  }

  /** Delete key. */
  deleteSelection(): void {
    if (this.selectedNoteId) {
      const location = locateNote(this.currentSheet, this.selectedNoteId);
      if (!location) return;
      const neighbor = neighborGroup(this.currentSheet, groupRootId(this.currentSheet, location.note.id), -1);
      this.edit(sheet => removeNote(sheet, location.note.id));
      this.selectedNoteId = null;
      this.lastInputNoteId = neighbor?.noteId ?? null;
      this.cursorMeasureIndex = location.measureIndex;
      return;
    }
    if (this.measureSelected && this.activeStaffId) {
      const staffId = this.activeStaffId;
      this.edit(sheet => clearMeasure(sheet, staffId, this.cursorMeasureIndex));
      return;
    }
    this.backspace();
  }

  /** Backspace at the cursor: remove the previous chord group in the cursor's measure. */
  backspace(): void {
    if (this.selectedNoteId) {
      this.deleteSelection();
      return;
    }
    const staff = this.activeStaff;
    if (!staff) return;
    const measure = staff.measures[this.cursorMeasureIndex];
    let groups = chordGroups(voiceNotes(measure, this.selectedVoice));
    let measureIndex = this.cursorMeasureIndex;
    if (!groups.length && measureIndex > 0) {
      measureIndex -= 1;
      groups = chordGroups(voiceNotes(staff.measures[measureIndex], this.selectedVoice));
    }
    const last = groups[groups.length - 1];
    if (!last) return;
    this.edit(sheet => removeGroup(sheet, last[0].id));
    this.cursorMeasureIndex = measureIndex;
    const remaining = lastGroupBefore(this.activeStaff!, this.selectedVoice, measureIndex);
    this.lastInputNoteId = remaining?.[0]?.id ?? null;
  }

  // ───────────────────────────── measures

  insertMeasureAt(index: number): void {
    this.edit(sheet => insertMeasure(sheet, index));
    this.cursorMeasureIndex = index;
    this.selectedNoteId = null;
  }

  appendMeasure(): void {
    const count = measureCount(this.currentSheet);
    this.insertMeasureAt(count);
    this.notify(`Measure ${count + 1} added`);
  }

  deleteMeasureAt(index: number): void {
    this.edit(sheet => deleteMeasure(sheet, index));
    this.cursorMeasureIndex = Math.max(0, Math.min(index, measureCount(this.currentSheet) - 1));
    this.selectedNoteId = null;
    this.lastInputNoteId = null;
    this.measureSelected = false;
  }

  toggleRepeat(kind: 'start' | 'end', index = this.cursorMeasureIndex): void {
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
    const staff = this.activeStaff;
    const measure = staff?.measures[this.cursorMeasureIndex];
    if (!measure) return null;
    this.segmentClipboard = [cloneMeasureContent(measure)];
    this.notify(`Copied measure ${this.cursorMeasureIndex + 1}`);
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
      const measures = normalizeSheet({ staves: [{ measures: payload.measures }] }).staves[0].measures;
      this.segmentClipboard = measures;
      return this.pasteMeasure();
    } catch {
      return false;
    }
  }

  pasteMeasure(): boolean {
    const staff = this.activeStaff;
    if (!staff || !this.segmentClipboard?.length) return false;
    const content = this.segmentClipboard;
    const changed = this.edit(sheet => pasteMeasures(sheet, staff.id, this.cursorMeasureIndex, content));
    if (changed) {
      this.selectedNoteId = null;
      this.notify(`Pasted into measure ${this.cursorMeasureIndex + 1}`);
    }
    return changed;
  }

  // ───────────────────────────── lyrics

  setLyricFor(noteId: string, text: string): void {
    this.edit(sheet => setLyric(sheet, noteId, text));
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
      const staff = this.activeStaff;
      const first = staff?.measures.flatMap(measure => voiceNotes(measure, this.selectedVoice)).find(note => !note.isRest && !note.chord);
      target = first?.id ?? null;
    }
    if (!target) {
      this.notify('Enter some notes first, then add lyrics', 'warn');
      return;
    }
    const location = locateNote(this.currentSheet, target);
    if (location?.note.isRest) target = this.nextLyricTarget(target) ?? target;
    this.selectNote(groupRootId(this.currentSheet, target));
    this.lyricEditing = true;
  }

  // ───────────────────────────── preferences & playback focus

  setScoreZoom(zoom: number): void {
    const value = Math.max(0.6, Math.min(1.4, Math.round(zoom * 20) / 20));
    this.scoreZoom = value;
    writePref('hangvilla-zoom', String(value));
  }

  setOthersLevel(level: OthersLevel): void {
    this.othersLevel = level;
    writePref('hangvilla-others', level);
  }

  focusChoirVoice(voice: ChoirVoice | 'all'): void {
    this.playbackFocus = voice;
  }

  focusStaff(staffId: string): void {
    this.playbackFocus = typeof this.playbackFocus === 'object' && this.playbackFocus.staffId === staffId ? 'all' : { staffId };
  }

  /** Whether a staff voice is the one being practised (others are muted or softer). */
  isFocused(staffId: string, voice: Voice): boolean {
    const focus = this.playbackFocus;
    if (focus === 'all') return true;
    if (typeof focus === 'object') return focus.staffId === staffId;
    const staff = this.currentSheet.staves.find(candidate => candidate.id === staffId);
    if (!staff) return false;
    return voice === 2 ? staff.voice2ChoirVoice === focus : staff.choirVoice === focus;
  }

  // ───────────────────────────── reference tracing

  openTrace(): void { this.traceOpen = true; }
  closeTraceImage(): void { this.traceOpen = false; }

  replaceStaffMeasuresBatch(updates: Array<{ staffId: string; measures: Measure[]; voice?: Voice }>): number {
    let replaced = 0;
    const touched = new Set<string>();
    this.edit(sheet => ({
      ...sheet,
      staves: sheet.staves.map(staff => {
        const staffUpdates = updates.filter(candidate => candidate.staffId === staff.id);
        if (!staffUpdates.length) return staff;
        touched.add(staff.id);
        replaced += 1;
        // On a merged staff (e.g. S+A) a traced row only replaces its own voice.
        const merged = !!staff.voice2ChoirVoice || staffUpdates.some(update => update.voice === 2);
        const replacing = new Set(staffUpdates.map(update => update.voice ?? 1));
        const length = Math.max(staff.measures.length, ...staffUpdates.map(update => update.measures.length), 1);
        const measures: Measure[] = [];
        for (let index = 0; index < length; index++) {
          const existing = staff.measures[index];
          const kept = merged && existing
            ? existing.notes.filter(note => !replacing.has(note.voice === 2 ? 2 : 1))
            : [];
          const incoming = staffUpdates.flatMap(update => (update.measures[index]?.notes ?? []).map(note => {
            const next: Note = { ...note, id: note.id || genId() };
            if ((update.voice ?? 1) === 2) next.voice = 2;
            else delete next.voice;
            return next;
          }));
          const source = staffUpdates.find(update => update.measures[index])?.measures[index];
          measures.push({
            ...(existing ?? {}),
            ...(source ? { repeatStart: source.repeatStart, repeatEnd: source.repeatEnd } : {}),
            id: existing?.id ?? source?.id ?? genId(),
            notes: normalizeChordFlags([...kept, ...incoming]),
          });
        }
        return { ...staff, measures };
      }),
    }));
    const first = updates[0];
    if (first && replaced) {
      this.activeStaffId = first.staffId;
      this.resetCursor();
    }
    return replaced;
  }

  replaceStaffMeasures(staffId: string, measures: Measure[]): boolean {
    return this.replaceStaffMeasuresBatch([{ staffId, measures }]) > 0;
  }

  /** Re-key pitches after an edit elsewhere (e.g. playback preview). */
  notePitchMidi(note: Note): number {
    return noteToMidiInKey(note.noteName, note.accidental, note.octave, this.currentSheet.keySignature);
  }

  /** Lightweight patch used by drag-to-repitch previews. */
  patch(noteIds: string[], fn: (note: Note) => Note): void {
    this.edit(sheet => patchNotes(sheet, noteIds, fn));
  }
}

function groupRootId(sheet: Sheet, noteId: string): string {
  const location = locateNote(sheet, noteId);
  if (!location) return noteId;
  return groupOf(location.measure, noteId)[0]?.id ?? noteId;
}

export const app = new AppState();
