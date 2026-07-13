# Hangvilla manual sheet editor implementation plan

## 1. Product goal

Hangvilla should make one choir workflow obvious:

1. Create or open a score.
2. Import a reference image or PDF.
3. Draw staff-row regions over the reference by hand.
4. Assign every region to Soprano, Alto, Tenor, or Bass.
5. Place and correct notes manually on those regions.
6. Apply the traced notes to the editable score.
7. Listen to one voice, several chosen voices, or the full choir.
8. Close the browser, reopen it, and continue from the same score and source document.

Automatic optical music recognition is deliberately outside this workflow. A source file must remain useful even when it contains handwriting, skew, unusual engraving, lyrics, or a low-quality scan.

## 2. Findings in the current application

### Recognition blocks manual entry

- The import action always runs a neural OMR pipeline and then a heuristic fallback.
- The trace overlay requires recognition debug geometry before it can open.
- The supposedly manual trace mode therefore cannot be used when staff detection fails.
- Five baseline OMR tests fail, including multi-staff detection and curved staff pitch matching.
- The production bundle includes a 26 MB ONNX WASM asset for this unreliable path.

### Storage has two competing models

- Score edits autosave a JSON array under `hangvilla-v1`.
- The Save button writes a separate compact score under another key, but normal startup never reads that key.
- The active score id is not restored, so reload can open a different score.
- Trace images, detection geometry, and unsaved trace marks exist only in component memory.
- Large reference images do not belong in `localStorage`; they would quickly hit browser quota.
- Parse and quota errors are swallowed, leaving the interface unable to explain whether data was saved.

### SATB and editing controls are indirect

- Staves do not have choir-role metadata or visible Soprano/Alto/Tenor/Bass labels.
- Playback is exposed as One/Linked/Selected/All plus internal V1/V2 controls. This does not match how a singer thinks about a choir score.
- Piano clicks only enter a normal fixed-duration note when a separate record mode is enabled. In the default “play only” state, the main input can appear broken.
- Staff action buttons rely heavily on icon meanings and do not make solo/listen behavior explicit.

### Interface complexity hides the main workflow

- The current trace dialog contains recognition overlays, model-stage switches, automatic matching, debug downloads, and manual tools in the same surface.
- Important actions compete for space in the global header.
- Editing and tracing use different concepts for active staff, source staff, playback staff, and voice.

## 3. Target architecture

### Score workspace storage

Use a versioned `hangvilla-workspace-v2` local-storage document for small score data:

```ts
interface StoredWorkspace {
  version: 2;
  currentSheetId: string;
  sheets: Sheet[];
  updatedAt: number;
}
```

Startup migrates the existing `hangvilla-v1` array, validates required score fields, fills safe defaults, and restores the active score. Every score mutation updates one canonical record. Save failures are surfaced in application state instead of being ignored.

### Reference document storage

Use IndexedDB for binary reference pages and trace metadata:

- `traceProjects`: one project per score id.
- `traceAssets`: one image blob per rendered source page.
- Imported images are normalized to browser-readable pages.
- PDFs are rendered page-by-page on demand with a dynamically loaded PDF renderer.
- Object URLs are created only while a trace project is open and revoked on cleanup.
- Replacing a source deletes the previous project assets in the same database transaction.

This keeps large files out of score JSON, compact share URLs, and undo snapshots.

### Manual trace project

```ts
type ChoirVoice = 'soprano' | 'alto' | 'tenor' | 'bass';

interface TraceProject {
  version: 1;
  sheetId: string;
  sourceName: string;
  sourceType: 'image' | 'pdf';
  pages: TracePage[];
  rows: TraceRow[];
  marks: TraceMark[];
  updatedAt: number;
}
```

Coordinates are stored from 0 to 1, independent of zoom and display size. A trace row records its page, rectangle, clef, choir role, and destination staff. A trace mark records its row, horizontal position, staff step, duration, dot, rest, accidental, and chord state.

### Conversion to score measures

- Sort regions by page then vertical position.
- Sort marks inside a region from left to right.
- Snap pitch to the five guide lines and ledger positions of that region.
- Keep manually marked chords at the preceding onset.
- Pack sequential durations according to the score time signature.
- Concatenate all regions assigned to the same destination staff.
- Apply all changed staves in one history transaction so one Undo restores the previous score.

## 4. Interaction design

### Global editor

- A single “Reference” action opens the trace workspace; importing happens inside that workspace.
- Autosave status reads “Saving”, “Saved”, or a visible error.
- New scores start with four labelled SATB staves.
- Existing scores receive inferred role labels without changing their music.
- Clicking a piano key enters a note with the selected duration by default.
- Optional live-timing mode remains available but is described as an advanced entry mode.

### Trace workspace

The workspace is organized as three explicit steps:

1. **Source** — choose/replace an image or PDF and move between pages.
2. **Rows** — choose a choir role, draw a rectangle, assign it to a destination staff, then move or resize it.
3. **Notes** — select a row, click to place notes, and edit duration, dot, accidental, rest, chord, and pitch.

The source canvas supports:

- zoom controls;
- page navigation;
- draw-row mode;
- select/move/resize mode;
- place-note mode;
- draggable notes with pitch snapping;
- keyboard Delete and pitch Up/Down;
- local Undo/Redo;
- immediate note audition;
- a generated notation preview before applying.

No detection, prediction, model, debug, or automatic-match controls remain in the product surface.

### SATB playback

- Primary playback scope is Full choir, Soprano, Alto, Tenor, or Bass.
- Each staff has a visible role badge and a one-click Solo action.
- Internal multi-voice playback remains supported by the engine but is not presented as the primary choir selector.

## 5. Compatibility and migration

- Existing score ids and notes are retained.
- Existing custom staff counts are retained.
- Missing choir roles are inferred in staff order: Soprano, Alto, Tenor, Bass, then unlabelled/custom.
- Compact score URLs continue to decode; role labels are inferred when older URLs do not contain them.
- Existing OMR source changes are not overwritten. The runtime imports and user-facing controls are removed, so the legacy implementation no longer ships in the main bundle.
- Trace projects are local browser data and intentionally are not embedded in a share URL because source pages can be large and copyrighted.

## 6. Verification matrix

### Unit tests

- Workspace v1-to-v2 migration.
- Corrupt workspace fallback.
- SATB role inference.
- Staff-row pitch snapping for treble and bass clefs.
- Region ordering across PDF pages.
- Duration packing, rests, accidentals, and chords.
- Multi-row application to one destination staff.

### Browser workflows

- Create a score and confirm four labelled SATB rows.
- Enter notes with the piano while live timing is off.
- Select and edit an existing note, including duration and delete.
- Solo every choir role and return to full-choir playback.
- Import a PNG, draw/move/resize a row, place/edit notes, apply, reload, and reopen the trace.
- Import a multi-page PDF and navigate pages.
- Replace a source and confirm stale rows/assets disappear.
- Verify desktop and narrow mobile layouts.
- Confirm keyboard focus, visible labels, disabled states, and error messages.

### Build and regression checks

- `bun test`
- `bun run build`
- Confirm no ONNX runtime or OMR WASM asset is emitted by the main production build.
- Review the final diff for destructive changes, stale recognition imports, persistence races, object-URL leaks, and pointer-event conflicts.

## 7. Delivery sequence

1. Introduce workspace normalization, migration, and observable save status.
2. Add choir roles and SATB defaults while retaining compatibility with old scores.
3. Add IndexedDB trace storage and image/PDF page import.
4. Replace the trace overlay with the manual workspace.
5. Connect trace conversion to one transactional score update.
6. Simplify piano entry, staff labels, and playback scope.
7. Remove all runtime recognition imports and controls.
8. Add tests, run browser QA, review the diff, fix findings, and rerun all checks.
