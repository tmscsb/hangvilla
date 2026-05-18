import type { Sheet, Staff, Note, Measure, Clef, Duration } from './music';
import { genId, midiToNoteInKey, noteToMidiInKey, getMeasureCapacity, durationToBeats } from './music';

const DURATIONS: Duration[] = ['1', '2', '4', '8', '16'];
const VERSION = 5;
export const SAVED_SHEET_STORAGE_KEY = 'hangvilla-saved-sheet-v1';

// 12 bits per note:
//   bit11    : isRest
//   bits10-4 : midi (0-127), 0 for rests
//   bits3-1  : duration index (0-4)
//   bit0     : dotted
function encodeNote12(note: Note, keySignature: number): number {
  const dIdx = DURATIONS.indexOf(note.duration);
  const d = note.dotted ? 1 : 0;
  if (note.isRest) return (1 << 11) | (dIdx << 1) | d;
  const midi = noteToMidiInKey(note.noteName, note.accidental, note.octave, keySignature);
  return ((midi & 0x7f) << 4) | (dIdx << 1) | d;
}

function decodeNote12(val: number, keySignature: number): Note {
  const isRest = !!((val >> 11) & 1);
  const dIdx = (val >> 1) & 0x7;
  const dotted = (val & 1) === 1;
  const duration = DURATIONS[Math.min(dIdx, 4)];
  if (isRest) {
    return { id: genId(), noteName: 'C', accidental: '', octave: 4, duration, dotted, isRest: true };
  }
  const midi = (val >> 4) & 0x7f;
  const { name, accidental, octave } = midiToNoteInKey(midi, keySignature);
  return { id: genId(), noteName: name, accidental, octave, duration, dotted, isRest: false };
}

// Pack 2 notes per 3 bytes (24 bits)
function packNotes(notes: Note[], keySignature: number): Uint8Array {
  const buf = new Uint8Array(Math.ceil(notes.length / 2) * 3);
  for (let i = 0; i < notes.length; i += 2) {
    const a = encodeNote12(notes[i], keySignature);
    const b = i + 1 < notes.length ? encodeNote12(notes[i + 1], keySignature) : 0;
    const off = (i >> 1) * 3;
    buf[off]     = (a >> 4) & 0xff;
    buf[off + 1] = ((a & 0xf) << 4) | ((b >> 8) & 0xf);
    buf[off + 2] = b & 0xff;
  }
  return buf;
}

function unpackNotes(buf: Uint8Array, count: number, keySignature: number): Note[] {
  const notes: Note[] = [];
  for (let i = 0; i < count; i += 2) {
    const off = (i >> 1) * 3;
    const a = ((buf[off] ?? 0) << 4) | ((buf[off + 1] ?? 0) >> 4);
    notes.push(decodeNote12(a, keySignature));
    if (i + 1 < count) {
      const b = (((buf[off + 1] ?? 0) & 0xf) << 8) | (buf[off + 2] ?? 0);
      notes.push(decodeNote12(b, keySignature));
    }
  }
  return notes;
}

function packChordFlags(notes: Note[]): Uint8Array {
  const buf = new Uint8Array(Math.ceil(notes.length / 8));
  for (let i = 0; i < notes.length; i++) {
    if (notes[i].chord) buf[i >> 3] |= 1 << (i & 7);
  }
  return buf;
}

function applyChordFlags(notes: Note[], flags: Uint8Array): Note[] {
  return notes.map((note, i) => {
    if (i === 0 || note.isRest || notes[i - 1]?.isRest) return note;
    return (flags[i >> 3] & (1 << (i & 7))) ? { ...note, chord: true } : note;
  });
}

function toBase64Url(buf: Uint8Array): string {
  let s = '';
  for (const b of buf) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

function fromBase64Url(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const remainder = b64.length % 4;
  if (remainder === 1) throw new Error('Invalid base64url length');
  const pad = remainder === 0 ? '' : '='.repeat(4 - remainder);
  const bin = atob(b64 + pad);
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}

function varSize(n: number): number {
  let size = 1;
  while (n >= 0x80) {
    n >>>= 7;
    size++;
  }
  return size;
}

function writeVar(buf: Uint8Array, p: number, n: number): number {
  while (n >= 0x80) {
    buf[p++] = (n & 0x7f) | 0x80;
    n >>>= 7;
  }
  buf[p++] = n;
  return p;
}

function readVar(buf: Uint8Array, p: number): [number, number] {
  let n = 0;
  let shift = 0;
  while (p < buf.length) {
    const b = buf[p++];
    n |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return [n, p];
    shift += 7;
  }
  throw new Error('Truncated varint');
}

function encodeMeasureFlags(measure: Measure): number {
  return (measure.repeatStart ? 1 : 0) | (measure.repeatEnd ? 2 : 0);
}

// v3 binary layout:
//   byte version, var title byte len, title, ts num, ts den, key+7, var tempo, var staff count
//   per staff: byte clef/group, var measure count, per measure: byte flags, var note count, packed 12-bit notes
export function encodeSheet(sheet: Sheet): string {
  const titleBytes = new TextEncoder().encode(sheet.title);
  const groupIds = [...new Set(
    sheet.staves.map(s => s.groupId).filter((g): g is string => !!g)
  )];
  const noteChunks = sheet.staves.map(st => st.measures.map(m => packNotes(m.notes, sheet.keySignature)));
  const chordChunks = sheet.staves.map(st => st.measures.map(m => packChordFlags(m.notes)));

  const totalSize =
    4 + titleBytes.length +
    varSize(titleBytes.length) +
    varSize(sheet.tempo) +
    varSize(sheet.staves.length) +
    sheet.staves.reduce((staffTotal, st, si) => {
      return staffTotal + 1 + varSize(st.measures.length) + st.measures.reduce((measureTotal, m, mi) => {
        return measureTotal + 1 + varSize(m.notes.length) + noteChunks[si][mi].length + chordChunks[si][mi].length;
      }, 0);
    }, 0);

  const buf = new Uint8Array(totalSize);
  let p = 0;

  buf[p++] = VERSION;
  p = writeVar(buf, p, titleBytes.length);
  buf.set(titleBytes, p); p += titleBytes.length;
  buf[p++] = sheet.timeSignature[0];
  buf[p++] = sheet.timeSignature[1];
  buf[p++] = sheet.keySignature + 7;
  p = writeVar(buf, p, sheet.tempo);
  p = writeVar(buf, p, sheet.staves.length);

  for (let si = 0; si < sheet.staves.length; si++) {
    const st = sheet.staves[si];
    const groupIdx = st.groupId ? groupIds.indexOf(st.groupId) + 1 : 0;
    buf[p++] = (st.clef === 'bass' ? 0x80 : 0) | (groupIdx & 0x7f);
    p = writeVar(buf, p, st.measures.length);
    for (let mi = 0; mi < st.measures.length; mi++) {
      const measure = st.measures[mi];
      const notes = measure.notes;
      const chunk = noteChunks[si][mi];
      const chordChunk = chordChunks[si][mi];
      buf[p++] = encodeMeasureFlags(measure);
      p = writeVar(buf, p, notes.length);
      buf.set(chunk, p);
      p += chunk.length;
      buf.set(chordChunk, p);
      p += chordChunk.length;
    }
  }

  return toBase64Url(buf);
}

export function decodeSheet(encoded: string): Sheet | null {
  try {
    const buf = fromBase64Url(encoded);
    if (buf[0] === 1) return decodeSheetV1(buf);
    if (buf[0] !== 2 && buf[0] !== 3 && buf[0] !== 4 && buf[0] !== VERSION) return null;
    const version = buf[0];
    let p = 1;

    let titleLen: number;
    [titleLen, p] = readVar(buf, p);
    const title = new TextDecoder().decode(buf.slice(p, p + titleLen));
    p += titleLen;

    const tsNum = buf[p++];
    const tsDen = buf[p++];
    const timeSignature: [number, number] = [tsNum, tsDen];
    const keySignature = buf[p++] - 7;
    let tempo: number;
    [tempo, p] = readVar(buf, p);
    let numStaves: number;
    [numStaves, p] = readVar(buf, p);

    const groupIdMap = new Map<number, string>();
    const staves: Staff[] = [];

    for (let si = 0; si < numStaves; si++) {
      const staffByte = buf[p++];
      const clef: Clef = (staffByte & 0x80) ? 'bass' : 'treble';
      const groupIdx = staffByte & 0x7f;
      const measures: Measure[] = [];
      let measureCount: number;
      [measureCount, p] = readVar(buf, p);

      for (let mi = 0; mi < measureCount; mi++) {
        const flags = version >= 3 ? buf[p++] : 0;
        let noteCount: number;
        [noteCount, p] = readVar(buf, p);
        const noteBytes = Math.ceil(noteCount / 2) * 3;
        const notesBuf = buf.slice(p, p + noteBytes);
        p += noteBytes;
        let notes = unpackNotes(notesBuf, noteCount, keySignature);
        if (version >= 4) {
          const chordBytes = Math.ceil(noteCount / 8);
          notes = applyChordFlags(notes, buf.slice(p, p + chordBytes));
          p += chordBytes;
        }
        measures.push({
          id: genId(),
          notes,
          repeatStart: (flags & 1) ? true : undefined,
          repeatEnd: (flags & 2) ? true : undefined,
        });
      }

      let groupId: string | undefined;
      if (groupIdx > 0) {
        if (!groupIdMap.has(groupIdx)) groupIdMap.set(groupIdx, genId());
        groupId = groupIdMap.get(groupIdx);
      }
      staves.push({ id: genId(), clef, measures, groupId });
    }

    return { id: genId(), title, timeSignature, keySignature, tempo, staves };
  } catch {
    return null;
  }
}

function decodeSheetV1(buf: Uint8Array): Sheet | null {
  let p = 1;
  const titleLen = buf[p++];
  const title = new TextDecoder().decode(buf.slice(p, p + titleLen));
  p += titleLen;

  const tsNum = buf[p++];
  const tsDen = buf[p++];
  const timeSignature: [number, number] = [tsNum, tsDen];
  const keySignature = buf[p++] - 7;
  const tempo = (buf[p++] << 8) | buf[p++];
  const numStaves = buf[p++];
  const capacity = getMeasureCapacity(timeSignature);

  const groupIdMap = new Map<number, string>();
  const staves: Staff[] = [];

  for (let si = 0; si < numStaves; si++) {
    const staffByte = buf[p++];
    const clef: Clef = (staffByte & 0x80) ? 'bass' : 'treble';
    const groupIdx = staffByte & 0x7f;
    const noteCount = (buf[p++] << 8) | buf[p++];
    const noteBytes = Math.ceil(noteCount / 2) * 3;
    const flat = unpackNotes(buf.slice(p, p + noteBytes), noteCount, keySignature);
    p += noteBytes;

    const measures: Measure[] = [];
    let cur: Note[] = [];
    let filled = 0;
    for (const note of flat) {
      const beats = durationToBeats(note.duration, note.dotted);
      if (cur.length > 0 && filled + beats > capacity + 0.001) {
        measures.push({ id: genId(), notes: cur });
        cur = [];
        filled = 0;
      }
      cur.push(note);
      filled += beats;
    }
    measures.push({ id: genId(), notes: cur });

    let groupId: string | undefined;
    if (groupIdx > 0) {
      if (!groupIdMap.has(groupIdx)) groupIdMap.set(groupIdx, genId());
      groupId = groupIdMap.get(groupIdx);
    }
    staves.push({ id: genId(), clef, measures, groupId });
  }

  return { id: genId(), title, timeSignature, keySignature, tempo, staves };
}

export function getShareUrl(sheet: Sheet): string {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('s', encodeSheet(sheet));
  return url.toString();
}

export function loadSheetFromUrl(): Sheet | null {
  if (typeof window === 'undefined') return null;
  const s = new URLSearchParams(window.location.search).get('s');
  return s ? decodeSheet(s) : null;
}

export function saveSheetToLocalStorage(sheet: Sheet): string {
  const encoded = encodeSheet(sheet);
  localStorage.setItem(SAVED_SHEET_STORAGE_KEY, encoded);
  return encoded;
}

export function loadSheetFromLocalStorage(): Sheet | null {
  if (typeof localStorage === 'undefined') return null;
  const encoded = localStorage.getItem(SAVED_SHEET_STORAGE_KEY);
  return encoded ? decodeSheet(encoded) : null;
}
