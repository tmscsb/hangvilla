import {
  type Sheet, type Note, type Staff, type Measure, type Clef, type Duration, type Accidental, type NoteName,
  type ChoirVoice,
  createNewSheet, createEmptyMeasure, createEmptyStaff, genId,
  getMeasureCapacity, durationToBeats, noteDurationBeats, measureUsedBeats, measureUsedBeatsForVoice, BEAT_EPS,
  getChordRange, noteToMidiInKey, midiToNoteInKey, normalizeChordFlags, reflowMeasuresForTimeSignature,
} from '$lib/music';
import { loadWorkspace, normalizeSheet, saveWorkspace } from '$lib/workspace-storage';
import { deleteTraceProject } from '$lib/trace-storage';

const SEGMENT_CLIPBOARD_KIND = 'hangvilla.segment';
const HISTORY_LIMIT = 100;

type HistorySnapshot = {
  sheets: Sheet[];
  currentSheetId: string;
  selectedDuration: Duration;
  isDotted: boolean;
  isRest: boolean;
  chordMode: boolean;
  activeStaffId: string | null;
  selectedNoteId: string | null;
  selectedMeasureId: string | null;
  selectedMeasureIdV2: string | null;
  selectedMeasureExplicit: boolean;
  replaceMode: boolean;
  selectedVoice: 1 | 2;
  playbackMode: 'active' | 'linked' | 'selected' | 'all';
  playbackVoiceMode: 'all' | 1 | 2;
  selectedPlaybackStaffIds: string[];
  recordMode: boolean;
};

type AddedNoteResult = {
  noteId: string;
  measureId: string;
} | null;

type TimedNoteGroup = {
  onset: number;
  duration: number;
  notes: Note[];
};

type MergeEntry = {
  onset: number;
  lane: 1 | 2;
  notes: Note[];
};

function timedMeasureGroups(notes: Note[]): TimedNoteGroup[] {
  const groups: TimedNoteGroup[] = [];
  let onset = 0;

  for (let i = 0; i < notes.length; i++) {
    const note = notes[i];
    if (!note || note.chord) continue;

    const group: Note[] = [note];
    let cursor = i + 1;
    while (cursor < notes.length && notes[cursor]?.chord) {
      group.push(notes[cursor]);
      cursor += 1;
    }

    const duration = noteDurationBeats(note);
    groups.push({ onset, duration, notes: group });
    onset += duration;
  }

  return groups;
}

function mergeMeasuresByTiming(
  measure1: Measure | undefined,
  measure2: Measure | undefined,
): Measure {
  const mergedEntries: MergeEntry[] = [
    ...timedMeasureGroups(measure1?.notes ?? []).map((group1): MergeEntry => ({
      onset: group1.onset,
      lane: 1,
      notes: group1.notes.map((note, noteIndex) => ({
        ...note,
        voice: undefined,
        chord: noteIndex === 0 ? undefined : true,
      })),
    })),
    ...timedMeasureGroups(measure2?.notes ?? []).map((group2): MergeEntry => ({
      onset: group2.onset,
      lane: 2,
      notes: group2.notes.map((note, noteIndex) => ({
        ...note,
        voice: 2 as const,
        chord: noteIndex === 0 ? undefined : true,
      })),
    })),
  ];

  const notes = mergedEntries
    .sort((a, b) => (a.onset - b.onset) || (a.lane - b.lane))
    .flatMap((entry) => entry.notes);

  return {
    id: measure1?.id ?? genId(),
    notes: normalizeChordFlags(notes),
    repeatStart: measure1?.repeatStart ?? measure2?.repeatStart,
    repeatEnd: measure1?.repeatEnd ?? measure2?.repeatEnd,
  };
}

const _workspace = loadWorkspace();
const _initial = _workspace.sheets;

class AppState {
  sheets = $state<Sheet[]>(_initial);
  currentSheetId = $state<string>(_workspace.currentSheetId);
  storageStatus = $state<'saved' | 'saving' | 'error'>('saved');
  storageError = $state<string>('');
  lastSavedAt = $state<number | null>(_workspace.updatedAt);

  selectedDuration = $state<Duration>('4');
  isDotted = $state(false);
  isRest = $state(false);
  chordMode = $state(false);
  selectedVoice = $state<1 | 2>(1);
  activeStaffId = $state<string | null>(null);
  selectedNoteId = $state<string | null>(null);
  selectedMeasureId = $state<string | null>(null);
  selectedMeasureIdV2 = $state<string | null>(null);
  selectedMeasureExplicit = $state(false);

  get activeMeasureId(): string | null {
    return this.selectedVoice === 2 ? this.selectedMeasureIdV2 : this.selectedMeasureId;
  }
  replaceMode = $state(false);

  isPlaying = $state(false);
  playingNoteId = $state<string | null>(null);
  playingNoteIds = $state<string[]>([]);
  playbackMode = $state<'active' | 'linked' | 'selected' | 'all'>('all');
  playbackVoiceMode = $state<'all' | 1 | 2>('all');
  selectedPlaybackStaffIds = $state<string[]>([]);

  hoveredMidi = $state<number | null>(null);
  sidebarOpen = $state(false);
  recordMode = $state(false);
  traceOpen = $state(false);
  segmentClipboard = $state<Measure[] | null>(null);
  undoHistory = $state<HistorySnapshot[]>([]);
  redoHistory = $state<HistorySnapshot[]>([]);
  staffDensity = $state<'tight' | 'normal' | 'loose'>(
    (typeof localStorage !== 'undefined' && (localStorage.getItem('hangvilla-density') as any)) || 'normal'
  );

  private historyDepth = 0;
  private historyBefore: HistorySnapshot | null = null;
  private historyChanged = false;

  private recordLast: {
    staffId: string;
    measureId: string;
    noteId: string;
    atMs: number;
    maxDuration: Duration;
    maxDotted: boolean;
  } | null = null;

  get currentSheet(): Sheet {
    return this.sheets.find(s => s.id === this.currentSheetId) ?? this.sheets[0];
  }

  get canUndo(): boolean {
    return this.undoHistory.length > 0;
  }

  get canRedo(): boolean {
    return this.redoHistory.length > 0;
  }

  setStaffDensity(d: 'tight' | 'normal' | 'loose'): void {
    this.staffDensity = d;
    if (typeof localStorage !== 'undefined') localStorage.setItem('hangvilla-density', d);
  }

  setRecordMode(enabled: boolean): void {
    this.recordMode = enabled;
    this.recordLast = null;
  }

  openTrace(): void {
    this.traceOpen = true;
  }

  closeTraceImage(): void {
    this.traceOpen = false;
  }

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

  selectSheet(id: string): void {
    if (!this.sheets.some(sheet => sheet.id === id)) return;
    this.currentSheetId = id;
    this.activeStaffId = this.currentSheet.staves[0]?.id ?? null;
    this.selectedNoteId = null;
    this.selectedMeasureId = null;
    this.selectedMeasureIdV2 = null;
    this.selectedMeasureExplicit = false;
    this.persistWorkspace();
  }

  private cloneSheets(sheets: Sheet[]): Sheet[] {
    return JSON.parse(JSON.stringify(sheets)) as Sheet[];
  }

  private createSnapshot(): HistorySnapshot {
    return {
      sheets: this.cloneSheets(this.sheets),
      currentSheetId: this.currentSheetId,
      selectedDuration: this.selectedDuration,
      isDotted: this.isDotted,
      isRest: this.isRest,
      chordMode: this.chordMode,
      activeStaffId: this.activeStaffId,
      selectedNoteId: this.selectedNoteId,
      selectedMeasureId: this.selectedMeasureId,
      selectedMeasureIdV2: this.selectedMeasureIdV2,
      selectedMeasureExplicit: this.selectedMeasureExplicit,
      replaceMode: this.replaceMode,
      selectedVoice: this.selectedVoice,
      playbackMode: this.playbackMode,
      playbackVoiceMode: this.playbackVoiceMode,
      selectedPlaybackStaffIds: [...this.selectedPlaybackStaffIds],
      recordMode: this.recordMode,
    };
  }

  private restoreSnapshot(snapshot: HistorySnapshot): void {
    this.sheets = this.cloneSheets(snapshot.sheets);
    this.currentSheetId = snapshot.currentSheetId;
    this.selectedDuration = snapshot.selectedDuration;
    this.isDotted = snapshot.isDotted;
    this.isRest = snapshot.isRest;
    this.chordMode = snapshot.chordMode;
    this.activeStaffId = snapshot.activeStaffId;
    this.selectedNoteId = snapshot.selectedNoteId;
    this.selectedMeasureId = snapshot.selectedMeasureId;
    this.selectedMeasureIdV2 = snapshot.selectedMeasureIdV2 ?? null;
    this.selectedMeasureExplicit = snapshot.selectedMeasureExplicit;
    this.replaceMode = snapshot.replaceMode;
    this.selectedVoice = snapshot.selectedVoice ?? 1;
    this.playbackMode = snapshot.playbackMode;
    this.playbackVoiceMode = snapshot.playbackVoiceMode ?? 'all';
    this.selectedPlaybackStaffIds = [...snapshot.selectedPlaybackStaffIds];
    this.recordMode = snapshot.recordMode;
    this.recordLast = null;
    this.isPlaying = false;
    this.playingNoteId = null;
    this.playingNoteIds = [];
    this.persistWorkspace();
  }

  private pushUndo(snapshot: HistorySnapshot): void {
    this.undoHistory = [...this.undoHistory, snapshot].slice(-HISTORY_LIMIT);
    this.redoHistory = [];
  }

  private withHistory<T>(fn: () => T): T {
    const outer = this.historyDepth === 0;
    if (outer) {
      this.historyBefore = this.createSnapshot();
      this.historyChanged = false;
    }

    this.historyDepth += 1;
    try {
      return fn();
    } finally {
      this.historyDepth -= 1;
      if (outer) {
        if (this.historyChanged && this.historyBefore) {
          this.pushUndo(this.historyBefore);
        }
        this.historyBefore = null;
        this.historyChanged = false;
      }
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
      if (this.historyChanged && this.historyBefore) {
        this.pushUndo(this.historyBefore);
      }
      this.historyBefore = null;
      this.historyChanged = false;
    }
  }

  private mut(fn: (s: Sheet[]) => Sheet[]): void {
    const before = this.createSnapshot();
    const beforeSheets = JSON.stringify(this.sheets);
    const nextSheets = fn([...this.sheets]);
    if (JSON.stringify(nextSheets) === beforeSheets) return;

    if (this.historyDepth > 0) {
      this.historyChanged = true;
    } else {
      this.pushUndo(before);
    }

    this.sheets = nextSheets;
    this.persistWorkspace();
  }

  private mutCurrent(fn: (s: Sheet) => Sheet): void {
    this.mut(sheets => sheets.map(s => s.id === this.currentSheetId ? fn(s) : s));
  }

  undo(): void {
    const previous = this.undoHistory[this.undoHistory.length - 1];
    if (!previous) return;
    const current = this.createSnapshot();
    this.undoHistory = this.undoHistory.slice(0, -1);
    this.redoHistory = [...this.redoHistory, current].slice(-HISTORY_LIMIT);
    this.restoreSnapshot(previous);
  }

  redo(): void {
    const next = this.redoHistory[this.redoHistory.length - 1];
    if (!next) return;
    const current = this.createSnapshot();
    this.redoHistory = this.redoHistory.slice(0, -1);
    this.undoHistory = [...this.undoHistory, current].slice(-HISTORY_LIMIT);
    this.restoreSnapshot(next);
  }

  private getSelectedNote(): Note | null {
    return this.getSelectedNoteLocation()?.note ?? null;
  }

  private getSelectedNoteLocation(): {
    staff: Staff;
    measure: Measure;
    measureIndex: number;
    note: Note;
    noteIndex: number;
  } | null {
    if (!this.activeStaffId || !this.selectedNoteId) return null;
    const staff = this.currentSheet.staves.find(staff => staff.id === this.activeStaffId);
    if (!staff) return null;
    for (let measureIndex = 0; measureIndex < staff.measures.length; measureIndex++) {
      const measure = staff.measures[measureIndex];
      const noteIndex = measure?.notes.findIndex(note => note.id === this.selectedNoteId) ?? -1;
      if (measure && noteIndex >= 0) {
        return { staff, measure, measureIndex, note: measure.notes[noteIndex], noteIndex };
      }
    }
    return null;
  }

  private syncInputFromNote(note: Note): void {
    this.selectedDuration = note.duration;
    this.isDotted = note.dotted;
    this.isRest = note.isRest;
    this.selectedVoice = note.voice ?? 1;
  }

  setSelectedDuration(duration: Duration): void {
    if (this.getSelectedNote()) {
      this.withHistory(() => {
        this.selectedDuration = duration;
        this.updateSelectedNoteDuration(duration, this.isDotted);
        const note = this.getSelectedNote();
        if (note) this.syncInputFromNote(note);
      });
      return;
    }
    this.selectedDuration = duration;
    this.isRest = false;
  }

  setSelectedVoice(voice: 1 | 2): void {
    if (this.selectedVoice === voice) return;
    this.selectedVoice = voice;
    this.selectedNoteId = null;
    this.selectedMeasureExplicit = false;
  }

  setDotted(dotted: boolean): void {
    if (this.getSelectedNote()) {
      this.withHistory(() => {
        this.isDotted = dotted;
        this.updateSelectedNoteDuration(this.selectedDuration, dotted);
        const note = this.getSelectedNote();
        if (note) this.syncInputFromNote(note);
      });
      return;
    }
    this.isDotted = dotted;
  }

  toggleDotted(): void {
    this.setDotted(!this.isDotted);
  }

  addSheet(title: string): void {
    const sheet = createNewSheet(title || 'Untitled');
    this.mut(s => [...s, sheet]);
    this.selectSheet(sheet.id);
  }

  duplicateSheet(id: string): void {
    const src = this.sheets.find(s => s.id === id);
    if (!src) return;
    const copy: Sheet = JSON.parse(JSON.stringify(src));
    copy.id = genId();
    copy.title = src.title + ' (copy)';
    const reassign = (obj: { id: string }) => { obj.id = genId(); };
    copy.staves.forEach(st => {
      reassign(st);
      st.measures.forEach(m => { reassign(m); m.notes.forEach(n => reassign(n)); });
    });
    this.mut(s => [...s, copy]);
  }

  deleteSheet(id: string): void {
    if (this.sheets.length <= 1) return;
    const idx = this.sheets.findIndex(s => s.id === id);
    const nextId = this.sheets[idx === 0 ? 1 : idx - 1]?.id ?? this.sheets[0].id;
    this.mut(s => s.filter(x => x.id !== id));
    if (this.currentSheetId === id) this.selectSheet(nextId);
    void deleteTraceProject(id).catch(() => { /* score deletion must still succeed if IndexedDB is unavailable */ });
  }

  renameSheet(id: string, title: string): void {
    this.mut(s => s.map(x => x.id === id ? { ...x, title } : x));
  }

  setTimeSignature(ts: [number, number]): void {
    this.mutCurrent(sheet => ({
      ...sheet,
      timeSignature: ts,
      staves: sheet.staves.map(staff => ({
        ...staff,
        measures: reflowMeasuresForTimeSignature(staff.measures, ts),
      })),
    }));

    const selected = this.getSelectedNoteLocation();
    if (selected) {
      if ((selected.note.voice ?? 1) === 2) this.selectedMeasureIdV2 = selected.measure.id;
      else this.selectedMeasureId = selected.measure.id;
    }
  }

  setKeySignature(ks: number): void {
    this.mutCurrent(s => ({ ...s, keySignature: ks }));
  }

  setTempo(bpm: number): void {
    if (!Number.isFinite(bpm)) return;
    const tempo = Math.max(20, Math.min(300, Math.trunc(bpm)));
    this.mutCurrent(s => ({ ...s, tempo }));
  }

  addStaff(clef: Clef): void {
    let addedStaffId: string | null = null;
    let firstMeasureId: string | null = null;
    this.mutCurrent(sheet => {
      const maxM = Math.max(...sheet.staves.map(st => st.measures.length), 1);
      const usedVoices = new Set(sheet.staves.flatMap(staff => (
        [staff.choirVoice, staff.voice2ChoirVoice].filter(Boolean) as ChoirVoice[]
      )));
      const choirVoice = (['soprano', 'alto', 'tenor', 'bass'] as ChoirVoice[])
        .find(voice => !usedVoices.has(voice));
      const st = createEmptyStaff(clef, choirVoice);
      while (st.measures.length < maxM) st.measures.push(createEmptyMeasure());
      addedStaffId = st.id;
      firstMeasureId = st.measures[0]?.id ?? null;

      let insertIndex = sheet.staves.length;
      const activeIndex = this.activeStaffId
        ? sheet.staves.findIndex(s => s.id === this.activeStaffId)
        : -1;
      if (activeIndex >= 0) {
        const groupId = sheet.staves[activeIndex]?.groupId;
        if (groupId) {
          let end = activeIndex;
          while (end + 1 < sheet.staves.length && sheet.staves[end + 1]?.groupId === groupId) end++;
          insertIndex = end + 1;
        } else {
          insertIndex = activeIndex + 1;
        }
      }

      const staves = [...sheet.staves];
      staves.splice(insertIndex, 0, st);
      return { ...sheet, staves };
    });
    this.activeStaffId = addedStaffId;
    this.selectedMeasureId = firstMeasureId;
    this.selectedNoteId = null;
    this.selectedMeasureExplicit = false;
  }

  removeStaff(staffId: string): void {
    this.mutCurrent(sheet => {
      return { ...sheet, staves: sheet.staves.filter(s => s.id !== staffId) };
    });
    if (this.activeStaffId === staffId) {
      this.activeStaffId = null;
      this.selectedNoteId = null;
      this.selectedMeasureId = null;
      this.selectedMeasureIdV2 = null;
      this.selectedMeasureExplicit = false;
      this.recordLast = null;
    }
    this.selectedPlaybackStaffIds = this.selectedPlaybackStaffIds.filter(id => id !== staffId);
  }

  moveStaff(staffId: string, direction: -1 | 1): void {
    this.mutCurrent(sheet => {
      const index = sheet.staves.findIndex(staff => staff.id === staffId);
      if (index < 0) return sheet;
      const staves = [...sheet.staves];

      const groupRangeAt = (at: number): { start: number; end: number } => {
        const groupId = staves[at]?.groupId;
        if (!groupId) return { start: at, end: at };

        let start = at;
        while (start > 0 && staves[start - 1].groupId === groupId) start--;

        let end = at;
        while (end < staves.length - 1 && staves[end + 1].groupId === groupId) end++;

        return { start, end };
      };

      const current = staves[index];
      const targetIndex = index + direction;
      if (!current || targetIndex < 0 || targetIndex >= staves.length) return sheet;

      if (current.groupId && staves[targetIndex]?.groupId === current.groupId) {
        const [staff] = staves.splice(index, 1);
        staves.splice(targetIndex, 0, staff);
        return { ...sheet, staves };
      }

      const movingRange = groupRangeAt(index);
      const moving = staves.splice(movingRange.start, movingRange.end - movingRange.start + 1);
      const neighborIndex = direction < 0 ? movingRange.start - 1 : movingRange.start;
      if (neighborIndex < 0 || neighborIndex >= staves.length) return sheet;

      const neighborRange = groupRangeAt(neighborIndex);
      const insertIndex = direction < 0 ? neighborRange.start : neighborRange.end + 1;
      staves.splice(insertIndex, 0, ...moving);
      return { ...sheet, staves };
    });
    this.activeStaffId = staffId;
  }

  setStaffVoice(staffId: string, choirVoice: ChoirVoice | undefined): void {
    this.mutCurrent(sheet => ({
      ...sheet,
      staves: sheet.staves.map(staff => staff.id === staffId ? { ...staff, choirVoice } : staff),
    }));
  }

  soloStaff(staffId: string): void {
    if (!this.currentSheet.staves.some(staff => staff.id === staffId)) return;
    this.selectedPlaybackStaffIds = [staffId];
    this.playbackMode = 'selected';
    this.playbackVoiceMode = 'all';
    this.activeStaffId = staffId;
  }

  soloChoirVoice(choirVoice: ChoirVoice): void {
    const primaryStaffIds = this.currentSheet.staves
      .filter(staff => staff.choirVoice === choirVoice)
      .map(staff => staff.id);
    const secondaryStaffIds = this.currentSheet.staves
      .filter(staff => staff.voice2ChoirVoice === choirVoice)
      .map(staff => staff.id);
    const staffIds = [...new Set([...primaryStaffIds, ...secondaryStaffIds])];
    if (!staffIds.length) return;
    this.selectedPlaybackStaffIds = staffIds;
    this.playbackMode = 'selected';
    this.playbackVoiceMode = primaryStaffIds.length && secondaryStaffIds.length
      ? 'all'
      : secondaryStaffIds.length ? 2 : 1;
    this.activeStaffId = staffIds[0];
  }

  playFullChoir(): void {
    this.selectedPlaybackStaffIds = [];
    this.playbackMode = 'all';
    this.playbackVoiceMode = 'all';
  }

  togglePlaybackStaff(staffId: string): void {
    const selected = new Set(this.selectedPlaybackStaffIds);
    if (selected.has(staffId)) selected.delete(staffId);
    else selected.add(staffId);
    this.selectedPlaybackStaffIds = [...selected];
    this.playbackMode = 'selected';
  }

  isPlaybackStaffSelected(staffId: string): boolean {
    return this.selectedPlaybackStaffIds.includes(staffId);
  }

  resolvePlaybackStaffIds(): string[] {
    const sheet = this.currentSheet;
    const valid = new Set(sheet.staves.map(s => s.id));
    const active = this.activeStaffId && valid.has(this.activeStaffId)
      ? this.activeStaffId
      : sheet.staves[0]?.id;
    if (!active) return [];

    if (this.playbackMode === 'all') return sheet.staves.map(s => s.id);
    if (this.playbackMode === 'selected') {
      const selected = this.selectedPlaybackStaffIds.filter(id => valid.has(id));
      return selected.length ? selected : [active];
    }
    if (this.playbackMode === 'linked') {
      const staff = sheet.staves.find(s => s.id === active);
      if (staff?.groupId) return sheet.staves.filter(s => s.groupId === staff.groupId).map(s => s.id);
    }
    return [active];
  }

  connectStaves(id1: string, id2: string): void {
    this.mutCurrent(sheet => {
      const s1 = sheet.staves.find(s => s.id === id1);
      const s2 = sheet.staves.find(s => s.id === id2);
      if (!s1 || !s2) return sheet;
      if (s1.groupId && s1.groupId === s2.groupId) return sheet;
      const gid = s1.groupId || s2.groupId || genId();
      const oldGid2 = s2.groupId !== gid ? s2.groupId : undefined;
      return {
        ...sheet,
        staves: sheet.staves.map(s => {
          const join = s.id === id1 || (s1.groupId ? s.groupId === s1.groupId : false)
                    || s.id === id2 || (oldGid2 ? s.groupId === oldGid2 : false);
          if (!join) return s;
          return { ...s, groupId: gid };
        })
      };
    });
  }

  disconnectStaff(staffId: string): void {
    this.mutCurrent(sheet => {
      const staff = sheet.staves.find(s => s.id === staffId);
      if (!staff?.groupId) return sheet;
      const grouped = sheet.staves.filter(s => s.groupId === staff.groupId);
      return {
        ...sheet,
        staves: sheet.staves.map(s => {
          if (s.id === staffId) return { ...s, groupId: undefined };
          if (grouped.length === 2 && s.groupId === staff.groupId) return { ...s, groupId: undefined };
          return s;
        })
      };
    });
  }

  disconnectStaffGroup(staffId: string): void {
    this.mutCurrent(sheet => {
      const staff = sheet.staves.find(s => s.id === staffId);
      if (!staff?.groupId) return sheet;
      return {
        ...sheet,
        staves: sheet.staves.map(s =>
          s.groupId === staff.groupId ? { ...s, groupId: undefined } : s
        )
      };
    });
  }

  disconnectStaves(id1: string, id2: string): void {
    this.mutCurrent(sheet => {
      const i1 = sheet.staves.findIndex(s => s.id === id1);
      const i2 = sheet.staves.findIndex(s => s.id === id2);
      if (i1 < 0 || i2 < 0) return sheet;
      const a = sheet.staves[i1];
      const b = sheet.staves[i2];
      if (!a.groupId || a.groupId !== b.groupId) return sheet;

      const lo = Math.min(i1, i2);
      const hi = Math.max(i1, i2);
      const before = sheet.staves.filter((s, idx) => s.groupId === a.groupId && idx <= lo);
      const after = sheet.staves.filter((s, idx) => s.groupId === a.groupId && idx >= hi);
      const beforeGid = before.length > 1 ? genId() : undefined;
      const afterGid = after.length > 1 ? genId() : undefined;

      return {
        ...sheet,
        staves: sheet.staves.map((s, idx) => {
          if (s.groupId !== a.groupId) return s;
          if (idx <= lo) return { ...s, groupId: beforeGid };
          if (idx >= hi) return { ...s, groupId: afterGid };
          return { ...s, groupId: undefined };
        })
      };
    });
  }

  replaceSelectedNote(name: NoteName, accidental: Accidental, octave: number): void {
    const selected = this.getSelectedNoteLocation();
    if (!selected) return;
    this.replaceSelectedNoteWith({
      id: selected.note.id,
      noteName: name,
      accidental,
      octave,
      duration: this.selectedDuration,
      dotted: this.isDotted,
      isRest: false,
      ...(selected.note.voice === 2 ? { voice: 2 as const } : {}),
    });
  }

  updateSelectedNoteDuration(duration = this.selectedDuration, dotted = this.isDotted): void {
    const note = this.getSelectedNote();
    if (!note) return;
    this.replaceSelectedNoteWith({ ...note, duration, dotted });
  }

  private replaceSelectedNoteWith(replacement: Note): void {
    const selected = this.getSelectedNoteLocation();
    if (!selected || !this.activeStaffId || !this.selectedNoteId) return;
    const sid = this.activeStaffId;
    const mid = selected.measure.id;
    const nid = this.selectedNoteId;
    replacement = { ...replacement, id: nid };
    let replacementMeasureId: string | null = null;
    this.mutCurrent(sheet => {
      const staves = sheet.staves.map(staff => {
        if (staff.id !== sid) return staff;
        const cap = getMeasureCapacity(sheet.timeSignature);
        const measureIndex = staff.measures.findIndex(m => m.id === mid);
        const measure = measureIndex >= 0 ? staff.measures[measureIndex] : null;
        const selectedIndex = measure?.notes.findIndex(n => n.id === nid) ?? -1;
        if (!measure || selectedIndex < 0) return staff;
        const range = getChordRange(measure.notes, selectedIndex);
        if (durationToBeats(replacement.duration, replacement.dotted) > cap + BEAT_EPS) return staff;

        const measures = [...staff.measures];
        measures[measureIndex] = {
          ...measure,
          notes: normalizeChordFlags(measure.notes.map((n, index) => {
            if (n.id === nid) {
              return { ...replacement, chord: n.chord };
            }
            if (index >= range.start && index <= range.end) {
              return { ...n, duration: replacement.duration, dotted: replacement.dotted };
            }
            return n;
          }))
        };

        const noteVoice = (replacement.voice ?? 1) as 1 | 2;
        const reflow = this.reflowMeasuresFrom(measures, measureIndex, cap, noteVoice);
        if (!reflow) return staff;
        replacementMeasureId = reflow.measures.find(candidate =>
          candidate.notes.some(note => note.id === nid)
        )?.id ?? null;
        return { ...staff, measures: reflow.measures };
      });
      return { ...sheet, staves };
    });

    if (replacementMeasureId) {
      const noteVoice = (replacement.voice ?? 1) as 1 | 2;
      if (noteVoice === 2) this.selectedMeasureIdV2 = replacementMeasureId;
      else this.selectedMeasureId = replacementMeasureId;
    }
    const nextSelected = this.getSelectedNote();
    if (nextSelected) this.syncInputFromNote(nextSelected);
  }

  private reflowMeasuresFrom(
    measures: Measure[],
    startIndex: number,
    cap: number,
    reflowVoice: 1 | 2 = 1
  ): { measures: Measure[]; insertedMeasureIndex: number | null; removedMeasureIndexes: number[] } | null {
    const otherVoice = reflowVoice === 1 ? 2 : 1;
    const otherByRelIdx: Note[][] = measures.slice(startIndex).map(m => m.notes.filter(n => (n.voice ?? 1) === otherVoice));

    const groups: Note[][] = [];
    for (const measure of measures.slice(startIndex)) {
      const voiceNotes = measure.notes.filter(n => (n.voice ?? 1) === reflowVoice);
      let i = 0;
      while (i < voiceNotes.length) {
        if (voiceNotes[i].chord) { i++; continue; }
        const group: Note[] = [voiceNotes[i]];
        i++;
        while (i < voiceNotes.length && voiceNotes[i].chord) { group.push(voiceNotes[i]); i++; }
        if (durationToBeats(group[0].duration, group[0].dotted) > cap + BEAT_EPS) return null;
        groups.push(group);
      }
    }

    const nextMeasures: Measure[] = measures.slice(0, startIndex);
    let groupIndex = 0;
    let insertedMeasureIndex: number | null = null;

    while (groupIndex < groups.length) {
      const template = measures[nextMeasures.length] ?? createEmptyMeasure();
      if (!measures[nextMeasures.length] && insertedMeasureIndex === null) {
        insertedMeasureIndex = nextMeasures.length;
      }

      const notes: Note[] = [];
      while (groupIndex < groups.length) {
        const candidate = normalizeChordFlags([...notes, ...groups[groupIndex]]);
        if (notes.length > 0 && measureUsedBeats(candidate) > cap + BEAT_EPS) break;
        if (notes.length === 0 && measureUsedBeats(candidate) > cap + BEAT_EPS) return null;

        notes.push(...groups[groupIndex]);
        groupIndex++;
      }

      nextMeasures.push({ ...template, notes: normalizeChordFlags(notes) });
    }

    if (nextMeasures.length === 0) nextMeasures.push(createEmptyMeasure());
    for (let i = 0; i < otherByRelIdx.length; i++) {
      const other = otherByRelIdx[i];
      if (!other || other.length === 0) continue;
      const targetIdx = startIndex + i;
      while (nextMeasures.length <= targetIdx) {
        const tmpl = measures[nextMeasures.length] ?? createEmptyMeasure();
        nextMeasures.push({ ...tmpl, notes: [] });
      }
      nextMeasures[targetIdx] = { ...nextMeasures[targetIdx], notes: normalizeChordFlags([...nextMeasures[targetIdx].notes, ...other]) };
    }

    const removedMeasureIndexes: number[] = [];
    for (let index = nextMeasures.length; index < measures.length; index++) {
      removedMeasureIndexes.push(index);
    }

    return { measures: nextMeasures, insertedMeasureIndex, removedMeasureIndexes };
  }

  replaceSelectedNoteByMidi(midi: number): void {
    const { name, accidental, octave } = midiToNoteInKey(midi, this.currentSheet.keySignature);
    this.replaceSelectedNote(name, accidental, octave);
  }

  setNotePitch(
    staffId: string,
    measureId: string,
    noteId: string,
    name: NoteName,
    accidental: Accidental,
    octave: number
  ): void {
    this.withHistory(() => {
      this.mutCurrent(sheet => ({
        ...sheet,
        staves: sheet.staves.map(staff => {
          if (staff.id !== staffId) return staff;
          return {
            ...staff,
            measures: staff.measures.map(measure => {
              if (measure.id !== measureId) return measure;
              let changed = false;
              const notes = measure.notes.map(note => {
                if (note.id !== noteId || note.isRest) return note;
                const samePitch =
                  note.noteName === name &&
                  note.accidental === accidental &&
                  note.octave === octave;
                if (samePitch) {
                  return note;
                }
                changed = true;
                return { ...note, noteName: name, accidental, octave };
              });
              return changed ? { ...measure, notes } : measure;
            })
          };
        })
      }));

      const nextSelected = this.currentSheet.staves
        .find(staff => staff.id === staffId)?.measures
        .find(measure => measure.id === measureId)?.notes
        .find(note => note.id === noteId);
      if (!nextSelected) return;
      this.activeStaffId = staffId;
      this.selectedNoteId = noteId;
      this.selectedMeasureExplicit = false;
      if ((nextSelected.voice ?? 1) === 2) this.selectedMeasureIdV2 = measureId;
      else this.selectedMeasureId = measureId;
      this.syncInputFromNote(nextSelected);
    });
  }

  addNote(
    staffId: string,
    name: NoteName,
    accidental: Accidental,
    octave: number,
    options: { replaceSelection?: boolean; insertBeforeSelection?: boolean; isRest?: boolean } = {}
  ): AddedNoteResult {
    return this.withHistory(() => {
      const replaceSelection = options.replaceSelection ?? true;
      if (replaceSelection && this.selectedNoteId && this.getSelectedNoteLocation() && this.activeStaffId === staffId) {
        this.replaceSelectedNote(name, accidental, octave);
        return null;
      }
      const voice = this.selectedVoice;
      const note: Note = {
        id: genId(),
        noteName: name,
        accidental,
        octave,
        duration: this.selectedDuration,
        dotted: this.isDotted,
        isRest: options.isRest ?? this.isRest,
        ...(voice === 2 ? { voice: 2 as const } : {}),
      };
      const cursorMeasureId = this.activeStaffId === staffId
        ? (voice === 2 ? this.selectedMeasureIdV2 : this.selectedMeasureId)
        : null;
      const insertBeforeNoteId = options.insertBeforeSelection && this.activeStaffId === staffId && this.selectedNoteId
        ? this.selectedNoteId
        : null;
      this.activeStaffId = staffId;
      let addedMeasureId: string | null = null;
      this.mutCurrent(sheet => {
        const cap = getMeasureCapacity(sheet.timeSignature);
        const need = durationToBeats(note.duration, note.dotted);
        if (need > cap + BEAT_EPS) return sheet;
        const staves = sheet.staves.map(staff => {
          if (staff.id !== staffId) return staff;
          const measures = [...staff.measures];
          const foundTargetIndex = cursorMeasureId ? measures.findIndex(m => m.id === cursorMeasureId) : -1;
          const measureIndex = foundTargetIndex >= 0 ? foundTargetIndex : measures.length - 1;
          const target = measures[measureIndex];
          if (!target) {
            const newMeasure = { id: genId(), notes: [note] };
            measures.push(newMeasure);
            addedMeasureId = newMeasure.id;
          } else {
            const selectedInsertIndex = insertBeforeNoteId ? target.notes.findIndex(n => n.id === insertBeforeNoteId) : -1;
            const insertIndex = selectedInsertIndex >= 0
              ? getChordRange(target.notes, selectedInsertIndex).start
              : -1;
            if (insertIndex >= 0) {
              const notes = [...target.notes];
              notes.splice(insertIndex, 0, note);
              measures[measureIndex] = { ...target, notes: normalizeChordFlags(notes) };
              const reflow = this.reflowMeasuresFrom(measures, measureIndex, cap, voice);
              if (!reflow) return staff;
              const addedMeasure = reflow.measures.find(measure => measure.notes.some(n => n.id === note.id));
              addedMeasureId = addedMeasure?.id ?? null;
              return { ...staff, measures: reflow.measures };
            }

            if (voice === 2) {
              if (measureUsedBeatsForVoice(target.notes, 2) + need <= cap + BEAT_EPS) {
                measures[measureIndex] = { ...target, notes: [...target.notes, note] };
                addedMeasureId = target.id;
              } else {
                let found = false;
                for (let idx = measureIndex + 1; idx < measures.length; idx++) {
                  if (measureUsedBeatsForVoice(measures[idx].notes, 2) + need <= cap + BEAT_EPS) {
                    measures[idx] = { ...measures[idx], notes: [...measures[idx].notes, note] };
                    addedMeasureId = measures[idx].id;
                    found = true;
                    break;
                  }
                }
                if (!found) {
                  const newMeasure = { ...createEmptyMeasure(), notes: [note] };
                  measures.push(newMeasure);
                  addedMeasureId = newMeasure.id;
                }
              }
            } else {
              if (measureUsedBeatsForVoice(target.notes, 1) + need <= cap + BEAT_EPS) {
                const notes = [...target.notes, note];
                measures[measureIndex] = { ...target, notes };
                addedMeasureId = target.id;
              } else {
                const newMeasure = { id: genId(), notes: [note] };
                measures.splice(measureIndex + 1, 0, newMeasure);
                addedMeasureId = newMeasure.id;
              }
            }
          }
          return { ...staff, measures };
        });
        return { ...sheet, staves };
      });
      if (!addedMeasureId) return null;

      this.selectedNoteId = null;
      if (voice === 2) {
        this.selectedMeasureIdV2 = addedMeasureId;
      } else {
        this.selectedMeasureId = addedMeasureId;
      }
      this.selectedMeasureExplicit = false;
      return { noteId: note.id, measureId: addedMeasureId };
    });
  }

  addRest(staffId: string | null = this.activeStaffId, options: { insertBeforeSelection?: boolean } = {}): AddedNoteResult {
    const targetStaffId = staffId ?? this.currentSheet.staves[0]?.id ?? null;
    if (!targetStaffId) return null;
    const added = this.addNote(targetStaffId, 'C', '', 4, {
      replaceSelection: false,
      insertBeforeSelection: options.insertBeforeSelection ?? !!this.selectedNoteId,
      isRest: true,
    });
    this.isRest = true;
    if (added) {
      this.selectedNoteId = added.noteId;
      if (this.selectedVoice === 2) this.selectedMeasureIdV2 = added.measureId;
      else this.selectedMeasureId = added.measureId;
      this.selectedMeasureExplicit = false;
    }
    return added;
  }

  addNoteByMidi(staffId: string, midi: number, options: { replaceSelection?: boolean; insertBeforeSelection?: boolean } = {}): AddedNoteResult {
    if ((options.replaceSelection ?? false) && this.selectedNoteId && this.getSelectedNoteLocation() && this.activeStaffId === staffId) {
      this.replaceSelectedNoteByMidi(midi);
      return null;
    }
    const { name, accidental, octave } = midiToNoteInKey(midi, this.currentSheet.keySignature);
    return this.addNote(staffId, name, accidental, octave, { replaceSelection: false, insertBeforeSelection: options.insertBeforeSelection });
  }

  recordNoteByMidi(staffId: string, midi: number, recordedAtMs: number, options: { replaceSelection?: boolean } = {}): void {
    this.withHistory(() => {
      if (options.replaceSelection) {
        this.recordLast = null;
        this.addNoteByMidi(staffId, midi, { replaceSelection: true });
        return;
      }

      this.retimeRecordedPrevious(recordedAtMs);
      const maxDuration = this.selectedDuration;
      const maxDotted = this.isDotted;
      const added = this.addNoteByMidi(staffId, midi, { replaceSelection: false });

      if (added) {
        this.recordLast = {
          staffId,
          measureId: added.measureId,
          noteId: added.noteId,
          atMs: recordedAtMs,
          maxDuration,
          maxDotted,
        };
      } else {
        this.recordLast = null;
      }
    });
  }

  private retimeRecordedPrevious(recordedAtMs: number): void {
    const last = this.recordLast;
    if (!last) return;
    const elapsedMs = recordedAtMs - last.atMs;
    if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return;

    const elapsedBeats = (elapsedMs / 1000) * (this.currentSheet.tempo / 60);
    const inferred = this.inferRecordedDuration(elapsedBeats, last.maxDuration, last.maxDotted);

    this.mutCurrent(sheet => ({
      ...sheet,
      staves: sheet.staves.map(staff => {
        if (staff.id !== last.staffId) return staff;
        return {
          ...staff,
          measures: staff.measures.map(measure => {
            if (measure.id !== last.measureId) return measure;
            const noteIndex = measure.notes.findIndex(note => note.id === last.noteId);
            if (noteIndex < 0) return measure;
            const { start, end } = getChordRange(measure.notes, noteIndex);
            const notes = measure.notes.map((note, index) => {
              if (index < start || index > end) return note;
              return { ...note, duration: inferred.duration, dotted: inferred.dotted };
            });
            return { ...measure, notes };
          })
        };
      })
    }));
  }

  private inferRecordedDuration(
    elapsedBeats: number,
    maxDuration: Duration,
    maxDotted: boolean
  ): { duration: Duration; dotted: boolean } {
    const maxBeats = durationToBeats(maxDuration, maxDotted);
    const targetBeats = Math.max(0.25, Math.min(maxBeats, elapsedBeats));
    const candidates: Array<{ duration: Duration; dotted: boolean; beats: number }> = (['1', '2', '4', '8', '16'] as Duration[])
      .map(duration => ({ duration, dotted: false, beats: durationToBeats(duration, false) }))
      .filter(candidate => candidate.beats <= maxBeats + BEAT_EPS);

    if (maxDotted) {
      candidates.push({ duration: maxDuration, dotted: true, beats: maxBeats });
    }

    return candidates.reduce((best, candidate) => {
      const bestDistance = Math.abs(best.beats - targetBeats);
      const candidateDistance = Math.abs(candidate.beats - targetBeats);
      if (candidateDistance < bestDistance - BEAT_EPS) return candidate;
      if (Math.abs(candidateDistance - bestDistance) <= BEAT_EPS && candidate.beats < best.beats) return candidate;
      return best;
    }, candidates[0]);
  }

  addChordNoteByMidi(staffId: string, midi: number): void {
    const { name, accidental, octave } = midiToNoteInKey(midi, this.currentSheet.keySignature);
    this.addChordNote(staffId, name, accidental, octave);
  }

  addChordNote(staffId: string, name: NoteName, accidental: Accidental, octave: number): void {
    const selected = this.getSelectedNoteLocation();
    if (this.isRest || !selected || this.activeStaffId !== staffId) return;
    const sid = staffId;
    const mid = selected.measure.id;
    const selectedId = selected.note.id;
    let addedId: string | null = null;

    this.mutCurrent(sheet => ({
      ...sheet,
      staves: sheet.staves.map(staff => {
        if (staff.id !== sid) return staff;
        return {
          ...staff,
          measures: staff.measures.map(measure => {
            if (measure.id !== mid) return measure;
            const selectedIndex = measure.notes.findIndex(note => note.id === selectedId);
            if (selectedIndex < 0) return measure;
            const { start, end } = getChordRange(measure.notes, selectedIndex);
            const root = measure.notes[start];
            if (!root || root.isRest) return measure;

            const midiValue = noteToMidiInKey(name, accidental, octave, sheet.keySignature);
            const duplicate = measure.notes
              .slice(start, end + 1)
              .some(note => !note.isRest && noteToMidiInKey(note.noteName, note.accidental, note.octave, sheet.keySignature) === midiValue);
            if (duplicate) return measure;

            const chordNote: Note = {
              id: genId(),
              noteName: name,
              accidental,
              octave,
              duration: root.duration,
              dotted: root.dotted,
              isRest: false,
              chord: true,
              ...(root.voice === 2 ? { voice: 2 as const } : {}),
            };
            const notes = [...measure.notes];
            notes.splice(end + 1, 0, chordNote);
            addedId = chordNote.id;
            return { ...measure, notes };
          })
        };
      })
    }));

    if (addedId) {
      this.selectedNoteId = addedId;
      this.selectedMeasureExplicit = false;
    }
  }

  deleteNote(staffId: string, measureId: string, noteId: string): void {
    this.withHistory(() => {
      if (this.selectedNoteId === noteId) {
        const voice = (this.getSelectedNoteLocation()?.note.voice ?? 1) as 1 | 2;
        this.selectedNoteId = null;
        if (voice === 2) this.selectedMeasureIdV2 = measureId;
        else this.selectedMeasureId = measureId;
        this.selectedMeasureExplicit = false;
      }
      this.mutCurrent(sheet => {
        const staves = sheet.staves.map(staff => {
          if (staff.id !== staffId) return staff;
          const cap = getMeasureCapacity(sheet.timeSignature);
          const measureIndex = staff.measures.findIndex(measure => measure.id === measureId);
          const measure = measureIndex >= 0 ? staff.measures[measureIndex] : null;
          if (!measure) return staff;
          const deletedNote = measure.notes.find(note => note.id === noteId);
          const reflowVoice = (deletedNote?.voice ?? 1) as 1 | 2;

          const measures = [...staff.measures];
          measures[measureIndex] = {
            ...measure,
            notes: normalizeChordFlags(measure.notes.filter(note => note.id !== noteId))
          };
          const reflow = this.reflowMeasuresFrom(measures, measureIndex, cap, reflowVoice);
          if (!reflow) return staff;
          return { ...staff, measures: reflow.measures };
        });
        return { ...sheet, staves };
      });
    });
  }

  selectNote(staffId: string, measureId: string, noteId: string): void {
    if (this.selectedNoteId === noteId) {
      this.selectedNoteId = null;
      this.selectedMeasureExplicit = false;
    } else {
      this.activeStaffId = staffId;
      this.selectedNoteId = noteId;
      this.selectedMeasureExplicit = false;
      const note = this.getSelectedNote();
      if (note) {
        this.syncInputFromNote(note);
        if ((note.voice ?? 1) === 2) this.selectedMeasureIdV2 = measureId;
        else this.selectedMeasureId = measureId;
      }
    }
  }

  selectMeasure(staffId: string, measureId: string): void {
    this.activeStaffId = staffId;
    this.selectedMeasureId = measureId;
    if (this.selectedVoice === 2) this.selectedMeasureIdV2 = measureId;
    this.selectedNoteId = null;
    this.selectedMeasureExplicit = true;
  }

  deleteSelectedNote(): void {
    if (!this.activeStaffId) return;
    if (this.selectedNoteId) {
      const selected = this.getSelectedNoteLocation();
      if (!selected) return;
      this.deleteNote(this.activeStaffId, selected.measure.id, this.selectedNoteId);
      return;
    }
    if (this.selectedMeasureExplicit && this.selectedMeasureId) {
      this.deleteSelectedMeasure();
      return;
    }
    const staff = this.currentSheet.staves.find(s => s.id === this.activeStaffId);
    const measureId = this.activeMeasureId ?? staff?.measures[staff.measures.length - 1]?.id ?? null;
    if (!measureId) return;
    const measure = staff?.measures.find(m => m.id === measureId);
    const previousNote = measure
      ? [...measure.notes].reverse().find(note => (note.voice ?? 1) === this.selectedVoice)
      : undefined;
    if (previousNote && measure) {
      this.deleteNote(this.activeStaffId, measureId, previousNote.id);
      if (this.selectedVoice === 2) this.selectedMeasureIdV2 = measure.id;
      else this.selectedMeasureId = measure.id;
      this.selectedNoteId = null;
      this.selectedMeasureExplicit = false;
      return;
    }
  }

  deleteSelectedMeasure(): void {
    if (!this.selectedMeasureId || !this.activeStaffId) return;
    const sid = this.activeStaffId;
    const mid = this.selectedMeasureId;
    let deleted = false;
    this.mutCurrent(sheet => {
      const staff = sheet.staves.find(s => s.id === sid);
      if (!staff || staff.measures.length <= 1) return sheet;
      const measureIndex = staff.measures.findIndex(m => m.id === mid);
      if (measureIndex < 0) return sheet;

      deleted = true;
      return {
        ...sheet,
        staves: sheet.staves.map(s => s.id === sid
          ? { ...s, measures: s.measures.filter((_, i) => i !== measureIndex) }
          : s)
      };
    });
    if (deleted) {
      this.selectedMeasureId = null;
      this.selectedMeasureExplicit = false;
    }
  }

  copySelectedMeasure(): string | null {
    if (!this.selectedMeasureExplicit || !this.selectedMeasureId || !this.activeStaffId) return null;
    const sid = this.activeStaffId;
    const mid = this.selectedMeasureId;
    const sheet = this.currentSheet;
    const staff = sheet.staves.find(s => s.id === sid);
    if (!staff) return null;
    const measureIndex = staff.measures.findIndex(m => m.id === mid);
    if (measureIndex < 0) return null;

    const measure = staff.measures[measureIndex];
    if (!measure) return null;

    this.segmentClipboard = [this.cloneMeasureTemplate(measure)];
    return JSON.stringify({ kind: SEGMENT_CLIPBOARD_KIND, version: 1, measures: this.segmentClipboard });
  }

  async copySelectedMeasureToClipboard(): Promise<boolean> {
    const text = this.copySelectedMeasure();
    if (!text) return false;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
      } catch { /* internal clipboard still available */ }
    }
    return true;
  }

  async pasteMeasureFromClipboard(): Promise<boolean> {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
      try {
        const text = await navigator.clipboard.readText();
        if (this.pasteMeasureFromClipboardText(text)) return true;
      } catch { /* fall back to internal clipboard */ }
    }
    return this.pasteCopiedMeasure();
  }

  pasteMeasureFromClipboardText(text: string): boolean {
    try {
      const payload = JSON.parse(text) as { kind?: string; measures?: unknown };
      if (payload.kind !== SEGMENT_CLIPBOARD_KIND || !Array.isArray(payload.measures)) return false;
      const measures = payload.measures
        .filter((measure): measure is Measure => this.isMeasureTemplate(measure))
        .map(measure => this.cloneMeasureTemplate(measure));
      if (!measures.length) return false;
      this.segmentClipboard = measures;
      return this.pasteCopiedMeasure();
    } catch {
      return false;
    }
  }

  pasteCopiedMeasure(): boolean {
    if (!this.segmentClipboard?.length || !this.selectedMeasureExplicit || !this.selectedMeasureId || !this.activeStaffId) return false;
    const sid = this.activeStaffId;
    const mid = this.selectedMeasureId;
    let pasted = false;

    this.mutCurrent(sheet => {
      const staff = sheet.staves.find(s => s.id === sid);
      if (!staff) return sheet;
      const measureIndex = staff.measures.findIndex(m => m.id === mid);
      if (measureIndex < 0) return sheet;
      const source = this.segmentClipboard![0];
      if (!source) return sheet;

      return {
        ...sheet,
        staves: sheet.staves.map(s => {
          if (s.id !== sid || !s.measures[measureIndex]) return s;
          const measures = s.measures.map((measure, index) => {
            if (index !== measureIndex) return measure;
            const copy = this.copyMeasureIntoTarget(source, measure.id);
            pasted = true;
            return copy;
          });
          return { ...s, measures };
        })
      };
    });

    if (pasted) this.selectedNoteId = null;
    return pasted;
  }

  private cloneMeasureTemplate(measure: Measure): Measure {
    return {
      ...measure,
      notes: measure.notes.map(note => ({ ...note })),
    };
  }

  private copyMeasureIntoTarget(measure: Measure, targetId: string): Measure {
    return {
      ...measure,
      id: targetId,
      notes: measure.notes.map(note => ({ ...note, id: genId() })),
    };
  }

  private isMeasureTemplate(value: unknown): value is Measure {
    if (!value || typeof value !== 'object') return false;
    const measure = value as Partial<Measure>;
    if (!Array.isArray(measure.notes)) return false;
    return measure.notes.every(note => {
      if (!note || typeof note !== 'object') return false;
      const n = note as Partial<Note>;
      return typeof n.id === 'string'
        && ['C', 'D', 'E', 'F', 'G', 'A', 'B'].includes(n.noteName ?? '')
        && ['#', 'b', 'n', ''].includes(n.accidental ?? '')
        && typeof n.octave === 'number'
        && ['1', '2', '4', '8', '16'].includes(n.duration ?? '')
        && typeof n.dotted === 'boolean'
        && typeof n.isRest === 'boolean';
    });
  }

  toggleSelectedRepeat(kind: 'start' | 'end'): void {
    if (!this.selectedMeasureExplicit || !this.selectedMeasureId || !this.activeStaffId) return;
    const sid = this.activeStaffId;
    const mid = this.selectedMeasureId;
    this.mutCurrent(sheet => {
      const staff = sheet.staves.find(s => s.id === sid);
      if (!staff) return sheet;
      const measureIndex = staff.measures.findIndex(m => m.id === mid);
      if (measureIndex < 0) return sheet;
      const current = staff.measures[measureIndex];
      const nextValue = kind === 'start' ? !current.repeatStart : !current.repeatEnd;

      return {
        ...sheet,
        staves: sheet.staves.map(s => {
          if (s.id !== sid || !s.measures[measureIndex]) return s;
          return {
            ...s,
            measures: s.measures.map((m, i) => {
              if (i !== measureIndex) return m;
              return kind === 'start'
                ? { ...m, repeatStart: nextValue || undefined }
                : { ...m, repeatEnd: nextValue || undefined };
            })
          };
        })
      };
    });
  }

  insertEmptyMeasureAfterSelected(): void {
    if (!this.selectedMeasureExplicit || !this.selectedMeasureId || !this.activeStaffId) return;
    const sid = this.activeStaffId;
    const mid = this.selectedMeasureId;
    let newMeasureId: string | null = null;
    this.mutCurrent(sheet => {
      const staff = sheet.staves.find(s => s.id === sid);
      if (!staff) return sheet;
      const measureIndex = staff.measures.findIndex(m => m.id === mid);
      if (measureIndex < 0) return sheet;
      const newMeasure = createEmptyMeasure();
      newMeasureId = newMeasure.id;
      const measures = [...staff.measures];
      measures.splice(measureIndex + 1, 0, newMeasure);
      return { ...sheet, staves: sheet.staves.map(s => s.id === sid ? { ...s, measures } : s) };
    });
    if (newMeasureId) {
      this.selectedMeasureId = newMeasureId;
      this.selectedMeasureExplicit = true;
      this.selectedNoteId = null;
    }
  }

  mergeStaffs(staffId1: string, staffId2: string): void {
    this.mutCurrent(sheet => {
      const i1 = sheet.staves.findIndex(s => s.id === staffId1);
      const i2 = sheet.staves.findIndex(s => s.id === staffId2);
      if (i1 < 0 || i2 !== i1 + 1) return sheet;
      const s1 = sheet.staves[i1];
      const s2 = sheet.staves[i2];
      if (!s1 || !s2) return sheet;
      const merged: Staff = {
        ...s1,
        measures: [...s1.measures, ...s2.measures],
        splitAt: s1.measures.length,
        splitClef: s2.clef,
      };
      return {
        ...sheet,
        staves: sheet.staves
          .map((s, i) => i === i1 ? merged : s)
          .filter((_, i) => i !== i2),
      };
    });
    this.activeStaffId = staffId1;
    this.selectedMeasureId = null;
    this.selectedMeasureIdV2 = null;
    this.selectedNoteId = null;
    this.selectedMeasureExplicit = false;
    this.selectedPlaybackStaffIds = this.selectedPlaybackStaffIds.filter(id => id !== staffId2);
  }

  splitStaff(staffId: string): void {
    this.mutCurrent(sheet => {
      const index = sheet.staves.findIndex(s => s.id === staffId);
      if (index < 0) return sheet;
      const staff = sheet.staves[index];
      if (!staff || staff.splitAt === undefined) return sheet;
      const splitAt = staff.splitAt;
      const part1Measures = staff.measures.slice(0, splitAt);
      const part2Measures = staff.measures.slice(splitAt);
      const staff1: Staff = {
        ...staff,
        measures: part1Measures.length ? part1Measures : [createEmptyMeasure()],
        splitAt: undefined,
        splitClef: undefined,
      };
      const staff2: Staff = {
        id: genId(),
        clef: staff.splitClef ?? staff.clef,
        measures: part2Measures.length ? part2Measures : [createEmptyMeasure()],
      };
      const staves = [...sheet.staves];
      staves.splice(index, 1, staff1, staff2);
      return { ...sheet, staves };
    });
    this.selectedMeasureId = null;
    this.selectedMeasureIdV2 = null;
    this.selectedNoteId = null;
    this.selectedMeasureExplicit = false;
  }

  mergeStavesAsVoices(staffId1: string, staffId2: string): void {
    this.mutCurrent(sheet => {
      const i1 = sheet.staves.findIndex(s => s.id === staffId1);
      const i2 = sheet.staves.findIndex(s => s.id === staffId2);
      if (i1 < 0 || i2 !== i1 + 1) return sheet;
      const s1 = sheet.staves[i1];
      const s2 = sheet.staves[i2];
      if (!s1 || !s2) return sheet;

      const maxLen = Math.max(s1.measures.length, s2.measures.length);
      const mergedMeasures: Measure[] = [];
      for (let i = 0; i < maxLen; i++) {
        mergedMeasures.push(
          mergeMeasuresByTiming(s1.measures[i], s2.measures[i])
        );
      }

      const merged: Staff = {
        ...s1,
        groupId: undefined,
        splitAt: undefined,
        splitClef: undefined,
        measures: mergedMeasures,
        voice2Clef: s2.clef,
        voice2ChoirVoice: s2.choirVoice,
      };
      return {
        ...sheet,
        staves: sheet.staves.map((s, i) => i === i1 ? merged : s).filter((_, i) => i !== i2),
      };
    });
    this.activeStaffId = staffId1;
    this.selectedMeasureId = null;
    this.selectedNoteId = null;
    this.selectedMeasureExplicit = false;
    const hadSecondSelected = this.selectedPlaybackStaffIds.includes(staffId2);
    const selectedPlayback = new Set(this.selectedPlaybackStaffIds.filter(id => id !== staffId2));
    if (hadSecondSelected) selectedPlayback.add(staffId1);
    this.selectedPlaybackStaffIds = [...selectedPlayback];
  }

  splitStaffVoices(staffId: string): void {
    this.mutCurrent(sheet => {
      const index = sheet.staves.findIndex(s => s.id === staffId);
      if (index < 0) return sheet;
      const staff = sheet.staves[index];
      if (!staff) return sheet;
      if (!staff.voice2Clef && !staff.measures.some(m => m.notes.some(n => n.voice === 2))) return sheet;

      const v1Measures: Measure[] = staff.measures.map(m => ({
        ...m,
        notes: normalizeChordFlags(
          m.notes.filter(n => (n.voice ?? 1) === 1).map(n => ({ ...n, voice: undefined }))
        ),
      }));

      const v2Measures: Measure[] = staff.measures.map(m => ({
        id: genId(),
        notes: normalizeChordFlags(
          m.notes.filter(n => n.voice === 2).map(n => ({ ...n, id: genId(), voice: undefined }))
        ),
        repeatStart: m.repeatStart,
        repeatEnd: m.repeatEnd,
      }));

      const staff1: Staff = {
        ...staff,
        measures: v1Measures,
        voice2Clef: undefined,
        voice2ChoirVoice: undefined,
      };
      const staff2: Staff = {
        id: genId(),
        clef: staff.voice2Clef ?? 'bass',
        choirVoice: staff.voice2ChoirVoice,
        measures: v2Measures,
      };
      const staves = [...sheet.staves];
      staves.splice(index, 1, staff1, staff2);
      return { ...sheet, staves };
    });
    this.selectedMeasureId = null;
    this.selectedNoteId = null;
    this.selectedMeasureExplicit = false;
    this.selectedVoice = 1;
  }

  replaceStaffMeasures(staffId: string, measures: Measure[]): boolean {
    const nextMeasures = measures.length
      ? measures.map(measure => ({
          ...measure,
          id: measure.id || genId(),
          notes: normalizeChordFlags(measure.notes.map(note => ({ ...note, id: note.id || genId() }))),
        }))
      : [createEmptyMeasure()];
    let replaced = false;

    this.mutCurrent(sheet => {
      if (!sheet.staves.some(staff => staff.id === staffId)) return sheet;
      replaced = true;
      return {
        ...sheet,
        staves: sheet.staves.map(staff => staff.id === staffId
          ? { ...staff, measures: nextMeasures }
          : staff)
      };
    });

    if (replaced) {
      this.activeStaffId = staffId;
      this.selectedMeasureId = nextMeasures[nextMeasures.length - 1]?.id ?? null;
      this.selectedNoteId = null;
      this.selectedMeasureExplicit = false;
    }

    return replaced;
  }

  replaceStaffMeasuresBatch(updates: Array<{ staffId: string; measures: Measure[] }>): number {
    const normalized = new Map<string, Measure[]>();
    for (const update of updates) {
      normalized.set(update.staffId, update.measures.length
        ? update.measures.map(measure => ({
            ...measure,
            id: measure.id || genId(),
            notes: normalizeChordFlags(measure.notes.map(note => ({ ...note, id: note.id || genId() }))),
          }))
        : [createEmptyMeasure()]);
    }

    let replaced = 0;
    this.mutCurrent(sheet => ({
      ...sheet,
      staves: sheet.staves.map(staff => {
        const measures = normalized.get(staff.id);
        if (!measures) return staff;
        replaced += 1;
        return { ...staff, measures };
      }),
    }));

    const first = updates.find(update => normalized.has(update.staffId));
    if (first && replaced) {
      this.activeStaffId = first.staffId;
      const measures = normalized.get(first.staffId) ?? [];
      this.selectedMeasureId = measures[0]?.id ?? null;
      this.selectedMeasureIdV2 = null;
      this.selectedNoteId = null;
      this.selectedMeasureExplicit = false;
    }
    return replaced;
  }

  exportSheet(id: string): string {
    return JSON.stringify(this.sheets.find(s => s.id === id), null, 2);
  }

  importSheet(json: string): void {
    try {
      const sheet = normalizeSheet(JSON.parse(json), 'Imported score');
      sheet.id = genId();
      this.mut(s => [...s, sheet]);
      this.selectSheet(sheet.id);
    } catch { /* ignore */ }
  }

  importSheetObject(sheet: Sheet): void {
    const imported = normalizeSheet(sheet, sheet.title || 'Imported score');
    imported.id = genId();
    this.mut(s => [...s, imported]);
    this.selectSheet(imported.id);
    this.selectedMeasureId = null;
    this.selectedNoteId = null;
    this.selectedMeasureExplicit = false;
  }

  replaceCurrentSheet(sheet: Sheet): void {
    const currentId = this.currentSheetId;
    sheet = normalizeSheet(sheet, sheet.title || 'Imported score');
    this.mut(sheets => {
      if (!currentId || sheets.length === 0) return [sheet];
      return sheets.map(s => s.id === currentId ? sheet : s);
    });
    this.selectSheet(sheet.id);
    this.selectedMeasureId = null;
    this.selectedNoteId = null;
    this.selectedMeasureExplicit = false;
  }
}

export const app = new AppState();
