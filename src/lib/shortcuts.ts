import { app } from '$lib/state.svelte';
import { togglePlayback, stopPlayback } from '$lib/playback';
import { playMidi } from '$lib/audio';
import { locateNote } from '$lib/editor';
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
    group: 'Measures & playback',
    items: [
      { keys: 'Ctrl + B', action: 'Add a measure at the end' },
      { keys: 'Insert', action: 'Insert a measure before the cursor' },
      { keys: 'Ctrl + Delete', action: 'Delete the selected measure' },
      { keys: 'Ctrl + C / Ctrl + V', action: 'Copy / paste a measure' },
      { keys: 'Space', action: 'Play / stop from the cursor' },
      { keys: 'Esc', action: 'Clear selection' },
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

function previewFocus(): void {
  const location = locateNote(app.currentSheet, app.focusNoteId);
  if (location && !location.note.isRest) playMidi(app.notePitchMidi(location.note), 0.45);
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
    if (app.inputMode) { app.inputMode = false; return true; }
    app.clearSelection();
    return true;
  }
  if (typing) return false;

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
        void app.copyMeasureToClipboard();
        return true;
      case 'v':
        void app.pasteMeasureFromClipboard();
        return true;
      case 'l':
        app.startLyrics();
        return true;
      case 'b':
        app.appendMeasure();
        return true;
      case '3':
        app.toggleTriplet();
        return true;
      case 's':
        app.saveNow();
        app.notify('Saved on this device');
        return true;
      case 'ArrowUp':
        app.transposeFocus(12);
        previewFocus();
        return true;
      case 'ArrowDown':
        app.transposeFocus(-12);
        previewFocus();
        return true;
      case 'Delete':
        if (app.measureSelected) app.deleteMeasureAt(app.cursorMeasureIndex);
        return true;
    }
    return false;
  }

  if (mod && event.altKey) {
    if (event.code === 'Digit1') { app.setSelectedVoice(1); return true; }
    if (event.code === 'Digit2') { app.setSelectedVoice(2); return true; }
    return false;
  }

  if (event.altKey) {
    if (key === 'ArrowUp') { app.moveStaffFocus(-1); return true; }
    if (key === 'ArrowDown') { app.moveStaffFocus(1); return true; }
    return false;
  }

  if (/^[a-g]$/i.test(key)) {
    const name = key.toUpperCase() as NoteName;
    app.enterLetter(name, { chord: event.shiftKey });
    previewFocus();
    return true;
  }

  const duration = DIGIT_DURATIONS[key];
  if (duration) {
    app.setSelectedDuration(duration);
    return true;
  }

  switch (key) {
    case '0':
      app.enterRest();
      return true;
    case '.':
      app.toggleDotted();
      return true;
    case '+':
      app.toggleTie();
      return true;
    case '#':
      app.setAccidental('#');
      previewFocus();
      return true;
    case '-':
      app.setAccidental('b');
      previewFocus();
      return true;
    case '=':
      app.setAccidental('n');
      previewFocus();
      return true;
    case 'n':
    case 'N':
      app.inputMode = !app.inputMode;
      return true;
    case 'ArrowUp':
      app.transposeFocus(1);
      previewFocus();
      return true;
    case 'ArrowDown':
      app.transposeFocus(-1);
      previewFocus();
      return true;
    case 'ArrowLeft':
      app.moveSelection(-1);
      previewFocus();
      return true;
    case 'ArrowRight':
      app.moveSelection(1);
      previewFocus();
      return true;
    case 'Delete':
      app.deleteSelection();
      return true;
    case 'Backspace':
      app.backspace();
      return true;
    case 'Insert':
      app.insertMeasureAt(app.cursorMeasureIndex);
      return true;
    case 'Home':
      if (app.activeStaffId) app.placeCursor(app.activeStaffId, 0);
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
