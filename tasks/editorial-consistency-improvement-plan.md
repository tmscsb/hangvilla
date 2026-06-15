# Editorial Consistency Improvement Plan

## Objective

Make every editing action predictable, reversible, and structurally valid across:

- notes, rests, chords, durations, and dots;
- Voice 1 and Voice 2;
- measures and linked staff systems;
- staff link, merge, sequential merge, and split operations;
- desktop, tablet, mobile, keyboard, pointer, and piano input.

This plan treats the score model as the source of truth. Renderer-specific fixes must not
hide invalid score state or create behavior differences between single and linked staves.

## Audit Summary

### P0: Data corruption or silent edit failure

1. **Replacing a selected rest with piano input can leave it as a rest.**
   - `replaceSelectedNote()` copies the global `isRest` input state into the replacement.
   - Selecting a rest synchronizes `isRest = true`, so pitched replacement changes hidden
     pitch fields while the event remains a rest.
   - The toolbar can also remain in rest mode after a successful pitched replacement.

2. **Inserting before a selected chord member can break the chord.**
   - Insert-before uses the selected member's array index instead of the chord root index.
   - Inserting a non-chord event between root and member causes `normalizeChordFlags()` to
     reinterpret the selected member and later members as sequential events.

3. **Duration changes can silently do nothing when the selected event needs to move.**
   - `reflowMeasuresFrom()` rejects a valid reflow when the selected anchor moves out of
     its original measure.
   - The UI receives no error and continues showing the old duration.

4. **Replacing a chord root with a rest can turn chord tones into sequential notes.**
   - A rest cannot be a chord root, but the current replacement path normalizes the
     remaining members into independent timed events.
   - The product needs an explicit policy: convert the whole chord to one rest, or reject
     with visible feedback. The recommended policy is whole-chord-to-rest.

### P1: Structural editing inconsistencies

5. **Measure insertion and deletion affect only one staff inside a linked system.**
   - Linked staves represent one synchronized system, but structural segment edits can
     make their measure indexes diverge.
   - Repeat markers and copy/paste also need a documented linked-system scope.

6. **Changing time signature does not reflow or validate existing measures.**
   - A change from a larger capacity to a smaller capacity can leave overfull measures.
   - Rendering and later edits then operate on invalid score structure.

7. **Voice cursor state can become stale after staff merge/split/remove operations.**
   - `selectedMeasureIdV2`, `selectedVoice`, and active staff are not consistently
     reconciled after structural edits.
   - Subsequent insertion can target a fallback measure or recreate Voice 2 unexpectedly.

8. **Voice 1 and Voice 2 append behavior is implemented differently.**
   - Voice 1 creates a measure immediately after an overflowing target.
   - Voice 2 scans forward for capacity, then appends a measure.
   - Both voices need one chronological insertion/reflow policy.

9. **Sequential staff merge stores a fragile `splitAt` index.**
   - Later measure insertion/deletion before the boundary can make split restore the wrong
     sections.
   - The boundary must be adjusted during structural edits or represented by stable IDs.

### P2: Interaction and feedback inconsistencies

10. **Selection semantics vary by surface.**
    - Staff background selection directly mutates state in `StaffCard`.
    - Note, measure, linked-system, and trace selection use different clearing rules.
    - Replace, chord, rest, and voice modes can remain active when they no longer apply.

11. **Invalid or rejected edits are silent.**
    - Over-capacity replacement, invalid chord action, failed paste, and unavailable merge
      return without user-visible feedback.
    - A small editorial status/toast channel should explain why an action was rejected.

12. **Desktop and mobile expose different segment operations.**
    - Desktop exposes insert and repeat controls.
    - Mobile exposes only copy and paste for selected segments.

13. **Copy/paste validation is incomplete.**
    - Clipboard measures are shape-checked but not normalized and validated against the
      current time signature, chord structure, or voice capacities before replacement.

14. **Record mode, replace mode, and chord mode overlap ambiguously.**
    - Input routing depends on mode ordering in `App.svelte`.
    - The UI does not clearly communicate the effective action for the next piano key.

## Editorial Invariants

All implementation work must preserve these invariants:

1. Every non-chord event advances exactly one voice timeline.
2. Every chord member is contiguous after its root, has the same voice/duration/dot, and
   does not advance time.
3. A rest cannot be a chord root or chord member.
4. Each voice's used duration in a measure is less than or equal to measure capacity.
5. A selected note ID always exists on the active staff.
6. A selected measure cursor ID always exists on the active staff, or is `null`.
7. Linked systems have aligned structural measure counts after insert/delete operations.
8. Every score mutation creates exactly one undo step.
9. Undo and redo restore both score data and meaningful editing selection.
10. The rendered preview and insertion cursor identify the same destination used by the
    mutation.

## Implementation Plan

### Phase 1: Core note edit correctness

1. Make pitched replacement explicitly produce a pitched note.
2. Synchronize input controls from the selected note after every replacement attempt.
3. Resolve insert-before destinations to the selected chord root.
4. Allow reflow to move the selected event and update its measure cursor afterward.
5. Define and implement chord-to-rest behavior.
6. Add a score invariant validator for development and tests.

Acceptance criteria:

- Replacing a rest with a piano key produces a visible pitched note.
- Inserting before any chord member preserves the original chord.
- Expanding a note duration either reflows successfully or reports a clear rejection.
- No note edit creates a rest chord or over-capacity voice.

### Phase 2: Unified selection and cursor model

1. Add centralized state methods for selecting a staff, note, measure, and voice.
2. Add `reconcileEditingSelection()` after every structural mutation and snapshot restore.
3. Clear or remap both voice cursors after merge, split, remove, paste, and delete.
4. Define mode transitions:
   - selecting a rest sets rest editing state;
   - pitched replacement exits rest state;
   - selecting a different voice moves to that voice's valid cursor;
   - chord mode disables itself when no pitched note is selected;
   - replace mode disables itself when note selection is cleared.
5. Replace direct component mutation of selection fields with state methods.

Acceptance criteria:

- No editing action leaves stale selected IDs.
- The next input destination is visible and matches the actual mutation.
- Selection behavior is identical in single and linked renderers.

### Phase 3: Measure and linked-system structural editing

1. Introduce a structural edit scope resolver:
   - unlinked staff: active staff only;
   - linked system: every staff in the group.
2. Make insert/delete measure operate at the same index across the scope.
3. Preserve or intentionally clear repeat markers according to operation.
4. Decide copy/paste scope:
   - initial implementation: paste active staff content only while preserving system
     measure alignment;
   - future extension: multi-staff system clipboard.
5. Adjust sequential merge split boundaries during measure insertion/deletion.
6. Reconcile active measure selection to the newly inserted or nearest surviving measure.

Acceptance criteria:

- Linked staves cannot diverge in measure count through UI segment operations.
- Sequentially merged staff can be split correctly after segment edits.
- Undo/redo restores the entire structural operation in one step.

### Phase 4: Voice editing and reflow unification

1. Extract one voice-aware insertion/reflow engine.
2. Use it for append, insert-before, duration change, delete, replace, paste, and record.
3. Preserve the other voice by measure index while reflowing one voice.
4. Define overflow behavior consistently for both voices.
5. Validate merge-as-voices input and output capacities.
6. Reconcile voice cursors after merge/split.

Acceptance criteria:

- Equivalent Voice 1 and Voice 2 edits produce equivalent timeline behavior.
- Editing one voice does not reorder or remove the other voice.
- Merge-as-voices followed by split restores equivalent musical content.

### Phase 5: Time signature, clipboard, and validation

1. On time-signature change, reflow every staff and voice into the new capacity.
2. Reject durations larger than the new measure capacity with visible feedback.
3. Normalize and validate clipboard content before paste.
4. Validate imported/replaced staff measures before committing.
5. Add an editorial status channel for rejected edits and completed structural actions.

Acceptance criteria:

- A time-signature change never leaves an overfull measure.
- Invalid clipboard/import content cannot corrupt the active score.
- Rejected actions explain the reason.

### Phase 6: UI consistency and accessibility

1. Show the effective next piano action: append, replace, add chord tone, or rest.
2. Add mobile controls for insert segment and repeat markers.
3. Disable impossible actions instead of allowing silent no-ops.
4. Provide accessible labels and pressed/disabled state for all editorial modes.
5. Keep selection and cursor visible while horizontally scrolling.

## Automated Test Strategy

The repository currently has no dedicated test suite. Add focused unit tests around pure
editorial transforms before broad UI automation.

### Unit tests

- chord grouping and root resolution;
- pitched-note/rest replacement;
- chord-to-rest conversion;
- insertion before root and each chord member;
- duration expansion and contraction across measure boundaries;
- deletion of root, middle, and final chord member;
- independent Voice 1 and Voice 2 reflow;
- time-signature capacity changes;
- linked-system measure insert/delete;
- sequential merge boundary adjustment;
- merge-as-voices and split-voices round trip;
- clipboard normalization and rejection;
- selection reconciliation after each structural operation;
- one undo step per command and exact redo restoration.

### Integration tests

- state command followed by MusicXML build and OSMD render;
- single and linked renderer insertion cursor agrees with mutation destination;
- undo/redo after each toolbar command;
- persisted sheet reload retains valid structure and clears transient invalid selection.

## Full UI Testing Plan

Run every applicable scenario at desktop (1280x720), tablet (900x900), and mobile
(390x844). Repeat core note scenarios with mouse/touch and keyboard/piano keys.

### A. Selection and navigation

1. Select/deselect a note, chord root, chord member, rest, measure, staff, and linked staff.
2. Switch V1/V2 before and after selection.
3. Scroll horizontally and confirm cursor/selection remains on the intended event.
4. Switch sheets with an active note/measure selection.
5. Verify selection after undo and redo.

Expected:

- exactly one clear editing target;
- controls reflect selected event;
- no stale highlight or offscreen mutation target.

### B. Note entry and preview

1. Add all durations, dotted and undotted, to empty and partially filled measures.
2. Fill a measure exactly; add one more note; verify next measure destination.
3. Add notes in V1 and V2 with uneven rhythms.
4. Hover/click measure positions in record mode.
5. Compare preview/cursor location with the inserted note location.

Expected:

- preview has readable spacing;
- click pitch and inserted pitch match;
- V1/V2 overflow behavior is consistent.

### C. Replace and duration editing

1. Replace pitched note with every piano pitch.
2. Replace a rest with a pitched note.
3. Change selected note duration shorter/longer, dotted/undotted.
4. Expand a note so later events move to another measure.
5. Contract a note so later events move back.
6. Repeat for V2 and chord members.

Expected:

- selection follows the edited event;
- controls update immediately;
- no silent rejection or hidden pitch change.

### D. Rest editing

1. Insert rest with no selection.
2. Insert rest before a selected note, chord root, and chord member.
3. Change rest duration and dot.
4. Replace rest with note.
5. Convert selected pitched event/chord to rest once that command exists.

Expected:

- rests never participate in chords;
- inserting before a chord preserves the chord;
- rest mode does not leak into later pitched replacement.

### E. Chord editing

1. Add chord tone to a selected pitched root and every existing member.
2. Reject duplicate pitch.
3. Delete root, middle, and final member.
4. Drag each member's pitch.
5. Change duration/dot from each member.
6. Attempt chord mode with rest/no selection.

Expected:

- chord remains one timed event;
- all members share duration/dot/voice;
- impossible actions are disabled or explained.

### F. Delete, undo, and redo

1. Delete selected note, chord member, rest, measure, staff, and linked-system measure.
2. Backspace with insertion cursor and no explicit selection.
3. Undo/redo every editorial action once and in multi-action sequences.
4. Verify one user command equals one undo step.

Expected:

- restored score and selection are exact;
- no unrelated mode or cursor changes.

### G. Segment operations

1. Select, copy, and paste empty/full/mixed-voice measures.
2. Paste across time signatures and reject/normalize invalid content.
3. Insert/delete first, middle, and final measures.
4. Toggle repeat start/end and undo/redo.
5. Repeat all operations in linked systems.

Expected:

- structure remains aligned;
- pasted IDs are unique;
- repeats and selection remain intentional.

### H. Staff link, merge, and split

1. Link/unlink two and three staves.
2. Split one connection and unlink all.
3. Merge adjacent staves as voices with equal/unequal measure counts.
4. Split voices and compare content.
5. Sequential merge, edit around boundary, then split.
6. Move/remove a selected or linked staff, then edit.

Expected:

- content and clefs remain correct;
- active staff/voice/cursors remain valid;
- undo/redo is one structural step.

### I. Settings and import workflows

1. Change time signature with empty, full, over-capacity-risk, chord, and mixed-voice scores.
2. Change key signature and verify pitch spelling/playback.
3. Change tempo during record input.
4. Import/replace staff from trace and verify selection/history.
5. Reload persisted state after each structural category.

Expected:

- score invariants hold after every settings/import action;
- rejected content is explained.

### J. Responsive and accessibility

1. Repeat note, rest, chord, replace, voice, copy/paste, insert/delete, repeat, undo/redo
   from desktop toolbar and mobile bottom sheets.
2. Keyboard-only navigation and shortcuts.
3. Verify focus, accessible names, pressed state, disabled state, and dialogs.
4. Verify no control is available on only one responsive surface without an intentional
   product decision.

## Initial Implementation Slice

Start immediately after this plan with:

1. pitched replacement of rests;
2. chord-safe insert-before;
3. selected-event reflow across measure boundaries;
4. post-edit selection/input synchronization;
5. production build and focused browser verification.

This slice addresses the highest-risk corruption and silent-failure cases without changing
linked-system structural semantics before those rules are fully implemented.

## Implementation Progress

Completed in the initial slice:

- [x] Pitched piano replacement explicitly converts a selected rest into a pitched note.
- [x] Replacement synchronizes duration, dot, rest, and voice controls from the resulting
      selected note.
- [x] Insert-before resolves a selected chord member to its chord root and preserves the
      original chord.
- [x] Duration/replacement reflow may move the selected event across measures.
- [x] Selection follows the moved event's new measure cursor.
- [x] Focused browser verification for rest replacement, cross-measure duration expansion,
      chord-safe rest insertion, and retained note selection.

Next implementation slice:

- [ ] Centralized selection reconciliation after staff merge, split, remove, and sheet
      changes.
- [ ] Linked-system structural measure insert/delete.
- [ ] Sequential merge boundary preservation during structural edits.
- [ ] Unified Voice 1/Voice 2 append and reflow policy.
