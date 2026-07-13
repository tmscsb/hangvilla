<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { app } from '$lib/state.svelte';
  import {
    CHOIR_VOICES,
    CHOIR_VOICE_LABELS,
    genId,
    noteToMidiInKey,
    type Accidental,
    type ChoirVoice,
    type Duration,
  } from '$lib/music';
  import { ensureAudioReady, playMidi } from '$lib/audio';
  import { importSourceFile } from '$lib/source-import';
  import {
    clamp01,
    createTraceProject,
    markPitch,
    normalizeTraceRow,
    rowMarksToMeasures,
    snapPointToRow,
    traceProjectToStaffUpdates,
    type TraceMark,
    type TraceProject,
    type TraceRow,
  } from '$lib/trace-project';
  import {
    loadTraceAsset,
    loadTraceProject,
    replaceTraceProject,
    saveTraceProject,
  } from '$lib/trace-storage';
  import OsmdStaffRenderer from '$lib/components/OsmdStaffRenderer.svelte';
  import ChevronLeft from '@lucide/svelte/icons/chevron-left';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import FileUp from '@lucide/svelte/icons/file-up';
  import MousePointer2 from '@lucide/svelte/icons/mouse-pointer-2';
  import Music2 from '@lucide/svelte/icons/music-2';
  import Play from '@lucide/svelte/icons/play';
  import Redo2 from '@lucide/svelte/icons/redo-2';
  import Rows3 from '@lucide/svelte/icons/rows-3';
  import Save from '@lucide/svelte/icons/save';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import Undo2 from '@lucide/svelte/icons/undo-2';
  import X from '@lucide/svelte/icons/x';
  import ZoomIn from '@lucide/svelte/icons/zoom-in';
  import ZoomOut from '@lucide/svelte/icons/zoom-out';

  type Tool = 'select' | 'row' | 'note';
  type ResizeHandle = 'nw' | 'ne' | 'sw' | 'se';
  type DragState =
    | { kind: 'draw-row'; pointerId: number; startX: number; startY: number }
    | { kind: 'move-row'; pointerId: number; rowId: string; startX: number; startY: number; original: TraceRow; before: TraceProject }
    | { kind: 'resize-row'; pointerId: number; rowId: string; startX: number; startY: number; original: TraceRow; handle: ResizeHandle; before: TraceProject }
    | { kind: 'move-mark'; pointerId: number; markId: string; before: TraceProject };

  const DURATIONS: Array<{ value: Duration; short: string }> = [
    { value: '1', short: '1' },
    { value: '2', short: '2' },
    { value: '4', short: '4' },
    { value: '8', short: '8' },
    { value: '16', short: '16' },
  ];
  const ACCIDENTALS: Array<{ value: Accidental; label: string }> = [
    { value: '', label: 'Key' },
    { value: '#', label: '♯' },
    { value: 'b', label: '♭' },
    { value: 'n', label: '♮' },
  ];

  let project = $state<TraceProject | null>(null);
  let pageUrls = $state<Record<string, string>>({});
  let pageIndex = $state(0);
  let tool = $state<Tool>('select');
  let zoom = $state(0.65);
  let selectedRowId = $state<string | null>(null);
  let selectedMarkId = $state<string | null>(null);
  let selectedVoice = $state<ChoirVoice>('soprano');
  let selectedTargetStaffId = $state('');
  let selectedDuration = $state<Duration>('4');
  let selectedAccidental = $state<Accidental>('');
  let dotMode = $state(false);
  let restMode = $state(false);
  let chordMode = $state(false);
  let loading = $state(false);
  let importing = $state(false);
  let saveStatus = $state<'idle' | 'saving' | 'saved' | 'error'>('idle');
  let message = $state('');
  let errorMessage = $state('');
  let draftRow = $state<{ x: number; y: number; width: number; height: number } | null>(null);
  let drag = $state<DragState | null>(null);
  let overlaySvg = $state<SVGSVGElement | null>(null);
  let undoHistory = $state<TraceProject[]>([]);
  let redoHistory = $state<TraceProject[]>([]);
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let saveQueue: Promise<void> = Promise.resolve();
  let dirtyRevision = 0;
  let savedRevision = 0;
  let loadGeneration = 0;

  const currentPage = $derived(project?.pages[pageIndex] ?? null);
  const currentPageUrl = $derived(currentPage ? pageUrls[currentPage.id] ?? '' : '');
  const pageRows = $derived(project?.rows.filter(row => row.pageId === currentPage?.id) ?? []);
  const selectedRow = $derived(project?.rows.find(row => row.id === selectedRowId) ?? null);
  const selectedMark = $derived(project?.marks.find(mark => mark.id === selectedMarkId) ?? null);
  const selectedRowMarks = $derived(project && selectedRow
    ? project.marks.filter(mark => mark.rowId === selectedRow.id)
    : []);
  const targetStaff = $derived(selectedRow
    ? app.currentSheet.staves.find(staff => staff.id === selectedRow.targetStaffId) ?? null
    : null);
  const previewMeasures = $derived(project && selectedRow
    ? rowMarksToMeasures(selectedRow, project.marks, app.currentSheet.timeSignature)
    : []);
  const previewStaff = $derived(targetStaff ? {
    ...targetStaff,
    measures: previewMeasures.length ? previewMeasures : targetStaff.measures.slice(0, 1),
  } : null);
  const previewSheet = $derived({
    ...app.currentSheet,
    staves: previewStaff ? [previewStaff] : [],
  });

  function cloneProject(value: TraceProject): TraceProject {
    // Svelte wraps `$state` objects in proxies, which cannot be passed directly
    // to structuredClone. Trace projects contain JSON-safe data only, so this
    // also gives history and persistence a clean, non-reactive snapshot.
    return JSON.parse(JSON.stringify(value)) as TraceProject;
  }

  function clearPageUrls(): void {
    for (const url of Object.values(pageUrls)) URL.revokeObjectURL(url);
    pageUrls = {};
  }

  async function createPageUrls(value: TraceProject, generation: number): Promise<void> {
    const urls: Record<string, string> = {};
    try {
      for (const page of value.pages) {
        const blob = await loadTraceAsset(page.assetId);
        if (!blob) throw new Error(`The saved image for page ${page.pageNumber} is missing`);
        urls[page.id] = URL.createObjectURL(blob);
      }
      if (generation !== loadGeneration) {
        for (const url of Object.values(urls)) URL.revokeObjectURL(url);
        return;
      }
      clearPageUrls();
      pageUrls = urls;
    } catch (error) {
      for (const url of Object.values(urls)) URL.revokeObjectURL(url);
      throw error;
    }
  }

  async function hydrate(sheetId: string): Promise<void> {
    const generation = ++loadGeneration;
    loading = true;
    errorMessage = '';
    message = '';
    selectedRowId = null;
    selectedMarkId = null;
    try {
      const stored = await loadTraceProject(sheetId);
      if (generation !== loadGeneration) return;
      project = stored;
      pageIndex = 0;
      undoHistory = [];
      redoHistory = [];
      if (stored) {
        await createPageUrls(stored, generation);
        const firstRow = stored.rows[0];
        if (firstRow) selectRow(firstRow);
        message = 'Reference restored from this browser';
      } else {
        untrack(clearPageUrls);
      }
    } catch (error) {
      if (generation === loadGeneration) {
        project = null;
        errorMessage = error instanceof Error ? error.message : 'Could not open the saved reference';
      }
    } finally {
      if (generation === loadGeneration) loading = false;
    }
  }

  $effect(() => {
    const open = app.traceOpen;
    const sheetId = app.currentSheetId;
    if (open) void hydrate(sheetId);
  });

  $effect(() => {
    if (!app.traceOpen) return;
    function onKeydown(event: KeyboardEvent): void {
      const element = event.target as HTMLElement;
      if (element.tagName === 'INPUT' || element.tagName === 'SELECT' || element.tagName === 'TEXTAREA') return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        event.shiftKey ? redo() : undo();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        redo();
        return;
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (selectedMarkId) {
          event.preventDefault();
          deleteSelectedMark();
        } else if (selectedRowId) {
          event.preventDefault();
          deleteSelectedRow();
        }
        return;
      }
      if (selectedMark && selectedRow && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        event.preventDefault();
        shiftSelectedPitch(event.key === 'ArrowUp' ? 1 : -1);
        return;
      }
      if (event.key === 'Escape') {
        if (tool !== 'select') tool = 'select';
        else void closeWorkspace();
      }
    }
    document.addEventListener('keydown', onKeydown, { capture: true });
    return () => document.removeEventListener('keydown', onKeydown, { capture: true });
  });

  onDestroy(() => {
    loadGeneration += 1;
    clearPageUrls();
    if (saveTimer) void flushSave();
  });

  function scheduleSave(): void {
    if (!project) return;
    dirtyRevision += 1;
    saveStatus = 'saving';
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { void flushSave(); }, 320);
  }

  async function flushSave(): Promise<void> {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (!project) return;
    const value = cloneProject(project);
    const revision = dirtyRevision;
    saveStatus = 'saving';
    const task = saveQueue
      .catch(() => undefined)
      .then(() => saveTraceProject(value));
    saveQueue = task;
    try {
      await task;
      savedRevision = Math.max(savedRevision, revision);
      saveStatus = savedRevision === dirtyRevision ? 'saved' : 'saving';
    } catch (error) {
      if (revision === dirtyRevision) {
        saveStatus = 'error';
        errorMessage = error instanceof Error ? error.message : 'Could not save the trace project';
      }
    }
  }

  async function closeWorkspace(): Promise<void> {
    await flushSave();
    app.closeTraceImage();
  }

  function setProjectWithoutHistory(next: TraceProject): void {
    project = { ...next, updatedAt: Date.now() };
  }

  function commitProject(change: (draft: TraceProject) => TraceProject): void {
    if (!project) return;
    const before = cloneProject(project);
    const next = change(cloneProject(project));
    undoHistory = [...undoHistory, before].slice(-80);
    redoHistory = [];
    setProjectWithoutHistory(next);
    scheduleSave();
  }

  function finishDragHistory(before: TraceProject): void {
    if (!project || JSON.stringify(before) === JSON.stringify(project)) return;
    undoHistory = [...undoHistory, before].slice(-80);
    redoHistory = [];
    scheduleSave();
  }

  function undo(): void {
    if (!project) return;
    const previous = undoHistory[undoHistory.length - 1];
    if (!previous) return;
    redoHistory = [...redoHistory, cloneProject(project)].slice(-80);
    undoHistory = undoHistory.slice(0, -1);
    project = cloneProject(previous);
    if (selectedRowId && !project.rows.some(row => row.id === selectedRowId)) selectedRowId = null;
    if (selectedMarkId && !project.marks.some(mark => mark.id === selectedMarkId)) selectedMarkId = null;
    scheduleSave();
  }

  function redo(): void {
    if (!project) return;
    const next = redoHistory[redoHistory.length - 1];
    if (!next) return;
    undoHistory = [...undoHistory, cloneProject(project)].slice(-80);
    redoHistory = redoHistory.slice(0, -1);
    project = cloneProject(next);
    scheduleSave();
  }

  function roleColor(voice: ChoirVoice): string {
    return {
      soprano: '#2563eb',
      alto: '#7c3aed',
      tenor: '#d97706',
      bass: '#059669',
    }[voice];
  }

  function voiceStaff(voice: ChoirVoice): string {
    return app.currentSheet.staves.find(staff => staff.choirVoice === voice)?.id
      ?? app.currentSheet.staves[0]?.id
      ?? '';
  }

  function chooseVoice(voice: ChoirVoice): void {
    selectedVoice = voice;
    selectedTargetStaffId = voiceStaff(voice);
  }

  function selectRow(row: TraceRow): void {
    selectedRowId = row.id;
    selectedMarkId = null;
    selectedVoice = row.choirVoice;
    selectedTargetStaffId = row.targetStaffId;
  }

  function pagePoint(event: PointerEvent): { x: number; y: number } | null {
    if (!overlaySvg) return null;
    const rect = overlaySvg.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return {
      x: clamp01((event.clientX - rect.left) / rect.width),
      y: clamp01((event.clientY - rect.top) / rect.height),
    };
  }

  function capturePointer(pointerId: number): void {
    if (overlaySvg && !overlaySvg.hasPointerCapture(pointerId)) overlaySvg.setPointerCapture(pointerId);
  }

  function releasePointer(pointerId: number): void {
    if (overlaySvg?.hasPointerCapture(pointerId)) overlaySvg.releasePointerCapture(pointerId);
  }

  function rowAtPoint(x: number, y: number): TraceRow | null {
    return [...pageRows].reverse().find(row =>
      x >= row.x && x <= row.x + row.width && y >= row.y && y <= row.y + row.height
    ) ?? null;
  }

  function handleStagePointerDown(event: PointerEvent): void {
    if (!project || !currentPage) return;
    const point = pagePoint(event);
    if (!point) return;

    if (tool === 'row') {
      event.preventDefault();
      capturePointer(event.pointerId);
      draftRow = { x: point.x, y: point.y, width: 0, height: 0 };
      drag = { kind: 'draw-row', pointerId: event.pointerId, startX: point.x, startY: point.y };
      return;
    }

    if (tool === 'note') {
      const row = selectedRow?.pageId === currentPage.id ? selectedRow : rowAtPoint(point.x, point.y);
      if (!row) {
        message = 'Select a row before placing notes';
        return;
      }
      if (selectedRowId !== row.id) selectRow(row);
      addMark(row, point.x, point.y);
      return;
    }

    selectedMarkId = null;
    selectedRowId = null;
  }

  function handleStagePointerMove(event: PointerEvent): void {
    const active = drag;
    if (!active || active.pointerId !== event.pointerId || !project) return;
    const point = pagePoint(event);
    if (!point) return;
    event.preventDefault();

    if (active.kind === 'draw-row') {
      draftRow = {
        x: Math.min(active.startX, point.x),
        y: Math.min(active.startY, point.y),
        width: Math.abs(point.x - active.startX),
        height: Math.abs(point.y - active.startY),
      };
      return;
    }

    if (active.kind === 'move-row') {
      const dx = point.x - active.startX;
      const dy = point.y - active.startY;
      const moved = normalizeTraceRow({
        ...active.original,
        x: Math.max(0, Math.min(1 - active.original.width, active.original.x + dx)),
        y: Math.max(0, Math.min(1 - active.original.height, active.original.y + dy)),
      });
      setProjectWithoutHistory({
        ...project,
        rows: project.rows.map(row => row.id === moved.id ? moved : row),
      });
      return;
    }

    if (active.kind === 'resize-row') {
      const left = active.original.x;
      const top = active.original.y;
      const right = left + active.original.width;
      const bottom = top + active.original.height;
      const nextLeft = active.handle.includes('w') ? point.x : left;
      const nextRight = active.handle.includes('e') ? point.x : right;
      const nextTop = active.handle.includes('n') ? point.y : top;
      const nextBottom = active.handle.includes('s') ? point.y : bottom;
      const resized = normalizeTraceRow({
        ...active.original,
        x: Math.min(nextLeft, nextRight - 0.02),
        y: Math.min(nextTop, nextBottom - 0.03),
        width: Math.max(0.02, Math.abs(nextRight - nextLeft)),
        height: Math.max(0.03, Math.abs(nextBottom - nextTop)),
      });
      setProjectWithoutHistory({
        ...project,
        rows: project.rows.map(row => row.id === resized.id ? resized : row),
      });
      return;
    }

    const mark = project.marks.find(candidate => candidate.id === active.markId);
    const row = mark ? project.rows.find(candidate => candidate.id === mark.rowId) : null;
    if (!mark || !row) return;
    const snapped = snapPointToRow(row, point.x, point.y);
    setProjectWithoutHistory({
      ...project,
      marks: project.marks.map(candidate => candidate.id === mark.id ? {
        ...candidate,
        x: snapped.x,
        y: candidate.isRest ? row.y + row.height * 0.5 : snapped.y,
        staffStep: snapped.staffStep,
      } : candidate),
    });
  }

  function handleStagePointerUp(event: PointerEvent): void {
    const active = drag;
    if (!active || active.pointerId !== event.pointerId) return;
    releasePointer(event.pointerId);

    if (active.kind === 'draw-row') {
      const rectangle = draftRow;
      draftRow = null;
      drag = null;
      if (!project || !currentPage || !rectangle || rectangle.width < 0.04 || rectangle.height < 0.035) {
        message = 'Draw a wider rectangle around the five staff lines';
        return;
      }
      const targetStaffId = selectedTargetStaffId || voiceStaff(selectedVoice);
      if (!targetStaffId) {
        errorMessage = 'Add a destination staff before drawing a source row';
        return;
      }
      const row: TraceRow = normalizeTraceRow({
        id: genId(),
        pageId: currentPage.id,
        ...rectangle,
        choirVoice: selectedVoice,
        clef: selectedVoice === 'bass' ? 'bass' : 'treble',
        targetStaffId,
      });
      commitProject(value => ({ ...value, rows: [...value.rows, row] }));
      selectRow(row);
      tool = 'note';
      message = `${CHOIR_VOICE_LABELS[row.choirVoice]} row added. Click notes from left to right.`;
      return;
    }

    drag = null;
    finishDragHistory(active.before);
  }

  function beginRowMove(event: PointerEvent, row: TraceRow): void {
    // In note mode the row is the click target, but the stage owns note
    // creation. Let the event bubble so handleStagePointerDown can add it.
    if (tool === 'note') return;
    event.stopPropagation();
    if (tool !== 'select' || !project) {
      selectRow(row);
      return;
    }
    const point = pagePoint(event);
    if (!point) return;
    selectRow(row);
    capturePointer(event.pointerId);
    drag = {
      kind: 'move-row',
      pointerId: event.pointerId,
      rowId: row.id,
      startX: point.x,
      startY: point.y,
      original: cloneProject(project).rows.find(candidate => candidate.id === row.id)!,
      before: cloneProject(project),
    };
  }

  function beginRowResize(event: PointerEvent, row: TraceRow, handle: ResizeHandle): void {
    if (tool !== 'select') return;
    event.stopPropagation();
    if (!project) return;
    selectRow(row);
    const point = pagePoint(event);
    if (!point) return;
    tool = 'select';
    capturePointer(event.pointerId);
    drag = {
      kind: 'resize-row',
      pointerId: event.pointerId,
      rowId: row.id,
      startX: point.x,
      startY: point.y,
      original: cloneProject(project).rows.find(candidate => candidate.id === row.id)!,
      handle,
      before: cloneProject(project),
    };
  }

  function beginMarkMove(event: PointerEvent, mark: TraceMark): void {
    event.stopPropagation();
    if (!project) return;
    selectedMarkId = mark.id;
    selectedRowId = mark.rowId;
    selectedDuration = mark.duration;
    selectedAccidental = mark.accidental;
    dotMode = mark.dotted;
    restMode = mark.isRest;
    chordMode = !!mark.chord;
    if (tool === 'row') return;
    capturePointer(event.pointerId);
    drag = { kind: 'move-mark', pointerId: event.pointerId, markId: mark.id, before: cloneProject(project) };
  }

  function addMark(row: TraceRow, x: number, y: number): void {
    const snapped = snapPointToRow(row, x, y);
    const mark: TraceMark = {
      id: genId(),
      rowId: row.id,
      x: snapped.x,
      y: restMode ? row.y + row.height * 0.5 : snapped.y,
      staffStep: snapped.staffStep,
      duration: selectedDuration,
      dotted: dotMode,
      isRest: restMode,
      accidental: restMode ? '' : selectedAccidental,
      chord: chordMode && !restMode,
    };
    commitProject(value => ({ ...value, marks: [...value.marks, mark] }));
    selectedMarkId = mark.id;
    message = restMode ? 'Rest added' : `${markLabel(row, mark)} added`;
    if (!restMode) void audition(row, mark);
  }

  async function audition(row: TraceRow, mark: TraceMark): Promise<void> {
    if (mark.isRest) return;
    const pitch = markPitch(row, mark);
    await ensureAudioReady();
    playMidi(noteToMidiInKey(pitch.noteName, mark.accidental, pitch.octave, app.currentSheet.keySignature), 0.5);
  }

  function accidentalLabel(accidental: Accidental): string {
    return accidental === '#' ? '♯' : accidental === 'b' ? '♭' : accidental === 'n' ? '♮' : '';
  }

  function markLabel(row: TraceRow, mark: TraceMark): string {
    if (mark.isRest) return 'Rest';
    const pitch = markPitch(row, mark);
    return `${pitch.noteName}${accidentalLabel(mark.accidental)}${pitch.octave}`;
  }

  function updateSelectedMark(patch: Partial<TraceMark>): void {
    if (!selectedMarkId) return;
    commitProject(value => ({
      ...value,
      marks: value.marks.map(mark => mark.id === selectedMarkId ? { ...mark, ...patch } : mark),
    }));
  }

  function chooseDuration(duration: Duration): void {
    selectedDuration = duration;
    if (selectedMark) updateSelectedMark({ duration });
  }

  function chooseAccidental(accidental: Accidental): void {
    selectedAccidental = accidental;
    if (selectedMark && !selectedMark.isRest) updateSelectedMark({ accidental });
  }

  function toggleDot(): void {
    dotMode = !dotMode;
    if (selectedMark) updateSelectedMark({ dotted: dotMode });
  }

  function toggleRest(): void {
    restMode = !restMode;
    if (selectedMark) updateSelectedMark({ isRest: restMode, chord: false, accidental: restMode ? '' : selectedAccidental });
  }

  function toggleChord(): void {
    chordMode = !chordMode;
    if (selectedMark && !selectedMark.isRest) updateSelectedMark({ chord: chordMode });
  }

  function shiftSelectedPitch(amount: number): void {
    if (!project || !selectedMark || !selectedRow || selectedMark.isRest) return;
    const staffStep = Math.max(-8, Math.min(16, selectedMark.staffStep + amount));
    const snapped = snapPointToRow(
      selectedRow,
      selectedMark.x,
      selectedRow.y + selectedRow.height * 0.8 - staffStep * selectedRow.height * 0.075,
    );
    updateSelectedMark({ staffStep, y: snapped.y });
    const next = { ...selectedMark, staffStep, y: snapped.y };
    void audition(selectedRow, next);
  }

  function deleteSelectedMark(): void {
    if (!selectedMarkId) return;
    commitProject(value => ({ ...value, marks: value.marks.filter(mark => mark.id !== selectedMarkId) }));
    selectedMarkId = null;
    message = 'Note removed';
  }

  function deleteSelectedRow(): void {
    if (!selectedRowId) return;
    const rowId = selectedRowId;
    commitProject(value => ({
      ...value,
      rows: value.rows.filter(row => row.id !== rowId),
      marks: value.marks.filter(mark => mark.rowId !== rowId),
    }));
    selectedRowId = null;
    selectedMarkId = null;
    message = 'Source row removed';
  }

  function updateSelectedRow(patch: Partial<TraceRow>): void {
    if (!selectedRowId) return;
    commitProject(value => ({
      ...value,
      rows: value.rows.map(row => row.id === selectedRowId ? normalizeTraceRow({ ...row, ...patch }) : row),
    }));
  }

  async function handleImport(event: Event): Promise<void> {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file || importing) return;
    importing = true;
    errorMessage = '';
    message = file.type === 'application/pdf' ? 'Rendering PDF pages locally…' : 'Preparing image…';
    try {
      await flushSave();
      const imported = await importSourceFile(file);
      const pages = imported.pages.map(({ blob: _blob, ...page }) => page);
      const next = createTraceProject(app.currentSheetId, imported.name, imported.type, pages);
      await replaceTraceProject(next, imported.pages.map(page => ({ id: page.assetId, blob: page.blob })));
      clearPageUrls();
      pageUrls = Object.fromEntries(imported.pages.map(page => [page.id, URL.createObjectURL(page.blob)]));
      project = next;
      pageIndex = 0;
      selectedRowId = null;
      selectedMarkId = null;
      selectedVoice = 'soprano';
      selectedTargetStaffId = voiceStaff('soprano');
      undoHistory = [];
      redoHistory = [];
      dirtyRevision = 0;
      savedRevision = 0;
      tool = 'row';
      saveStatus = 'saved';
      message = `${imported.pages.length} page${imported.pages.length === 1 ? '' : 's'} ready. Draw the first staff row.`;
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : 'Could not import this source';
      message = '';
    } finally {
      importing = false;
      input.value = '';
    }
  }

  async function applyToSheet(): Promise<void> {
    if (!project) return;
    const validStaffIds = new Set(app.currentSheet.staves.map(staff => staff.id));
    const updates = traceProjectToStaffUpdates(project, app.currentSheet.timeSignature)
      .filter(update => validStaffIds.has(update.staffId));
    if (!updates.length) {
      errorMessage = 'Place at least one note in a row assigned to this score';
      return;
    }
    const count = app.replaceStaffMeasuresBatch(updates);
    await flushSave();
    errorMessage = '';
    message = `${count} choir row${count === 1 ? '' : 's'} applied to the score. Use Undo in the editor to restore the previous notes.`;
  }

  function goToPage(nextIndex: number): void {
    const activeProject = project;
    if (!activeProject) return;
    pageIndex = Math.max(0, Math.min(activeProject.pages.length - 1, nextIndex));
    selectedRowId = activeProject.rows.find(row => row.pageId === activeProject.pages[pageIndex]?.id)?.id ?? null;
    selectedMarkId = null;
  }
</script>

{#if app.traceOpen}
  <div class="trace-backdrop" role="presentation">
    <div class="trace-workspace" role="dialog" aria-modal="true" aria-labelledby="trace-title">
      <header class="trace-header">
        <div class="trace-heading">
          <div class="trace-logo"><Music2 size={17} strokeWidth={2} /></div>
          <div>
            <h2 id="trace-title">Manual reference tracing</h2>
            <p>{project?.sourceName ?? 'Import a scan and trace it on your terms'}</p>
          </div>
        </div>

        {#if project}
          <div class="page-control" aria-label="Source page">
            <button class="icon-button" onclick={() => goToPage(pageIndex - 1)} disabled={pageIndex === 0} aria-label="Previous page"><ChevronLeft size={16} /></button>
            <span>Page {pageIndex + 1} / {project.pages.length}</span>
            <button class="icon-button" onclick={() => goToPage(pageIndex + 1)} disabled={pageIndex >= project.pages.length - 1} aria-label="Next page"><ChevronRight size={16} /></button>
          </div>
        {/if}

        <div class="header-actions">
          {#if project}
            <span class:save-error={saveStatus === 'error'} class="save-state">
              <Save size={13} /> {saveStatus === 'saving' ? 'Saving…' : saveStatus === 'error' ? 'Save failed' : 'Saved locally'}
            </span>
          {/if}
          <label class="button button-secondary" class:disabled={importing}>
            <FileUp size={15} />
            {project ? 'Replace source' : 'Choose image or PDF'}
            <input type="file" accept="image/png,image/jpeg,image/webp,application/pdf,.pdf" onchange={handleImport} disabled={importing} />
          </label>
          <button class="icon-button close-button" onclick={closeWorkspace} aria-label="Close trace workspace"><X size={18} /></button>
        </div>
      </header>

      {#if loading}
        <div class="workspace-empty"><span class="spinner"></span><p>Opening saved reference…</p></div>
      {:else if !project}
        <div class="workspace-empty">
          <div class="empty-icon"><FileUp size={26} /></div>
          <h3>Add the score you want to copy</h3>
          <p>Use a PNG, JPEG, WebP, or PDF. It stays in this browser and no note recognition runs.</p>
          <label class="button button-primary button-large" class:disabled={importing}>
            <FileUp size={17} /> {importing ? 'Preparing source…' : 'Choose image or PDF'}
            <input type="file" accept="image/png,image/jpeg,image/webp,application/pdf,.pdf" onchange={handleImport} disabled={importing} />
          </label>
          {#if errorMessage}<p class="error-banner">{errorMessage}</p>{/if}
        </div>
      {:else}
        <div class="trace-body">
          <aside class="trace-sidebar">
            <section class="step-card">
              <div class="step-heading"><span>1</span><div><h3>Source</h3><p>{project.pages.length} local page{project.pages.length === 1 ? '' : 's'}</p></div></div>
              <div class="zoom-row">
                <button class="icon-button" onclick={() => { zoom = Math.max(0.3, zoom - 0.1); }} aria-label="Zoom out"><ZoomOut size={15} /></button>
                <span>{Math.round(zoom * 100)}%</span>
                <button class="icon-button" onclick={() => { zoom = Math.min(1.8, zoom + 0.1); }} aria-label="Zoom in"><ZoomIn size={15} /></button>
              </div>
            </section>

            <section class="step-card">
              <div class="step-heading"><span>2</span><div><h3>Place choir rows</h3><p>Draw around the five staff lines</p></div></div>
              <div class="voice-grid">
                {#each CHOIR_VOICES as voice}
                  <button
                    class:active={selectedVoice === voice}
                    style={`--voice-color:${roleColor(voice)}`}
                    onclick={() => chooseVoice(voice)}
                  >{CHOIR_VOICE_LABELS[voice]}</button>
                {/each}
              </div>
              <button class="button button-primary full-button" class:active={tool === 'row'} onclick={() => { tool = 'row'; selectedMarkId = null; }}>
                <Rows3 size={15} /> Draw a row
              </button>

              {#if pageRows.length}
                <div class="row-list">
                  {#each pageRows as row, index}
                    <button
                      class:active={row.id === selectedRowId}
                      onclick={() => { selectRow(row); tool = 'select'; }}
                      style={`--voice-color:${roleColor(row.choirVoice)}`}
                    >
                      <span class="voice-dot"></span>
                      <span>{CHOIR_VOICE_LABELS[row.choirVoice]} row {index + 1}</span>
                      <small>{project.marks.filter(mark => mark.rowId === row.id).length} notes</small>
                    </button>
                  {/each}
                </div>
              {/if}

              {#if selectedRow}
                <div class="row-settings">
                  <label>Voice
                    <select
                      value={selectedRow.choirVoice}
                      onchange={(event) => {
                        const choirVoice = event.currentTarget.value as ChoirVoice;
                        selectedVoice = choirVoice;
                        const targetStaffId = voiceStaff(choirVoice);
                        selectedTargetStaffId = targetStaffId;
                        updateSelectedRow({
                          choirVoice,
                          clef: choirVoice === 'bass' ? 'bass' : 'treble',
                          targetStaffId,
                        });
                      }}
                    >
                      {#each CHOIR_VOICES as voice}
                        <option value={voice}>{CHOIR_VOICE_LABELS[voice]}</option>
                      {/each}
                    </select>
                  </label>
                  <label>Destination
                    <select value={selectedRow.targetStaffId} onchange={(event) => updateSelectedRow({ targetStaffId: event.currentTarget.value })}>
                      {#each app.currentSheet.staves as staff, index}
                        <option value={staff.id}>{staff.choirVoice ? CHOIR_VOICE_LABELS[staff.choirVoice] : `Staff ${index + 1}`}</option>
                      {/each}
                    </select>
                  </label>
                  <label>Clef
                    <select value={selectedRow.clef} onchange={(event) => updateSelectedRow({ clef: event.currentTarget.value as 'treble' | 'bass' })}>
                      <option value="treble">Treble</option>
                      <option value="bass">Bass</option>
                    </select>
                  </label>
                  <button class="danger-link" onclick={deleteSelectedRow}><Trash2 size={13} /> Remove row</button>
                </div>
              {/if}
            </section>

            <section class="step-card" class:muted-step={!selectedRow}>
              <div class="step-heading"><span>3</span><div><h3>Place notes</h3><p>{selectedRow ? `${CHOIR_VOICE_LABELS[selectedRow.choirVoice]} · ${selectedRowMarks.length} placed` : 'Select a row first'}</p></div></div>
              <button class="button button-primary full-button" class:active={tool === 'note'} disabled={!selectedRow} onclick={() => { tool = 'note'; }}>
                <Music2 size={15} /> Place notes
              </button>
              <div class="control-label">Duration</div>
              <div class="segmented five">
                {#each DURATIONS as duration}
                  <button class:active={selectedDuration === duration.value} onclick={() => chooseDuration(duration.value)}>{duration.short}</button>
                {/each}
              </div>
              <div class="control-label">Accidental</div>
              <div class="segmented four">
                {#each ACCIDENTALS as accidental}
                  <button class:active={selectedAccidental === accidental.value} onclick={() => chooseAccidental(accidental.value)}>{accidental.label}</button>
                {/each}
              </div>
              <div class="toggle-grid">
                <button class:active={dotMode} onclick={toggleDot}>Dotted</button>
                <button class:active={restMode} onclick={toggleRest}>Rest</button>
                <button class:active={chordMode} onclick={toggleChord}>Chord</button>
              </div>
              {#if selectedMark && selectedRow}
                <div class="selected-note-card">
                  <strong>{markLabel(selectedRow, selectedMark)}</strong>
                  <span>{selectedMark.duration}{selectedMark.dotted ? ' · dotted' : ''}{selectedMark.chord ? ' · chord' : ''}</span>
                  <div><button onclick={() => shiftSelectedPitch(1)}>Pitch ↑</button><button onclick={() => shiftSelectedPitch(-1)}>Pitch ↓</button><button onclick={deleteSelectedMark}>Delete</button></div>
                </div>
              {/if}
            </section>

            {#if previewStaff && selectedRow}
              <section class="preview-card">
                <div class="preview-heading"><strong>Notation preview</strong><span>{previewMeasures.length} measure{previewMeasures.length === 1 ? '' : 's'}</span></div>
                <div class="preview-scroll"><OsmdStaffRenderer staff={previewStaff} sheet={previewSheet} /></div>
              </section>
            {/if}

            <div class="sidebar-footer">
              <button class="button button-primary full-button apply-button" onclick={applyToSheet} disabled={!project.marks.length}>
                <Save size={15} /> Apply traced notes to score
              </button>
              <p>This replaces notes only in destination rows. The editor’s Undo restores them.</p>
            </div>
          </aside>

          <main class="canvas-area">
            <div class="canvas-toolbar">
              <div class="tool-group" aria-label="Canvas tool">
                <button class:active={tool === 'select'} onclick={() => { tool = 'select'; }}><MousePointer2 size={14} /> Select</button>
                <button class:active={tool === 'row'} onclick={() => { tool = 'row'; }}><Rows3 size={14} /> Draw row</button>
                <button class:active={tool === 'note'} disabled={!selectedRow} onclick={() => { tool = 'note'; }}><Music2 size={14} /> Place notes</button>
              </div>
              <div class="history-group">
                <button class="icon-button" onclick={undo} disabled={!undoHistory.length} aria-label="Undo trace change"><Undo2 size={15} /></button>
                <button class="icon-button" onclick={redo} disabled={!redoHistory.length} aria-label="Redo trace change"><Redo2 size={15} /></button>
              </div>
              <span class="canvas-hint">
                {tool === 'row' ? 'Drag around one staff row' : tool === 'note' ? 'Click a pitch; drag a note to refine it' : 'Drag rows and their corner handles'}
              </span>
              {#if selectedMark && selectedRow}
                <button class="audition-button" onclick={() => audition(selectedRow, selectedMark)} disabled={selectedMark.isRest}><Play size={13} /> Listen</button>
              {/if}
            </div>

            {#if errorMessage}<div class="error-banner canvas-banner">{errorMessage}</div>{/if}
            {#if message}<div class="status-banner canvas-banner">{message}</div>{/if}

            <div class="canvas-scroll">
              {#if currentPage && currentPageUrl}
                <div class="page-stage" style={`width:${Math.max(640, currentPage.width * zoom)}px`}>
                  <img src={currentPageUrl} alt={`Reference page ${currentPage.pageNumber}`} draggable="false" />
                  <svg
                    bind:this={overlaySvg}
                    viewBox="0 0 1 1"
                    preserveAspectRatio="none"
                    role="application"
                    aria-label="Manual staff row and note tracing canvas"
                    class:row-tool={tool === 'row'}
                    class:note-tool={tool === 'note'}
                    onpointerdown={handleStagePointerDown}
                    onpointermove={handleStagePointerMove}
                    onpointerup={handleStagePointerUp}
                    onpointercancel={handleStagePointerUp}
                  >
                    {#each pageRows as row}
                      <g
                        class="source-row"
                        class:selected={row.id === selectedRowId}
                        style={`--row-color:${roleColor(row.choirVoice)}`}
                        role="button"
                        tabindex="0"
                        aria-label={`${CHOIR_VOICE_LABELS[row.choirVoice]} source row`}
                        onpointerdown={(event) => beginRowMove(event, row)}
                        onkeydown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); selectRow(row); } }}
                      >
                        <rect class="row-hit" x={row.x} y={row.y} width={row.width} height={row.height} />
                        <rect class="row-outline" x={row.x} y={row.y} width={row.width} height={row.height} />
                        {#each [0, 1, 2, 3, 4] as line}
                          <line class="staff-guide" x1={row.x} x2={row.x + row.width} y1={row.y + row.height * (0.2 + line * 0.15)} y2={row.y + row.height * (0.2 + line * 0.15)} />
                        {/each}
                        <text class="row-label" x={row.x + 0.006} y={row.y + 0.017}>{CHOIR_VOICE_LABELS[row.choirVoice]}</text>
                        {#if row.id === selectedRowId}
                          {#each [
                            { handle: 'nw' as const, x: row.x, y: row.y },
                            { handle: 'ne' as const, x: row.x + row.width, y: row.y },
                            { handle: 'sw' as const, x: row.x, y: row.y + row.height },
                            { handle: 'se' as const, x: row.x + row.width, y: row.y + row.height },
                          ] as corner}
                            <circle
                              class="resize-handle"
                              cx={corner.x}
                              cy={corner.y}
                              r="0.007"
                              role="button"
                              tabindex="0"
                              aria-label={`Resize ${CHOIR_VOICE_LABELS[row.choirVoice]} row`}
                              onpointerdown={(event) => beginRowResize(event, row, corner.handle)}
                              onkeydown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); selectRow(row); } }}
                            />
                          {/each}
                        {/if}
                      </g>
                    {/each}

                    {#if project}
                      {#each project.marks.filter(mark => pageRows.some(row => row.id === mark.rowId)) as mark}
                        {@const row = project.rows.find(candidate => candidate.id === mark.rowId)!}
                        <g
                          class="trace-note"
                          class:selected={mark.id === selectedMarkId}
                          role="button"
                          tabindex="0"
                          aria-label={markLabel(row, mark)}
                          onpointerdown={(event) => beginMarkMove(event, mark)}
                          onkeydown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); selectedMarkId = mark.id; selectedRowId = mark.rowId; } }}
                        >
                          {#if mark.isRest}
                            <rect x={mark.x - 0.006} y={mark.y - 0.005} width="0.012" height="0.01" rx="0.002" />
                          {:else}
                            <ellipse cx={mark.x} cy={mark.y} rx="0.006" ry="0.0042" />
                            <line x1={mark.x + 0.0055} x2={mark.x + 0.0055} y1={mark.y} y2={mark.y - 0.022} />
                          {/if}
                          <text x={mark.x + 0.009} y={mark.y - 0.007}>{markLabel(row, mark)}{mark.dotted ? '·' : ''}{mark.chord ? '+' : ''}</text>
                        </g>
                      {/each}
                    {/if}

                    {#if draftRow}
                      <rect class="draft-row" x={draftRow.x} y={draftRow.y} width={draftRow.width} height={draftRow.height} />
                    {/if}
                  </svg>
                </div>
              {/if}
            </div>
          </main>
        </div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .trace-backdrop { position: fixed; inset: 0; z-index: 90; padding: 12px; background: rgb(15 23 42 / .58); backdrop-filter: blur(5px); }
  .trace-workspace { display: grid; grid-template-rows: auto 1fr; width: 100%; height: 100%; overflow: hidden; border: 1px solid color-mix(in oklch, var(--line) 82%, white); border-radius: 14px; background: var(--surface); box-shadow: 0 30px 90px rgb(15 23 42 / .32); }
  .trace-header { display: flex; min-height: 64px; align-items: center; gap: 18px; padding: 9px 12px 9px 16px; border-bottom: 1px solid var(--line); background: color-mix(in oklch, var(--surface) 94%, var(--bg)); }
  .trace-heading { display: flex; min-width: 220px; align-items: center; gap: 10px; }
  .trace-logo { display: grid; width: 34px; height: 34px; flex: none; place-items: center; border-radius: 9px; background: var(--accent); color: white; }
  .trace-heading h2, .workspace-empty h3, .step-heading h3 { margin: 0; font-family: Inter, ui-sans-serif, system-ui, sans-serif; }
  .trace-heading h2 { color: var(--ink); font-size: 15px; font-weight: 750; }
  .trace-heading p { max-width: 360px; margin: 3px 0 0; overflow: hidden; color: var(--ink-3); font: 11px/1.2 "JetBrains Mono", ui-monospace, monospace; text-overflow: ellipsis; white-space: nowrap; }
  .page-control { display: flex; align-items: center; gap: 8px; margin: auto; color: var(--ink-2); font: 600 12px Inter, sans-serif; }
  .header-actions { display: flex; align-items: center; gap: 8px; margin-left: auto; }
  .save-state { display: flex; align-items: center; gap: 5px; color: var(--ink-3); font: 600 11px Inter, sans-serif; }
  .save-state.save-error { color: #b91c1c; }
  input[type="file"] { display: none; }
  .button, .icon-button { display: inline-flex; align-items: center; justify-content: center; border: 1px solid var(--line); background: var(--surface); color: var(--ink-2); cursor: pointer; font: 650 12px Inter, ui-sans-serif, sans-serif; transition: 120ms ease; }
  .button { min-height: 34px; gap: 7px; padding: 0 12px; border-radius: 8px; }
  .icon-button { width: 32px; height: 32px; padding: 0; border-radius: 8px; }
  .button:hover:not(:disabled), .icon-button:hover:not(:disabled) { border-color: color-mix(in oklch, var(--accent) 45%, var(--line)); background: color-mix(in oklch, var(--accent) 5%, var(--surface)); color: var(--accent); }
  .button-primary { border-color: var(--accent); background: var(--accent); color: white; }
  .button-primary:hover:not(:disabled) { background: color-mix(in oklch, var(--accent) 86%, black); color: white; }
  .button-secondary { background: var(--surface-2); }
  .button-large { min-height: 42px; padding-inline: 18px; font-size: 13px; }
  .full-button { width: 100%; }
  .button.active { box-shadow: 0 0 0 2px color-mix(in oklch, var(--accent) 20%, transparent); }
  button:disabled, .disabled { cursor: not-allowed; opacity: .45; }
  .close-button { border-color: transparent; background: transparent; }
  .workspace-empty { display: grid; place-content: center; justify-items: center; padding: 30px; text-align: center; }
  .workspace-empty h3 { margin-top: 16px; color: var(--ink); font-size: 20px; }
  .workspace-empty > p { max-width: 480px; margin: 8px 0 20px; color: var(--ink-3); font: 13px/1.55 Inter, sans-serif; }
  .empty-icon { display: grid; width: 58px; height: 58px; place-items: center; border: 1px solid color-mix(in oklch, var(--accent) 20%, var(--line)); border-radius: 16px; background: color-mix(in oklch, var(--accent) 8%, var(--surface)); color: var(--accent); }
  .spinner { width: 24px; height: 24px; border: 2px solid var(--line); border-top-color: var(--accent); border-radius: 50%; animation: spin .8s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  .trace-body { display: grid; min-height: 0; grid-template-columns: 310px minmax(0, 1fr); }
  .trace-sidebar { overflow-y: auto; border-right: 1px solid var(--line); background: color-mix(in oklch, var(--surface-2) 40%, var(--surface)); scrollbar-color: var(--line) transparent; }
  .step-card { padding: 14px; border-bottom: 1px solid var(--line); }
  .step-card.muted-step { opacity: .62; }
  .step-heading { display: flex; align-items: center; gap: 9px; margin-bottom: 12px; }
  .step-heading > span { display: grid; width: 24px; height: 24px; flex: none; place-items: center; border-radius: 7px; background: color-mix(in oklch, var(--accent) 10%, var(--surface)); color: var(--accent); font: 750 11px Inter, sans-serif; }
  .step-heading h3 { color: var(--ink); font-size: 12px; font-weight: 750; }
  .step-heading p { margin: 2px 0 0; color: var(--ink-3); font: 10px/1.2 "JetBrains Mono", monospace; }
  .zoom-row { display: flex; align-items: center; gap: 8px; }
  .zoom-row span { min-width: 46px; color: var(--ink-3); font: 11px "JetBrains Mono", monospace; text-align: center; }
  .voice-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-bottom: 9px; }
  .voice-grid button, .row-list button { border: 1px solid var(--line); border-radius: 7px; background: var(--surface); color: var(--ink-2); cursor: pointer; font: 650 11px Inter, sans-serif; }
  .voice-grid button { min-height: 31px; }
  .voice-grid button.active { border-color: var(--voice-color); box-shadow: inset 3px 0 var(--voice-color); color: var(--ink); }
  .row-list { display: grid; gap: 5px; margin-top: 10px; }
  .row-list button { display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: 7px; min-height: 32px; padding: 0 8px; text-align: left; }
  .row-list button.active { border-color: var(--voice-color); background: color-mix(in oklch, var(--voice-color) 6%, var(--surface)); }
  .row-list small { color: var(--ink-3); font: 9px "JetBrains Mono", monospace; }
  .voice-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--voice-color); }
  .row-settings { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 7px; margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--line); }
  .row-settings label { display: grid; gap: 4px; color: var(--ink-3); font: 650 9px Inter, sans-serif; text-transform: uppercase; }
  .row-settings select { width: 100%; height: 30px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); color: var(--ink-2); font: 11px Inter, sans-serif; }
  .danger-link { display: inline-flex; grid-column: 1 / -1; align-items: center; gap: 5px; width: max-content; padding: 4px 0; border: 0; background: transparent; color: #b91c1c; cursor: pointer; font: 600 10px Inter, sans-serif; }
  .control-label { margin: 11px 0 5px; color: var(--ink-3); font: 700 9px Inter, sans-serif; letter-spacing: .06em; text-transform: uppercase; }
  .segmented { display: grid; overflow: hidden; border: 1px solid var(--line); border-radius: 7px; background: var(--surface); }
  .segmented.five { grid-template-columns: repeat(5, 1fr); }
  .segmented.four { grid-template-columns: repeat(4, 1fr); }
  .segmented button { min-height: 29px; border: 0; border-right: 1px solid var(--line); background: transparent; color: var(--ink-3); cursor: pointer; font: 650 10px Inter, sans-serif; }
  .segmented button:last-child { border-right: 0; }
  .segmented button.active, .toggle-grid button.active { background: var(--accent); color: white; }
  .toggle-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 5px; margin-top: 8px; }
  .toggle-grid button { min-height: 29px; border: 1px solid var(--line); border-radius: 7px; background: var(--surface); color: var(--ink-3); cursor: pointer; font: 650 10px Inter, sans-serif; }
  .selected-note-card { margin-top: 9px; padding: 9px; border: 1px solid color-mix(in oklch, var(--accent) 25%, var(--line)); border-radius: 8px; background: color-mix(in oklch, var(--accent) 5%, var(--surface)); }
  .selected-note-card strong { display: block; color: var(--ink); font: 700 12px Inter, sans-serif; }
  .selected-note-card > span { color: var(--ink-3); font: 10px "JetBrains Mono", monospace; }
  .selected-note-card > div { display: flex; gap: 5px; margin-top: 7px; }
  .selected-note-card button { padding: 4px 6px; border: 1px solid var(--line); border-radius: 5px; background: var(--surface); color: var(--ink-2); cursor: pointer; font: 9px Inter, sans-serif; }
  .preview-card { padding: 12px 14px; border-bottom: 1px solid var(--line); background: var(--surface); }
  .preview-heading { display: flex; justify-content: space-between; margin-bottom: 6px; color: var(--ink-2); font: 10px Inter, sans-serif; }
  .preview-heading span { color: var(--ink-3); }
  .preview-scroll { max-height: 112px; overflow: auto; pointer-events: none; }
  .sidebar-footer { padding: 14px; }
  .sidebar-footer p { margin: 7px 2px 0; color: var(--ink-3); font: 10px/1.4 Inter, sans-serif; }
  .apply-button { min-height: 38px; }
  .canvas-area { display: grid; min-width: 0; min-height: 0; grid-template-rows: auto auto 1fr; background: #dfe3e8; }
  .canvas-toolbar { display: flex; min-height: 48px; align-items: center; gap: 9px; padding: 7px 10px; border-bottom: 1px solid var(--line); background: var(--surface); }
  .tool-group { display: inline-flex; overflow: hidden; border: 1px solid var(--line); border-radius: 8px; }
  .tool-group button { display: flex; min-height: 31px; align-items: center; gap: 5px; padding: 0 10px; border: 0; border-right: 1px solid var(--line); background: var(--surface); color: var(--ink-3); cursor: pointer; font: 650 10px Inter, sans-serif; }
  .tool-group button:last-child { border-right: 0; }
  .tool-group button.active { background: var(--accent); color: white; }
  .history-group { display: flex; gap: 4px; }
  .canvas-hint { min-width: 0; overflow: hidden; color: var(--ink-3); font: 10px "JetBrains Mono", monospace; text-overflow: ellipsis; white-space: nowrap; }
  .audition-button { display: flex; align-items: center; gap: 5px; margin-left: auto; padding: 6px 10px; border: 1px solid var(--line); border-radius: 7px; background: var(--surface); color: var(--ink-2); cursor: pointer; font: 650 10px Inter, sans-serif; }
  .canvas-scroll { min-height: 0; overflow: auto; padding: 30px; scrollbar-color: #a9afb7 transparent; }
  .page-stage { position: relative; margin: 0 auto; background: white; box-shadow: 0 8px 30px rgb(30 41 59 / .18); user-select: none; }
  .page-stage img { display: block; width: 100%; height: auto; pointer-events: none; user-select: none; }
  .page-stage svg { position: absolute; inset: 0; width: 100%; height: 100%; touch-action: none; cursor: default; }
  .page-stage svg.row-tool { cursor: crosshair; }
  .page-stage svg.note-tool { cursor: copy; }
  .row-hit { fill: transparent; cursor: move; }
  .row-outline { fill: color-mix(in srgb, var(--row-color) 8%, transparent); stroke: var(--row-color); stroke-width: 1.5px; vector-effect: non-scaling-stroke; pointer-events: none; }
  .source-row.selected .row-outline { fill: color-mix(in srgb, var(--row-color) 13%, transparent); stroke-width: 2.5px; }
  .staff-guide { stroke: var(--row-color); stroke-width: 1px; opacity: .72; vector-effect: non-scaling-stroke; pointer-events: none; }
  /* The overlay uses a normalized 0..1 viewBox, so SVG text sizes must use
     the same coordinate system. Screen-pixel font sizes are interpreted as
     whole viewBox units and otherwise expand into page-sized glyphs. */
  .row-label { fill: var(--row-color); font: 700 0.012px Inter, sans-serif; paint-order: stroke; stroke: white; stroke-width: 3px; vector-effect: non-scaling-stroke; pointer-events: none; }
  .resize-handle { fill: white; stroke: var(--row-color); stroke-width: 2px; vector-effect: non-scaling-stroke; cursor: nwse-resize; }
  .draft-row { fill: rgb(37 99 235 / .1); stroke: #2563eb; stroke-width: 2px; stroke-dasharray: 6 4; vector-effect: non-scaling-stroke; }
  .trace-note { cursor: grab; }
  .trace-note:active { cursor: grabbing; }
  .trace-note ellipse, .trace-note rect { fill: #16a34a; stroke: white; stroke-width: 1.5px; vector-effect: non-scaling-stroke; }
  .trace-note line { stroke: #15803d; stroke-width: 2px; vector-effect: non-scaling-stroke; }
  .trace-note text { fill: #166534; font: 700 0.01px "JetBrains Mono", monospace; paint-order: stroke; stroke: white; stroke-width: 3px; vector-effect: non-scaling-stroke; pointer-events: none; }
  .trace-note.selected ellipse, .trace-note.selected rect { fill: #f59e0b; stroke: #92400e; stroke-width: 2.5px; }
  .trace-note.selected line { stroke: #92400e; }
  .error-banner, .status-banner { padding: 9px 11px; border-radius: 8px; font: 600 11px/1.4 Inter, sans-serif; }
  .error-banner { border: 1px solid #fecaca; background: #fef2f2; color: #991b1b; }
  .status-banner { border: 1px solid #bfdbfe; background: #eff6ff; color: #1e40af; }
  .workspace-empty .error-banner { margin-top: 16px; }
  .canvas-banner { margin: 8px 10px 0; }

  @media (max-width: 900px) {
    .trace-backdrop { padding: 0; }
    .trace-workspace { border: 0; border-radius: 0; }
    .trace-header { min-height: 56px; gap: 8px; padding-left: 10px; }
    .trace-logo, .save-state { display: none; }
    .trace-heading { min-width: 0; flex: 1; }
    .trace-heading h2 { font-size: 13px; }
    .trace-heading p { max-width: 36vw; }
    .page-control { margin: 0; }
    .header-actions { margin-left: 0; }
    .header-actions .button { width: 34px; overflow: hidden; padding: 0; color: transparent; gap: 0; }
    .header-actions .button :global(svg) { color: var(--ink-2); }
    .trace-body { grid-template-columns: 252px minmax(0, 1fr); }
    .canvas-toolbar { overflow-x: auto; }
    .canvas-hint { display: none; }
  }

  @media (max-width: 640px) {
    .trace-header { flex-wrap: wrap; }
    .trace-heading p { display: none; }
    .trace-body { grid-template-columns: 1fr; grid-template-rows: minmax(230px, 44vh) minmax(0, 1fr); }
    .trace-sidebar { display: block; overflow-y: auto; overflow-x: hidden; border-right: 0; border-bottom: 1px solid var(--line); }
    .step-card { min-width: 0; border-right: 0; }
    .preview-card, .sidebar-footer { min-width: 0; }
    .canvas-scroll { padding: 14px; }
    .tool-group button { padding-inline: 8px; }
  }
</style>
