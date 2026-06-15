# Image OMR Staff and Note Matching Plan

Status: confirmed; first implementation completed on 2026-06-15

## 1. Goal

Improve Hangvilla's image tracer so that it reliably:

1. Finds each five-line music staff.
2. Follows staff lines that are sloped, bowed, locally curved, faint, or slightly broken.
3. Finds oval noteheads on lines, in spaces, and on nearby ledger positions.
4. Finds both filled noteheads and hollow noteheads.
5. Assigns each detected notehead to the correct staff-relative pitch step.
6. Displays exactly the same curved staff geometry that the detector uses.
7. Keeps the user able to correct auto-matched notes manually.

The first implementation should optimize for printed or cleanly handwritten monophonic music similar to the supplied image. It should not claim to be a full optical music recognition engine.

## 2. Scope

### In scope

- Local staff curvature, local slope, and modest perspective distortion.
- Five-line staff detection and pitch-grid construction.
- Filled and hollow oval notehead detection.
- Notes on lines, notes in spaces, and notes within approximately three ledger lines of a staff.
- Chords, including notes a second apart.
- Coarse duration classification:
  - filled notehead defaults to quarter note;
  - hollow notehead with a stem defaults to half note;
  - hollow notehead without a stem defaults to whole note.
- Curved staff overlays and consistent manual click/drag pitch assignment.
- Barline detection only as a post-note step for assigning detected notes to image measures.
- Repeatable tests and measurable acceptance criteria.

### Explicitly out of scope for this pass

- Reliable eighth-note, sixteenth-note, beam, and flag duration recognition.
- Rests, accidentals, key signatures, time signatures, ties, slurs, lyrics, and dynamics.
- General-purpose handwriting recognition.
- Multi-page PDF import.
- Calling a server-side OMR service.
- Replacing the current tracer with a full MusicXML-producing external engine.

These exclusions matter because notehead location and pitch can be made reliable without first solving every semantic OMR problem.

## 3. Current Behavior and Root Causes

The current implementation is concentrated in:

- `src/lib/image-omr.ts`
- `src/lib/components/TraceImageOverlay.svelte`
- `src/App.svelte`

Visible symptoms in the supplied overlay:

- The top staff guide stays nearly horizontal while the real staff rises and bends.
- The bottom staff guide is closer, but it still does not follow local line movement.
- Several green detections land on stems, beams, or other dark intersections instead of notehead centers.
- Several obvious black oval noteheads are missed.
- Some labels are vertically displaced by one or more line/space steps because the pitch grid has drifted.

### 3.1 Staff geometry is globally straight

`findStaffLines()` tests a small set of page-wide slopes. A detected staff is stored as five center Y values plus one slope per line:

```ts
type StaffLines = {
  lines: number[];
  spacing: number;
  x1: number;
  x2: number;
  slopes?: number[];
};
```

`staffLineAtX()` therefore models every staff line as one straight segment. This cannot represent the supplied image, where a line may rise, flatten, and fall at different X positions.

Effect:

- The pitch grid drifts away from the real staff.
- Notehead template matching searches at the wrong Y coordinate.
- Correct noteheads are missed.
- Nearby stems, beams, and text can score better than the true notehead.

### 3.2 The UI does not use even the existing slope model

`TraceImageOverlay.svelte` draws every detected staff line as a horizontal SVG `<line>`. Its click, drag, and nearest-staff calculations also use `staff.lines[4]` rather than a staff line evaluated at the clicked X position.

Effect:

- The displayed guide differs from the detector's guide.
- Manual corrections can produce the wrong pitch on a sloped staff.
- A user cannot tell whether a bad note match came from geometry or notehead detection.

### 3.3 Note detection is constrained to an inaccurate pitch grid

`detectNoteheadsTemplate()` searches only at discrete pitch-grid Y positions generated from the straight staff model. It does not search a small vertical neighborhood around each expected position before scoring.

Effect:

- Even a small staff-geometry error causes a notehead miss.
- Slightly off-center printing or scanning causes a notehead miss.

### 3.4 The current notehead template is too rigid

The current generated template is:

- axis-aligned;
- one fixed size derived from average staff spacing;
- either a filled ellipse or a fixed-width ring.

Printed noteheads are commonly rotated, vary in size, touch stems, touch beams, and are partially crossed by staff lines. Hollow noteheads on a staff line are especially difficult because the staff line fills part of their center.

Effect:

- The fixed template misses valid noteheads.
- The hollow/filled decision can be wrong.
- Beams and other dense shapes create false positives.

### 3.5 Current non-max suppression deletes valid adjacent pitches

The current vertical non-max suppression radius is `0.55 * spacing`. Notes a second apart are separated by `0.5 * spacing`, so the detector intentionally merges a valid adjacent-pitch pair.

Effect:

- Chords with seconds cannot be detected reliably.

### 3.6 Notes depend on barline detection

`recognizeStaff()` first finds barlines, creates measure bounds, and then detects noteheads separately inside each bound. It also skips a hard-coded first-staff prefix of approximately eight staff spaces.

Effect:

- A missed or false barline changes the note-search area.
- Notes can be lost before notehead scoring begins.
- Early notes can be skipped by the fixed clef-area exclusion.

### 3.7 Staff-line removal is also globally straight

Both current staff-line removal functions erase around fixed Y coordinates. They do not follow local curvature.

Effect:

- Real staff lines remain in some areas.
- Symbol pixels are erased in other areas.
- Notehead scoring receives inconsistent input.

### 3.8 There is no repeatable OMR test suite

The repository has no OMR fixtures, no synthetic staff generator, no pitch-accuracy assertions, and no baseline precision/recall measurement.

Effect:

- Threshold changes are difficult to evaluate.
- A change that fixes one image can silently break another.

## 4. Existing Solutions Considered

### 4.1 Audiveris

Audiveris is a mature full OMR application with staff, symbol, and MusicXML processing.

Why not embed it for this task:

- It is a Java application rather than a browser-native library.
- Integrating it would require a local executable or server.
- It is licensed under AGPL v3, which creates product-level integration considerations.
- It solves a much larger problem than the requested image tracer.

Useful lesson:

- Staff geometry and symbol interpretation must be separate stages.
- A staff should be modeled as local geometry, not one page-wide slope.

Sources:

- https://github.com/Audiveris/audiveris
- https://audiveris.github.io/audiveris/_pages/handbook/

### 4.2 Oemer

Oemer is an MIT-licensed Python/ONNX full OMR pipeline. It predicts staff and notehead maps, extracts notehead bounding boxes, uses staff unit size, classifies hollow heads from image coverage, and then assigns staff positions.

Why not embed it for this task:

- It depends on Python, OpenCV, ONNX Runtime, and trained model files.
- Its runtime and deployment model do not match the current static browser application.
- Porting its complete inference pipeline into the browser would be a separate project.

Useful lessons to adopt:

- Treat notehead detection as its own primary stage.
- Normalize decisions by local staff spacing.
- Detect noteheads before reconstructing note groups and rhythm.
- Classify hollow noteheads after locating them.

Source:

- https://github.com/BreezeWhite/oemer

### 4.3 Stable-path and connected-path staff detection

Published staff-detection work models staff lines as paths through the image. This is designed to tolerate curvature, discontinuity, and inclination.

Why not copy a full paper implementation directly:

- A pixel-level stable-path implementation is more complex than needed for the current clean printed-score target.
- Tracking each line independently can jump from a staff line to a beam or ledger line unless strong staff constraints are added.

Useful lesson to adopt:

- Follow a locally smooth path across X rather than fitting one global line.

Chosen adaptation:

- Track a five-line staff comb jointly across X. This retains the stable-path principle while using the known five-line staff structure to prevent line jumping.

Sources:

- https://pubmed.ncbi.nlm.nih.gov/19372615/
- https://www.scitepress.org/Papers/2008/19378/19378.pdf

### 4.4 Learned notehead detection

Research notehead detectors can achieve strong results without staff removal, including a reported 0.97 detection F-score on binary MUSCIMA++ images.

Why not add a learned model in the first pass:

- The repository has no model-loading or browser inference infrastructure.
- A model introduces download size, training-data, licensing, and evaluation requirements.
- The supplied problem is structured enough to solve with staff-aware geometry and local oval matching first.

Useful lesson to adopt:

- Noteheads should be detected as objects, not inferred from arbitrary connected components.
- Staff removal should not be a hard prerequisite for locating noteheads.

Sources:

- https://arxiv.org/abs/1708.01806
- https://ufal.mff.cuni.cz/muscima

### 4.5 OpenCV.js

OpenCV.js could provide adaptive thresholding, morphology, contour extraction, and template matching in the browser.

Why not add it in the first pass:

- It adds a large WebAssembly dependency and manual memory-management concerns.
- It does not provide the music-specific curved five-line staff model.
- The project already has typed-array image operations, and the required new operations are focused.

Decision:

- Keep the implementation dependency-free for the first pass.
- Reconsider OpenCV.js only if profiling shows that the typed-array implementation cannot meet the performance target.

## 5. Recommended Architecture

Keep the public import flow browser-only, but split the 1,364-line `image-omr.ts` into testable stages.

Proposed files:

```text
src/lib/image-omr.ts                    Public API and pipeline orchestration
src/lib/image-omr/types.ts              Geometry, candidate, and debug types
src/lib/image-omr/preprocess.ts         Grayscale, threshold, and mask helpers
src/lib/image-omr/staff-geometry.ts     Staff seeds, curved path tracking, pitch mapping
src/lib/image-omr/staff-mask.ts         Curved staff-line mask and symbol-preserving subtraction
src/lib/image-omr/noteheads.ts          Candidate search, scoring, NMS, classification
src/lib/image-omr/barlines.ts           Post-note barline detection and measure assignment
src/lib/image-omr/debug.ts              Debug-overlay generation helpers
src/lib/image-omr.test.ts               Pipeline and geometry tests
src/lib/image-omr-test-fixtures.ts      Synthetic mask drawing helpers used by tests
```

This split is justified because staff geometry, notehead detection, and UI geometry are currently coupled and each stage needs isolated tests.

## 6. New Geometry Model

### 6.1 Data types

Replace the straight-line-only internal model with sampled paths:

```ts
type StaffPathPoint = {
  x: number;
  y: number;
  confidence: number;
};

type StaffLinePath = {
  points: StaffPathPoint[];
};

type StaffGeometry = {
  index: number;
  x1: number;
  x2: number;
  spacing: number;
  lines: [
    StaffLinePath,
    StaffLinePath,
    StaffLinePath,
    StaffLinePath,
    StaffLinePath
  ];
  confidence: number;
};
```

Keep a scalar median `spacing` for sizing windows, but calculate pitch Y positions from the local five paths.

### 6.2 Shared geometry functions

Create pure functions used by both detector and UI:

```ts
staffLineYAt(staff, lineIndex, x): number
staffLocalSpacingAt(staff, x): number
staffStepYAt(staff, step, x): number
nearestStaffStepAt(staff, x, y): { step: number; y: number; error: number }
staffEnvelopeAt(staff, x): { top: number; bottom: number }
staffPathPoints(staff, lineIndex): string
```

Pitch-step convention remains compatible with the current app:

- step `0`: bottom staff line;
- step `1`: space above bottom line;
- step `2`: next line;
- negative steps: below the staff;
- positive steps: above the staff.

For an on-staff line or space, interpolate from the neighboring tracked paths. For ledger positions, extrapolate using local spacing near the top or bottom line.

### 6.3 Debug compatibility

Update `ImageOmrDebugStaff` to expose sampled paths. Temporarily retain `lines`, `slopes`, and `spacing` as summary values if needed during migration, but all new calculations must use paths.

## 7. Detailed Detection Pipeline

### Phase A: Preprocessing

1. Keep the original grayscale image instead of immediately discarding it after thresholding.
2. Generate:
   - an Otsu binary mask for clean scans;
   - a local/adaptive binary mask using an integral-image mean for uneven lighting.
3. Select or combine masks using simple quality signals:
   - foreground ratio;
   - number of long horizontal-run candidates;
   - five-line comb response.
4. Remove isolated one-pixel noise, but do not apply broad erosion that can destroy hollow noteheads.
5. Retain the original binary mask for notehead validation.

Implementation detail:

- Implement adaptive thresholding with integral images in TypeScript.
- Do not add OpenCV.js in this phase.
- Make all thresholds relative to estimated staff spacing whenever spacing is known.

### Phase B: Find coarse staff seeds

The goal is to locate likely staff bands and approximate spacing before curved tracking.

1. Compute horizontal ink evidence and long-run evidence.
2. Estimate likely staff spacing values in the existing supported range, approximately 4 to 60 pixels.
3. Score a five-line comb at candidate center Y and spacing:
   - reward ink at five line positions;
   - reward horizontal continuity;
   - penalize equally strong ink in the four spaces;
   - penalize inconsistent spacing.
4. Select non-overlapping high-confidence staff seeds.
5. Preserve the current ability to recover a staff with one weak or broken line by relying on the other four lines.

Output:

```ts
type StaffSeed = {
  centerY: number;
  spacing: number;
  xHint1: number;
  xHint2: number;
  confidence: number;
};
```

### Phase C: Track each staff as a locally curved five-line path

Track all five lines jointly. Do not track each line independently.

1. Divide the image width into X knots separated by approximately `0.4 * spacing`, clamped to a practical pixel range.
2. At each knot, evaluate candidate staff states:
   - local center Y;
   - local spacing;
   - five predicted line positions.
3. Score each state from a narrow horizontal neighborhood around the knot:
   - positive evidence for ink around all five predicted lines;
   - positive evidence for continuity from the previous knot;
   - negative evidence for dense ink centered only on one line, which is more likely a beam;
   - negative evidence for missing most of the five-line pattern.
4. Use dynamic programming to choose the best path across X.
5. Transition penalties enforce:
   - limited center-Y movement between knots;
   - limited spacing changes;
   - limited curvature changes;
   - no crossing or reordering of staff lines.
6. Track from a high-confidence central seed toward both left and right edges.
7. Stop the staff extent where five-line confidence remains low for several consecutive knots.
8. Refine each line around the joint path by a small local Y offset.
9. Smooth only enough to remove one-knot noise. Do not flatten real bends.

Why joint tracking:

- A beam can resemble one staff line.
- A ledger line can resemble one staff line.
- Neither resembles five nearly parallel, evenly spaced lines over a useful width.

### Phase D: Build a curved staff-line mask

The detector needs a staff-suppressed mask for shape scoring, but it must preserve noteheads that cross a staff line.

1. Rasterize a narrow candidate mask around each tracked line path.
2. For each candidate staff-line pixel, determine whether it belongs to a long, locally thin, path-following run.
3. Mark it as removable staff ink only when:
   - it has sufficient horizontal/path continuity;
   - its local vertical thickness is close to staff-line thickness;
   - removing it will not erase a broader oval or strong vertical stem crossing.
4. Produce:
   - `originalMask`;
   - `staffOnlyMask`;
   - `symbolMask = originalMask AND NOT staffOnlyMask`.
5. Use `symbolMask` for hollow-center and oval-shape analysis.
6. Use `originalMask` as secondary evidence so a damaged removal step cannot completely hide a notehead.

This replaces the current fixed-Y erasure.

### Phase E: Search for notehead candidates in staff-relative coordinates

Search the full musical X extent of a staff before detecting or applying barlines.

For each staff:

1. Enumerate pitch steps from approximately `-6` through `14`.
2. For each step, follow `staffStepYAt(staff, step, x)` across X.
3. Sample X at approximately `0.15 to 0.20 * localSpacing`.
4. At each X, search a small vertical refinement range around the expected curve, approximately `+/- 0.25 * localSpacing`.
5. Extract a normalized local patch based on local staff spacing.
6. Evaluate multiple oval templates:
   - filled and hollow;
   - several rotations around the normal printed-notehead angle;
   - modest size variation.
7. Keep local maxima as candidates.

The candidate search must not depend on connected components because valid noteheads commonly touch stems, beams, and neighboring noteheads.

### Phase F: Score and classify noteheads

Each candidate receives a combined score rather than relying on NCC alone.

Positive features:

- filled-oval template score;
- hollow-oval/ring template score;
- oval rim coverage;
- plausible width and height relative to local spacing;
- foreground symmetry around the candidate center;
- a compact horizontal body around the pitch position;
- optional stem touching the left or right edge of the oval.

Negative features:

- shape is only a narrow vertical line;
- shape is only a narrow horizontal line;
- shape extends like a beam through both sides without an oval body;
- shape is too large, too small, or too rectangular;
- center is too far from the nearest pitch curve;
- evidence exists only in the staff-only mask.

Classification:

1. Locate the notehead first.
2. Compare center fill and rim fill in the staff-suppressed patch.
3. Classify as hollow only when rim evidence is strong and center evidence is substantially lower.
4. Check for a nearby vertical stem.
5. Assign coarse duration:
   - hollow plus stem: half;
   - hollow without stem: whole;
   - filled: quarter.

Do not use original-mask center fill alone to classify hollow noteheads, because an on-line hollow notehead has staff ink through its center.

### Phase G: Pitch-aware non-max suppression

Replace the current generic 2D NMS.

1. First suppress duplicate candidates on the same staff step whose X centers overlap substantially.
2. Allow candidates on adjacent pitch steps to survive even when their notehead boxes overlap.
3. Suppress cross-step duplicates only when their refined image centers are effectively the same and one score is clearly weaker.
4. Group surviving candidates into chord onsets by X overlap and stem evidence.
5. Remove the hard cap of two notes per onset.
6. Preserve pitch order within a chord.

This directly fixes the current loss of chords containing a second.

### Phase H: Detect barlines after notes

1. Evaluate vertical coverage between `staffLineYAt(staff, 0, x)` and `staffLineYAt(staff, 4, x)`.
2. Use local curved geometry at every X.
3. Reject candidate barlines that strongly overlap a detected notehead/stem group.
4. Group adjacent barline columns.
5. Assign already-detected notes to measure ranges.
6. If no reliable barlines exist, return one measure containing all notes rather than dropping them.

### Phase I: Clef and pitch conversion

Keep the existing treble/bass override workflow.

1. Detect or infer clef separately from notehead location.
2. Store each note's staff step as the primary geometric result.
3. Convert staff step to note name/octave only after clef selection.
4. If the user overrides the clef, recompute note names from preserved staff steps.

## 8. Trace Overlay and Manual Editing Changes

Update `TraceImageOverlay.svelte` so that UI behavior uses the shared curved geometry.

### Drawing

- Draw each detected staff line as an SVG polyline or path from sampled points.
- Draw extra above/below guide curves using `staffStepYAt()`.
- Draw optional confidence-colored path segments in debug mode.
- Draw notehead candidate boxes and final centers using their actual refined positions.

### Clicking and dragging

- `nearestStaff(x, y)` must compare against the local staff envelope at X.
- A click's pitch must come from `nearestStaffStepAt(staff, x, y)`.
- A dragged mark must snap to `staffStepYAt(staff, step, x)`.
- Rests should be drawn on the locally evaluated middle line, not a global Y.
- The displayed label, playback pitch, and saved pitch must all use the same calculated step.

### Auto Match

- Auto Match should use final accepted noteheads only.
- Preserve `step`, score, hollow/filled classification, and confidence in debug data.
- Keep manual correction available for every auto-matched mark.

## 9. Debug Data and Diagnostics

Extend debug output so failures can be attributed to a specific stage.

Per staff:

- seed center and spacing;
- sampled five-line paths;
- local spacing;
- path confidence;
- detected X extent.

Per notehead candidate:

- X/Y center;
- staff step;
- filled score;
- hollow score;
- shape score;
- final confidence;
- accepted/rejected status;
- rejection reason.

Suggested rejection reasons:

```text
below-template-threshold
too-far-from-pitch-curve
line-only
stem-only
beam-like
bad-aspect-ratio
weak-rim
duplicate-same-step
duplicate-center
```

Debug overlay layers:

1. coarse staff seeds;
2. final curved staff paths;
3. staff-only mask;
4. all notehead candidates;
5. rejected candidate reason on hover/title;
6. final accepted noteheads and pitch labels;
7. post-note barlines and measure bounds.

## 10. Implementation Tasks

### Task 1: Establish tests and baseline

- Add `vitest` and a `test` script.
- Add deterministic binary-mask drawing helpers.
- Add tests that document current failures before replacing behavior.
- Add a small supplied-image crop as a fixture if the image can be made available as a repository file and is approved for committing.
- Record baseline:
  - detected staff count;
  - staff-line error;
  - accepted notehead count;
  - notehead precision/recall;
  - pitch-step accuracy;
  - runtime.

### Task 2: Introduce shared OMR types and geometry helpers

- Extract public and internal types from `image-omr.ts`.
- Add path interpolation.
- Add local spacing calculation.
- Add step-to-Y and point-to-step conversion.
- Unit-test all geometry functions before using them in detection.

### Task 3: Replace staff detection with joint curved tracking

- Retain useful coarse projection logic for seed generation.
- Implement five-line comb scoring.
- Implement joint dynamic-programming tracking.
- Implement staff extent and confidence.
- Remove global slope as the primary geometry.
- Verify on straight, sloped, bowed, and broken synthetic staffs.

### Task 4: Make the overlay and manual tracer geometry-correct

- Draw curved paths.
- Update nearest-staff logic.
- Update click pitch calculation.
- Update drag snapping.
- Update rest placement.
- Verify that clicking directly on every visible line/space returns the expected step across the full width.

This task occurs before notehead matching so geometry can be visually verified independently.

### Task 5: Implement curved staff-line masking

- Rasterize tracked paths.
- Identify removable path-following line ink.
- Preserve broader symbol crossings.
- Add debug visualization.
- Test noteheads on lines, stems through lines, and broken staff lines.

### Task 6: Replace notehead candidate search and scoring

- Implement staff-relative patch sampling.
- Add rotated and scaled filled/hollow templates.
- Add local center refinement.
- Add combined shape score.
- Add filled/hollow classification.
- Add stem presence classification.
- Add rejection reasons and debug scores.

### Task 7: Replace NMS and chord grouping

- Suppress duplicates per pitch step.
- Preserve adjacent-step notes.
- Remove the two-note chord cap.
- Group chord onsets by X overlap and stem evidence.
- Test seconds, thirds, stacked chords, and closely spaced sequential notes.

### Task 8: Decouple notes from measures

- Detect notes across the full staff first.
- Rewrite barline detection against curved staff geometry.
- Assign notes to measures afterward.
- Use a single fallback measure when bars are unreliable.
- Remove the hard-coded first-measure note-search cutoff.

### Task 9: Integrate, tune, and document

- Wire final debug data into Auto Match.
- Keep clef override recomputation.
- Tune thresholds only against the fixture suite, not one image.
- Run build and tests.
- Document remaining limitations in the UI warning text.

## 11. Test Matrix

### Staff geometry tests

Generate binary fixtures for:

- perfectly horizontal staff;
- globally sloped staff;
- smooth upward bow;
- smooth downward bow;
- S-shaped local bend;
- changing local spacing from perspective;
- one faint line;
- one broken line;
- noteheads and stems obscuring line segments;
- nearby beams that must not be tracked as staff lines;
- two close staves that must remain separate.

Assertions:

- exactly the expected staff count;
- all five lines remain ordered;
- no path crosses another;
- path error is measured in units of local staff spacing;
- local spacing remains plausible and smooth.

### Notehead tests

Generate fixtures for:

- filled notehead in every line and space;
- hollow notehead in every line and space;
- filled and hollow noteheads crossed by a staff line;
- rotated noteheads;
- slightly oversized and undersized noteheads;
- notehead touching an up-stem;
- notehead touching a down-stem;
- beamed noteheads;
- ledger-line notes;
- chord containing a second;
- chord containing several pitches;
- sequential notes with close X positions;
- barlines, stems, beams, clefs, and dots that must not become noteheads.

Assertions:

- expected notehead center match;
- expected staff step;
- expected filled/hollow class;
- no false note from line-only, stem-only, or beam-only shapes;
- adjacent-step chord notes both survive.

### UI geometry tests

- The SVG staff path visually follows debug geometry.
- Clicking each line and space at left, center, and right gives the same intended staff step.
- Dragging horizontally along a curved line preserves pitch.
- Dragging vertically changes exactly one step per line/space move.
- Clef override changes note name but not stored staff step.

### Real-image acceptance fixture

For the supplied image or an approved crop:

- Curved overlay lines visually stay on the real staff lines.
- No systematic vertical drift across the staff.
- Most visible noteheads are found.
- Obvious stems and beams are not labeled as notes.
- Hollow noteheads are found whether they are on a line or in a space.
- Auto Match labels correspond to the nearest visible line/space.

## 12. Acceptance Criteria

The implementation is complete only when all of the following are true.

### Geometry

- On synthetic fixtures, median staff-path error is at most `0.10 * localSpacing`.
- On synthetic fixtures, 95th-percentile staff-path error is at most `0.20 * localSpacing`.
- All expected staves are found in the supplied acceptance image.
- The overlay follows local bends instead of drawing one straight slope or horizontal line.

### Noteheads

- At least 95 percent precision and 95 percent recall on clean synthetic fixtures.
- At least 90 percent precision and 90 percent recall on distorted synthetic fixtures.
- 100 percent pitch-step accuracy for accepted synthetic noteheads.
- Hollow noteheads on lines and spaces are both represented in passing tests.
- Adjacent-step chord noteheads are both preserved.

### Regression and UX

- `bun run test` passes.
- `bun run build` passes.
- Manual click and drag use the same geometry as Auto Match.
- A barline-detection failure does not cause detected notes to disappear.
- Debug output explains why candidates were rejected.

### Performance

- Benchmark recognition on representative 1600-pixel and 2400-pixel images.
- Avoid accidental quadratic scans over the full page.
- Use typed arrays and staff-local regions.
- If recognition blocks the UI for an unacceptable duration after algorithmic optimization, move the pure recognition pipeline into a Web Worker as a follow-up performance task without changing detection behavior.

## 13. Risks and Mitigations

### Risk: staff tracker jumps onto beams

Mitigation:

- score all five lines jointly;
- penalize missing staff-comb structure;
- constrain local movement and curvature;
- require sustained confidence.

### Risk: staff removal damages on-line noteheads

Mitigation:

- remove only thin path-following ink;
- preserve broad and vertical crossings;
- score candidates against both original and staff-suppressed masks.

### Risk: hollow notehead is mistaken for filled because a staff line crosses it

Mitigation:

- classify hollow/filled after curved line suppression;
- use rim-versus-center evidence;
- do not classify from original-mask center fill alone.

### Risk: notehead templates overfit one engraving style

Mitigation:

- use several rotations and modest scales;
- combine template score with geometry features;
- tune against generated variations and a real fixture.

### Risk: false positives in clef and time-signature areas

Mitigation:

- use full shape scoring and pitch-curve distance;
- apply only a soft left-header penalty, not a hard X cutoff;
- keep rejection reasons visible for tuning.

### Risk: pure TypeScript is too slow

Mitigation:

- search only staff-local bands and pitch curves;
- reuse typed-array buffers;
- cache normalized templates;
- profile before adding a large dependency;
- use a Web Worker if UI responsiveness remains poor.

## 14. Recommended Implementation Order

The implementation should be delivered in this order:

1. Tests and baseline.
2. Curved staff geometry.
3. Curved overlay and correct manual pitch mapping.
4. Curved staff-line mask.
5. Filled/hollow notehead matching.
6. Pitch-aware NMS and chord grouping.
7. Post-note barline/measure assignment.
8. Real-image tuning, build verification, and documentation.

Do not begin by tuning current NCC thresholds. The supplied failure is caused primarily by incorrect geometry and stage coupling, so threshold-only changes would remain brittle.

## 15. Confirmation Gate

No tracer implementation changes should be made until this plan is confirmed.

After confirmation, implementation should remain limited to the scope above. Any decision to add a learned model, OpenCV.js, a server-side service, or full rhythm recognition should be treated as a separate proposal.
