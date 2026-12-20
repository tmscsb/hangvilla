import { describe, expect, test } from 'bun:test';
import { createTraceProject, type TraceProject, type TraceRow } from './trace-project';
import { createTraceSession, type TraceScheduler, type TraceStorage } from './trace-session';

// ---------------------------------------------------------------------------
// Test doubles
// ---------------------------------------------------------------------------

function memoryStorage(seed: TraceProject[] = []) {
  const projects = new Map<string, TraceProject>(seed.map(project => [project.sheetId, structuredClone(project)]));
  const assets = new Map<string, Blob>();
  for (const project of seed) for (const page of project.pages) assets.set(page.assetId, new Blob([page.id]));
  const saves: TraceProject[] = [];
  let failSaves = false;
  const storage: TraceStorage = {
    async load(sheetId) {
      const project = projects.get(sheetId);
      return project ? structuredClone(project) : null;
    },
    async save(project) {
      if (failSaves) throw new Error('Disk full');
      saves.push(project);
      projects.set(project.sheetId, structuredClone(project));
    },
    async loadAsset(assetId) {
      return assets.get(assetId) ?? null;
    },
    async replace(project, newAssets) {
      for (const page of projects.get(project.sheetId)?.pages ?? []) assets.delete(page.assetId);
      for (const asset of newAssets) assets.set(asset.id, asset.blob);
      projects.set(project.sheetId, structuredClone(project));
    },
    async replaceAsset(project, oldAssetId, asset) {
      assets.delete(oldAssetId);
      assets.set(asset.id, asset.blob);
      projects.set(project.sheetId, structuredClone(project));
    },
  };
  return {
    storage,
    projects,
    assets,
    saves,
    failSaves(value: boolean) {
      failSaves = value;
    },
  };
}

function manualScheduler() {
  const tasks = new Map<number, () => void>();
  let nextId = 0;
  const schedule: TraceScheduler = task => {
    const id = ++nextId;
    tasks.set(id, task);
    return () => tasks.delete(id);
  };
  return {
    schedule,
    pending: () => tasks.size,
    runAll() {
      const due = [...tasks.values()];
      tasks.clear();
      for (const task of due) task();
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

function sheetProject(sheetId: string, sourceName = 'Reference'): TraceProject {
  return createTraceProject(sheetId, sourceName, 'image', [
    { id: `${sheetId}-page-1`, assetId: `${sheetId}-asset-1`, width: 1000, height: 1400, pageNumber: 1 },
    { id: `${sheetId}-page-2`, assetId: `${sheetId}-asset-2`, width: 1000, height: 1400, pageNumber: 2 },
  ]);
}

const STAFF_FOR_VOICE = { soprano: 'staff-sa', alto: 'staff-sa', tenor: 'staff-tb', bass: 'staff-tb' } as const;

async function openSession(seed: TraceProject[] = [sheetProject('sheet-1')], extra: { historyLimit?: number } = {}) {
  const memory = memoryStorage(seed);
  const scheduler = manualScheduler();
  const saveErrors: string[] = [];
  const session = createTraceSession({
    storage: memory.storage,
    schedule: scheduler.schedule,
    parts: {
      clefFor: voice => voice === 'bass' ? 'bass' : 'treble',
      staffIdFor: voice => STAFF_FOR_VOICE[voice],
    },
    onSaveError: message => saveErrors.push(message),
    ...extra,
  });
  const result = await session.open(seed[0]?.sheetId ?? 'sheet-1');
  return { session, memory, scheduler, saveErrors, result };
}

const TOP_LEFT = { x: 0.1, y: 0.2 };
const BOTTOM_RIGHT = { x: 0.9, y: 0.28 };

function addRow(session: Awaited<ReturnType<typeof openSession>>['session'], pageId = 'sheet-1-page-1'): TraceRow {
  const row = session.addRow(pageId, TOP_LEFT, BOTTOM_RIGHT);
  if (!row) throw new Error('row not added');
  return row;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('open', () => {
  test('loads the stored project with its page images and selects the first row', async () => {
    const stored = sheetProject('sheet-1');
    stored.rows = [
      { id: 'later', pageId: 'sheet-1-page-1', x: 0.1, y: 0.6, width: 0.8, height: 0.05, tilt: 0, choirVoice: 'bass', clef: 'bass', targetStaffId: 'staff-tb' },
      { id: 'first', pageId: 'sheet-1-page-1', x: 0.1, y: 0.2, width: 0.8, height: 0.05, tilt: 0, choirVoice: 'alto', clef: 'treble', targetStaffId: 'staff-sa' },
    ];
    const { session, result } = await openSession([stored]);
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') return;
    expect(Object.keys(result.pageBlobs)).toEqual(['sheet-1-page-1', 'sheet-1-page-2']);
    expect(session.state.project).toBe(result.project);
    expect(session.state.loading).toBe(false);
    expect(session.state.selectedRowId).toBe('first');
    expect(session.state.palette.voice).toBe('alto');
    expect(session.state.canUndo).toBe(false);
  });

  test('reports an empty sheet and a missing page image', async () => {
    const { session, result } = await openSession([]);
    expect(result.status).toBe('empty');
    expect(session.state.project).toBeNull();

    const memory = memoryStorage([sheetProject('sheet-2')]);
    memory.assets.delete('sheet-2-asset-2');
    const broken = createTraceSession({ storage: memory.storage, schedule: manualScheduler().schedule });
    const failed = await broken.open('sheet-2');
    expect(failed).toEqual({ status: 'error', message: 'The saved image for page 2 is missing' });
    expect(broken.state.project).toBeNull();
  });

  test('a slow load of sheet A resolved after opening sheet B is ignored', async () => {
    const memory = memoryStorage([sheetProject('sheet-a', 'A'), sheetProject('sheet-b', 'B')]);
    const slowA = deferred<TraceProject | null>();
    const storage: TraceStorage = {
      ...memory.storage,
      load: sheetId => sheetId === 'sheet-a' ? slowA.promise : memory.storage.load(sheetId),
    };
    const session = createTraceSession({ storage, schedule: manualScheduler().schedule });

    const openingA = session.open('sheet-a');
    expect(session.state.loading).toBe(true);
    const openedB = await session.open('sheet-b');
    expect(openedB.status).toBe('ready');

    slowA.resolve(structuredClone(memory.projects.get('sheet-a')!));
    expect((await openingA).status).toBe('stale');
    expect(session.state.sheetId).toBe('sheet-b');
    expect(session.state.project?.sourceName).toBe('B');
    expect(session.state.loading).toBe(false);
  });

  test('a project is never shown while another sheet is loading', async () => {
    const { session, memory } = await openSession();
    addRow(session);
    const slow = deferred<TraceProject | null>();
    const storage = memory.storage;
    const original = storage.load;
    storage.load = () => slow.promise;
    const opening = session.open('sheet-other');
    expect(session.state.project).toBeNull();
    expect(session.state.canUndo).toBe(false);
    slow.resolve(null);
    expect((await opening).status).toBe('empty');
    storage.load = original;
  });
});

describe('mark and row commands with undo / redo', () => {
  test('adding a mark is one undo step, redo puts it back', async () => {
    const { session } = await openSession();
    const row = addRow(session);
    const mark = session.addMark(row.id, 0.3, 6);
    expect(mark).not.toBeNull();
    expect(session.state.project?.marks).toHaveLength(1);
    expect(session.state.lastPlacedId).toBe(mark!.id);

    expect(session.undo()).toBe(true);
    expect(session.state.project?.marks).toHaveLength(0);
    expect(session.state.lastPlacedId).toBeNull();
    expect(session.state.canRedo).toBe(true);

    expect(session.redo()).toBe(true);
    expect(session.state.project?.marks.map(item => item.id)).toEqual([mark!.id]);
    expect(session.state.canRedo).toBe(false);
  });

  test('a new command clears the redo stack', async () => {
    const { session } = await openSession();
    const row = addRow(session);
    session.addMark(row.id, 0.3, 6);
    session.undo();
    session.addMark(row.id, 0.4, 2);
    expect(session.state.canRedo).toBe(false);
    expect(session.redo()).toBe(false);
  });

  test('pitch shift, delete and step selection act on the active mark', async () => {
    const { session } = await openSession();
    const row = addRow(session);
    const first = session.addMark(row.id, 0.3, 4)!;
    const second = session.addMark(row.id, 0.5, 4)!;

    expect(session.shiftActivePitch(2)?.staffStep).toBe(6);
    expect(session.state.project?.marks.find(mark => mark.id === second.id)?.staffStep).toBe(6);

    expect(session.stepSelection(-1)?.id).toBe(first.id);
    expect(session.state.selectedMarkId).toBe(first.id);
    expect(session.deleteActiveMark()).toBe(true);
    expect(session.state.selectedMarkId).toBeNull();
    expect(session.state.project?.marks.map(mark => mark.id)).toEqual([second.id]);

    session.undo();
    expect(session.state.project?.marks).toHaveLength(2);
    session.undo();
    expect(session.state.project?.marks.find(mark => mark.id === second.id)?.staffStep).toBe(4);
  });

  test('adding, re-voicing and deleting rows undo one step at a time', async () => {
    const { session } = await openSession();
    session.setVoice('alto');
    const row = addRow(session);
    expect(row.choirVoice).toBe('alto');
    expect(row.targetStaffId).toBe('staff-sa');
    expect(session.state.selectedRowId).toBe(row.id);
    session.addMark(row.id, 0.3, 4);

    session.changeRowVoice('bass');
    expect(session.state.palette.voice).toBe('bass');
    const revoiced = session.state.project!.rows[0];
    expect(revoiced).toMatchObject({ choirVoice: 'bass', clef: 'bass', targetStaffId: 'staff-tb' });

    expect(session.deleteSelectedRow()).toBe(true);
    expect(session.state.project?.rows).toHaveLength(0);
    expect(session.state.project?.marks).toHaveLength(0);
    expect(session.state.selectedRowId).toBeNull();

    session.undo();
    expect(session.state.project?.rows[0].choirVoice).toBe('bass');
    expect(session.state.project?.marks).toHaveLength(1);
    session.undo();
    expect(session.state.project?.rows[0].choirVoice).toBe('alto');
    session.undo();
    session.undo();
    expect(session.state.project?.rows).toHaveLength(0);
    expect(session.state.canUndo).toBe(false);
  });

  test('addRow refuses when the voice has no staff in the score', async () => {
    const memory = memoryStorage([sheetProject('sheet-1')]);
    const session = createTraceSession({
      storage: memory.storage,
      schedule: manualScheduler().schedule,
      parts: { clefFor: () => 'treble', staffIdFor: () => null },
    });
    await session.open('sheet-1');
    expect(session.addRow('sheet-1-page-1', TOP_LEFT, BOTTOM_RIGHT)).toBeNull();
    expect(session.state.canUndo).toBe(false);
  });

  test('history keeps the last 100 steps', async () => {
    const { session } = await openSession();
    const row = addRow(session);
    for (let index = 0; index < 120; index++) session.addMark(row.id, 0.1 + index * 0.005, 4);
    let undone = 0;
    while (session.undo()) undone++;
    expect(undone).toBe(100);
    expect(session.state.project?.marks).toHaveLength(20);
  });

  test('the history limit is configurable', async () => {
    const { session } = await openSession(undefined, { historyLimit: 3 });
    const row = addRow(session);
    for (let index = 0; index < 5; index++) session.addMark(row.id, 0.2 + index * 0.1, 4);
    let undone = 0;
    while (session.undo()) undone++;
    expect(undone).toBe(3);
  });
});

describe('gestures', () => {
  test('one drag of a row is one undo step', async () => {
    const { session } = await openSession();
    const row = addRow(session);
    session.addMark(row.id, 0.3, 4);
    const before = session.state.project!;

    session.beginGesture();
    for (let step = 1; step <= 10; step++) session.dragRow(row.id, step * 0.01, step * 0.005);
    expect(session.state.canUndo).toBe(true);
    expect(session.endGesture()).toBe(true);

    const moved = session.state.project!;
    expect(moved.rows[0].x).toBeCloseTo(row.x + 0.1);
    expect(moved.marks[0].x).toBeCloseTo(0.4);

    session.undo();
    expect(session.state.project!.rows).toEqual(before.rows);
    expect(session.state.project!.marks).toEqual(before.marks);
  });

  test('resizing with a handle and moving a mark are single steps', async () => {
    const { session } = await openSession();
    const row = addRow(session);
    const mark = session.addMark(row.id, 0.3, 4)!;
    const steps = () => { let count = 0; while (session.undo()) count++; return count; };

    session.beginGesture();
    session.dragRowHandle(row.id, 'br', { x: 0.8, y: 0.3 });
    session.dragRowHandle(row.id, 'br', { x: 0.7, y: 0.32 });
    session.endGesture();

    session.beginGesture();
    const dragged = session.dragMark(mark.id, { x: 0.4, y: 0.2 });
    expect(dragged?.staffStep).toBeGreaterThan(4);
    session.dragMark(mark.id, { x: 0.45, y: 0.2 });
    session.endGesture();

    // add row + add mark + resize + mark drag
    expect(steps()).toBe(4);
  });

  test('a gesture that changes nothing adds no undo step, cancel restores', async () => {
    const { session } = await openSession();
    const row = addRow(session);
    session.undo();
    session.redo();

    session.beginGesture();
    expect(session.endGesture()).toBe(false);
    expect(session.state.canRedo).toBe(false);

    const before = session.state.project!;
    session.beginGesture();
    session.dragRow(row.id, 0.05, 0.05);
    session.cancelGesture();
    expect(session.state.project).toBe(before);

    session.undo();
    expect(session.state.project?.rows).toHaveLength(0);
    expect(session.state.canUndo).toBe(false);
  });

  test('undo during a drag drops the drag', async () => {
    const { session } = await openSession();
    const row = addRow(session);
    session.beginGesture();
    session.dragRow(row.id, 0.05, 0);
    session.undo();
    expect(session.state.project?.rows).toHaveLength(0);
    expect(session.endGesture()).toBe(false);
  });
});

describe('palette', () => {
  test('inspecting a mark shows its settings and leaving restores the input defaults', async () => {
    const { session } = await openSession();
    const row = addRow(session);
    session.chooseDuration('2');
    session.toggleRest();
    const rest = session.addMark(row.id, 0.3, 6)!;
    expect(rest).toMatchObject({ duration: '2', isRest: true, staffStep: 4 });

    session.toggleRest();
    session.chooseDuration('8');
    session.toggleDot();
    session.chooseAccidental('#');
    const sharp = session.addMark(row.id, 0.5, 6)!;
    expect(sharp).toMatchObject({ duration: '8', dotted: true, accidental: '#', isRest: false });

    session.selectMark(rest.id);
    expect(session.state.palette).toMatchObject({ duration: '2', rest: true, dot: false, accidental: '' });

    // Moving the inspection to another mark keeps the original defaults.
    session.selectMark(sharp.id);
    session.selectMark(rest.id);

    session.clearMarkSelection();
    expect(session.state.palette).toMatchObject({ duration: '8', dot: true, accidental: '#', rest: false, chord: false });
  });

  test('editing the inspected mark changes the mark, not the input defaults', async () => {
    const { session } = await openSession();
    const row = addRow(session);
    const mark = session.addMark(row.id, 0.3, 6)!;
    session.selectMark(mark.id);
    session.chooseDuration('16');
    session.toggleDot();
    expect(session.state.project?.marks[0]).toMatchObject({ duration: '16', dotted: true });

    session.clearMarkSelection();
    expect(session.state.palette).toMatchObject({ duration: '4', dot: false });

    session.undo();
    expect(session.state.project?.marks[0]).toMatchObject({ duration: '16', dotted: false });
  });

  test('palette changes without a selected mark are not undo steps', async () => {
    const { session } = await openSession();
    session.chooseDuration('8');
    session.toggleChord();
    session.chooseAccidental('b');
    expect(session.state.canUndo).toBe(false);
  });

  test('defaults come back when the inspected mark disappears', async () => {
    const { session } = await openSession();
    const row = addRow(session);
    session.chooseDuration('8');
    session.chooseDuration('1');
    const whole = session.addMark(row.id, 0.3, 6)!;
    session.chooseDuration('8');
    session.selectMark(whole.id);
    expect(session.state.palette.duration).toBe('1');
    session.deleteActiveMark();
    expect(session.state.palette.duration).toBe('8');
  });

  test('selecting a row takes its voice', async () => {
    const { session } = await openSession();
    session.setVoice('tenor');
    const tenor = addRow(session);
    session.setVoice('soprano');
    session.selectRow(tenor.id);
    expect(session.state.palette.voice).toBe('tenor');
  });
});

describe('saving', () => {
  test('edits are saved once after the debounce', async () => {
    const { session, memory, scheduler } = await openSession();
    const row = addRow(session);
    session.addMark(row.id, 0.3, 4);
    session.addMark(row.id, 0.4, 4);
    expect(session.state.saveStatus).toBe('saving');
    expect(scheduler.pending()).toBe(1);
    expect(memory.saves).toHaveLength(0);

    scheduler.runAll();
    await settle();
    expect(memory.saves).toHaveLength(1);
    expect(memory.saves[0].marks).toHaveLength(2);
    expect(session.state.saveStatus).toBe('saved');
  });

  test('close flushes pending edits without waiting for the timer', async () => {
    const { session, memory, scheduler } = await openSession();
    const row = addRow(session);
    session.addMark(row.id, 0.3, 4);
    await session.close();
    expect(scheduler.pending()).toBe(0);
    expect(memory.projects.get('sheet-1')?.marks).toHaveLength(1);
    expect(session.state.saveStatus).toBe('saved');

    // Nothing new to write.
    await session.close();
    expect(memory.saves).toHaveLength(1);
  });

  test('a failed save reports an error', async () => {
    const { session, memory, saveErrors } = await openSession();
    memory.failSaves(true);
    addRow(session);
    await session.flushSave();
    expect(session.state.saveStatus).toBe('error');
    expect(saveErrors).toEqual(['Disk full']);

    memory.failSaves(false);
    await session.close();
    expect(session.state.saveStatus).toBe('saved');
  });

  test('opening another sheet keeps the previous sheet’s unsaved edits', async () => {
    const { session, memory } = await openSession([sheetProject('sheet-1'), sheetProject('sheet-2')]);
    addRow(session);
    await session.open('sheet-2');
    expect(memory.projects.get('sheet-1')?.rows).toHaveLength(1);
    expect(session.state.project?.sheetId).toBe('sheet-2');
  });
});

describe('source changes', () => {
  test('replacing the source starts a clean project', async () => {
    const { session, memory } = await openSession();
    addRow(session);
    const next = await session.replaceSource({
      name: 'New scan',
      type: 'pdf',
      pages: [{ id: 'new-page', assetId: 'new-asset', width: 800, height: 1200, pageNumber: 1, blob: new Blob(['new']) }],
    });
    expect(next?.sourceName).toBe('New scan');
    expect(session.state.project).toBe(next);
    expect(session.state.canUndo).toBe(false);
    expect(session.state.saveStatus).toBe('saved');
    expect(memory.assets.has('new-asset')).toBe(true);
    expect(memory.assets.has('sheet-1-asset-1')).toBe(false);
  });

  test('rotating a page swaps its image and clears history', async () => {
    const { session, memory } = await openSession();
    addRow(session, 'sheet-1-page-2');
    const rotated = new Blob(['rotated']);
    const blob = await session.rotatePage('sheet-1-page-1', async () => ({ blob: rotated, width: 1400, height: 1000 }));
    expect(blob).toBe(rotated);
    const page = session.state.project!.pages[0];
    expect(page).toMatchObject({ width: 1400, height: 1000 });
    expect(memory.assets.get(page.assetId)).toBe(rotated);
    expect(memory.assets.has('sheet-1-asset-1')).toBe(false);
    expect(session.state.canUndo).toBe(false);

    await expect(session.rotatePage('sheet-1-page-2', async b => ({ blob: b, width: 1, height: 1 }))).rejects.toThrow();
  });
});

describe('staffUpdates', () => {
  test('rows for the lower part of a merged staff become voice-2 updates', async () => {
    const { session } = await openSession();
    session.setVoice('soprano');
    const soprano = addRow(session);
    session.setVoice('alto');
    const alto = session.addRow('sheet-1-page-1', { x: 0.1, y: 0.5 }, { x: 0.9, y: 0.58 })!;
    session.addMark(soprano.id, 0.3, 4);
    session.addMark(alto.id, 0.3, 2);

    const voiceOf = (row: TraceRow): 1 | 2 => row.choirVoice === 'alto' ? 2 : 1;
    const updates = session.staffUpdates([4, 4], voiceOf);
    expect(updates.map(update => [update.staffId, update.voice])).toEqual([
      ['staff-sa', 1],
      ['staff-sa', 2],
    ]);
    expect(updates[1].measures[0].notes[0]).toMatchObject({ noteName: 'G', octave: 4 });

    expect(session.staffUpdates([4, 4], voiceOf, new Set(['staff-tb']))).toEqual([]);
  });
});

describe('typing a row as text', () => {
  test('replaces only that row, as one undo step, and reads back the same text', async () => {
    const { session } = await openSession();
    const row = addRow(session);
    const other = session.addRow('sheet-1-page-1', { x: 0.1, y: 0.5 }, { x: 0.9, y: 0.58 })!;
    session.addMark(row.id, 0.3, 4);
    session.addMark(other.id, 0.3, 4);

    const result = session.setRowText(row.id, 'G4:q A4:e B4:e | C5:h');
    expect(result).toMatchObject({ ok: true, notes: 4 });
    expect(session.rowText(row.id)).toBe('G4:q A4:e B4:e | C5:h');
    expect(session.rowText(other.id)).toBe('B4:q');

    session.undo();
    expect(session.rowText(row.id)).toBe('B4:q');
  });

  test('a mistake changes nothing', async () => {
    const { session } = await openSession();
    const row = addRow(session);
    session.addMark(row.id, 0.3, 4);
    expect(session.setRowText(row.id, 'C4 Q4')).toMatchObject({ ok: false });
    expect(session.rowText(row.id)).toBe('B4:q');
    expect(session.state.canRedo).toBe(false);
  });
});
