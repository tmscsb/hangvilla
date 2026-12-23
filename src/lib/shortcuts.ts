import { app } from '$lib/state.svelte';
import { togglePlayback, stopPlayback } from '$lib/playback';
import type { Duration, NoteName } from '$lib/music';

/** MuseScore digit → duration (3 = 16th … 7 = whole). */
export const DIGIT_DURATIONS: Record<string, Duration> = {
  '3': '16',
  '4': '8',
  '5': '4',
  '6': '2',
  '7': '1',
};

export interface ShortcutHelp {
  keys: string;
  action: string;
}

export const SHORTCUT_HELP: Array<{ group: string; items: ShortcutHelp[] }> = [
  {
    group: 'Note entry',
    items: [
      { keys: 'A – G', action: 'Enter a note (nearest octave), or re-pitch the selected note' },
      { keys: 'Shift + A – G', action: 'Add a note to the chord' },
      { keys: '0', action: 'Rest' },
      { keys: '3 4 5 6 7', action: '16th, 8th, quarter, half, whole' },
      { keys: '.', action: 'Dot' },
      { keys: 'Ctrl + 3', action: 'Triplet' },
      { keys: '+', action: 'Tie to the next note' },
      { keys: '#  -  =', action: 'Sharp, flat, natural' },
      { keys: 'N', action: 'Tap-to-place mode on/off' },
    ],
  },
  {
    group: 'Editing',
    items: [
      { keys: '↑ ↓', action: 'Pitch up/down a semitone' },
      { keys: 'Ctrl + ↑ ↓', action: 'Pitch up/down an octave' },
      { keys: '← →', action: 'Previous / next note' },
      { keys: 'Alt + ↑ ↓', action: 'Staff above / below' },
      { keys: 'Ctrl + Alt + 1 / 2', action: 'Voice 1 / voice 2' },
      { keys: 'Delete', action: 'Delete note (or clear selected measure)' },
      { keys: 'Backspace', action: 'Delete the previous note' },
      { keys: 'Ctrl + L', action: 'Type lyrics' },
      { keys: 'Ctrl + Z / Ctrl + Y', action: 'Undo / redo' },
    ],
  },
  {
    group: 'Selecting & marks',
    items: [
      { keys: 'Shift + ← →', action: 'Select more notes or measures' },
      { keys: 'Shift + ↑ ↓', action: 'Select the measures of more staves' },
      { keys: 'Ctrl + A', action: 'Select everything' },
      { keys: 'M', action: 'Dynamics, marks, words, repeats, endings, changes of key, time and tempo' },
      { keys: 'S', action: 'Slur' },
      { keys: '<  >', action: 'Getting louder / softer' },
      { keys: 'H  ,', action: 'Fermata / breath' },
      { keys: 'Shift + S N V', action: 'Staccato, tenuto, accent' },
      { keys: 'J', action: 'Same sound, other letter (F♯ ⇄ G♭)' },
    ],
  },
  {
    group: 'Measures & playback',
    items: [
      { keys: 'Ctrl + B', action: 'Add a measure at the end' },
      { keys: '|', action: 'End the measure here (when there is no time signature)' },
      { keys: 'Insert', action: 'Insert a measure before the cursor' },
      { keys: 'Ctrl + Delete', action: 'Delete the selected measures' },
      { keys: 'Ctrl + C / X / V', action: 'Copy / cut / paste the selected notes or measures' },
      { keys: 'Space', action: 'Play / stop from the cursor' },
      { keys: 'Esc', action: 'Clear selection' },
      { keys: 'E', action: 'While reading: start editing' },
      { keys: '← →', action: 'While reading: bar to play from' },
      { keys: '?', action: 'This list' },
    ],
  },
];

export interface ShortcutHost {
  openHelp: () => void;
  closeOverlays: () => boolean;
}

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
  if (el.tagName === 'INPUT') {
    const type = (el as HTMLInputElement).type;
    return !['button', 'checkbox', 'radio', 'range', 'file'].includes(type);
  }
  return false;
}

/** Global editor shortcuts. Returns true when the key was handled. */
export function handleEditorKey(event: KeyboardEvent, host: ShortcutHost): boolean {
  if (app.traceOpen || app.lyricEditing) return false;
  if (event.isComposing) return false;
  const typing = isTypingTarget(event.target);
  const mod = event.ctrlKey || event.metaKey;
  const key = event.key;
  const lower = key.length === 1 ? key.toLowerCase() : key;

  if (key === 'Escape') {
    if (host.closeOverlays()) return true;
    if (app.isPlaying) { stopPlayback(); return true; }
    if (app.inputMode) { app.toggleInputMode(false); return true; }
    if (app.marksOpen && !app.selectedNoteId && !app.measureSelected) { app.setMarksOpen(false); return true; }
    app.clearSelection();
    return true;
  }
  if (typing) return false;

  if (app.mode === 'view') {
    // Reading a score: only listening and moving the starting bar; nothing can change it.
    if (mod || event.altKey) return false;
    const last = Math.max(0, (app.currentSheet.staves[0]?.measures.length ?? 1) - 1);
    const startAt = (measureIndex: number) => {
      const staffId = app.activeStaffId ?? app.currentSheet.staves[0]?.id;
      if (staffId) app.run({ kind: 'placeCursor', staffId, measureIndex: Math.max(0, Math.min(last, measureIndex)) }, { silent: true });
    };
    switch (key) {
      case ' ': void togglePlayback(); return true;
      case 'e': case 'E': app.setMode('edit'); return true;
      case 'ArrowLeft': startAt(app.cursorMeasureIndex - 1); return true;
      case 'ArrowRight': startAt(app.cursorMeasureIndex + 1); return true;
      case 'Home': startAt(0); return true;
      case '?': host.openHelp(); return true;
    }
    return false;
  }

  if (mod && !event.altKey) {
    switch (lower) {
      case 'z':
        if (event.shiftKey) app.redo(); else app.undo();
        return true;
      case 'y':
        app.redo();
        return true;
      case 'c':
        if (window.getSelection()?.toString()) return false;
        void app.copyToClipboard();
        return true;
      case 'x':
        void app.cutToClipboard();
        return true;
      case 'a':
        app.run({ kind: 'selectAll' });
        return true;
      case 'v':
        void app.pasteFromClipboard();
        return true;
      case 'l':
        app.startLyrics();
        return true;
      case 'b':
        app.appendMeasure();
        return true;
      case '3':
        app.run({ kind: 'triplet' });
        return true;
      case 's':
        app.saveNow();
        app.notify('Saved on this device');
        return true;
      case 'ArrowUp':
        app.run({ kind: 'transpose', semitones: 12 });
        return true;
      case 'ArrowDown':
        app.run({ kind: 'transpose', semitones: -12 });
        return true;
      case 'Delete':
        if (app.measureSelected) app.deleteBars();
        return true;
    }
    return false;
  }

  if (mod && event.altKey) {
    if (event.code === 'Digit1') { app.run({ kind: 'voice', voice: 1 }); return true; }
    if (event.code === 'Digit2') { app.run({ kind: 'voice', voice: 2 }); return true; }
    return false;
  }

  if (event.altKey) {
    if (key === 'ArrowUp') { app.run({ kind: 'staffFocus', direction: -1 }); return true; }
    if (key === 'ArrowDown') { app.run({ kind: 'staffFocus', direction: 1 }); return true; }
    return false;
  }

  if (/^[a-g]$/i.test(key)) {
    const name = key.toUpperCase() as NoteName;
    app.run({ kind: 'letter', name, chord: event.shiftKey });
    return true;
  }

  if (event.shiftKey) {
    // Stretch the selection; signs MuseScore has on Shift too.
    switch (lower) {
      case 'ArrowLeft': app.run({ kind: 'extend', direction: -1 }); return true;
      case 'ArrowRight': app.run({ kind: 'extend', direction: 1 }); return true;
      case 'ArrowUp': app.run({ kind: 'extendStaff', direction: -1 }); return true;
      case 'ArrowDown': app.run({ kind: 'extendStaff', direction: 1 }); return true;
      case 's': app.run({ kind: 'mark', mark: 'staccato' }); return true;
      case 'n': app.run({ kind: 'mark', mark: 'tenuto' }); return true;
      case 'v': app.run({ kind: 'mark', mark: 'accent' }); return true;
    }
  }

  const duration = DIGIT_DURATIONS[key];
  if (duration) {
    app.run({ kind: 'duration', duration });
    return true;
  }

  switch (key) {
    case '0':
      app.run({ kind: 'rest' });
      return true;
    case '.':
      app.run({ kind: 'dot' });
      return true;
    case '|':
      app.run({ kind: 'barline' });
      return true;
    case '+':
      app.run({ kind: 'tie' });
      return true;
    case '#':
      app.run({ kind: 'accidental', accidental: '#' });
      return true;
    case '-':
      app.run({ kind: 'accidental', accidental: 'b' });
      return true;
    case '=':
      app.run({ kind: 'accidental', accidental: 'n' });
      return true;
    case 's':
      app.run({ kind: 'slur' });
      return true;
    case '<':
      app.run({ kind: 'hairpin', hairpin: 'cresc' });
      return true;
    case '>':
      app.run({ kind: 'hairpin', hairpin: 'dim' });
      return true;
    case 'h':
      app.run({ kind: 'mark', mark: 'fermata' });
      return true;
    case ',':
      app.run({ kind: 'mark', mark: 'breath' });
      return true;
    case 'j':
      app.run({ kind: 'respell' });
      return true;
    case 'm':
      app.setMarksOpen(!app.marksOpen);
      return true;
    case 'n':
    case 'N':
      app.toggleInputMode();
      return true;
    case 'ArrowUp':
      app.run({ kind: 'transpose', semitones: 1 });
      return true;
    case 'ArrowDown':
      app.run({ kind: 'transpose', semitones: -1 });
      return true;
    case 'ArrowLeft':
      app.run({ kind: 'move', direction: -1 });
      return true;
    case 'ArrowRight':
      app.run({ kind: 'move', direction: 1 });
      return true;
    case 'Delete':
      app.run({ kind: 'delete' });
      return true;
    case 'Backspace':
      app.run({ kind: 'backspace' });
      return true;
    case 'Insert':
      app.insertMeasureAt(app.cursorMeasureIndex);
      return true;
    case 'Home':
      if (app.activeStaffId) app.run({ kind: 'placeCursor', staffId: app.activeStaffId, measureIndex: 0 });
      return true;
    case ' ':
      void togglePlayback();
      return true;
    case '?':
      host.openHelp();
      return true;
  }
  return false;
}
