import type { BarChanges, Sheet, Staff, Note, Measure, Clef, Duration, ChoirVoice, Accidental, NoteName, TimeSignature } from './music';
import { barChanges, expressionOf, genId, keyAt, midiToNoteInKey, noteInKey, noteToMidiInKey, getMeasureCapacity, noteDurationBeats, packIntoMeasures, pickupBeats, withVerseLyric } from './music';
import { deflateSync, inflateSync } from 'fflate';
import { cleanText, normalizeBarChanges, normalizeEnding, normalizeExpression, isRecord } from './score';
import { isDefaultPageLayout, normalizePageLayout, type PageLayout, type PageMeasure } from './page-layout';

const DURATIONS: Duration[] = ['1', '2', '4', '8', '16'];
const VERSION = 12;
/** A link's bytes squeezed (raw deflate): this byte, then a link of another version. About a quarter as long. */
const VERSION_SQUEEZED = 13;
/** Written unless a score needs what version 12 added, so apps not yet updated still open its link. */
const VERSION_WITH_TIME = 11;
const SHARED_LYRICS_CODES = [undefined, 'between', 'between-and-below'] as const;
const PAGE_LINK_ORDER: PageMeasure[] = ['margin', 'size', 'text', 'lineGap', 'staffGap', 'titleGap'];
const ACCIDENTAL_CODES: Accidental[] = ['', '#', 'b', 'n'];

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

const LETTERS: NoteName[] = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];

/** The written spelling of a sounding pitch with a given accidental (v7 links keep the accidental). */
function spell(midi: number, accidental: Accidental, keySignature: number): Pick<Note, 'noteName' | 'accidental' | 'octave'> | null {
  const approxOctave = Math.floor(midi / 12) - 1;
  for (const octave of [approxOctave, approxOctave - 1, approxOctave + 1]) {
    for (const name of LETTERS) {
      if (noteToMidiInKey(name, accidental, octave, keySignature) === midi) return { noteName: name, accidental, octave };
    }
  }
  return null;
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

const CLEF_CODES: Clef[] = ['treble', 'bass', 'treble8'];
const VOICE_CODES: Array<ChoirVoice | undefined> = [undefined, 'soprano', 'alto', 'tenor', 'bass'];

class ByteWriter {
  private bytes: number[] = [];
  byte(value: number): void { this.bytes.push(value & 0xff); }
  varint(value: number): void {
    let n = Math.max(0, Math.trunc(value));
    while (n >= 0x80) {
      this.bytes.push((n & 0x7f) | 0x80);
      n >>>= 7;
    }
    this.bytes.push(n);
  }
  text(value: string): void {
    const encoded = new TextEncoder().encode(value);
    this.varint(encoded.length);
    for (const b of encoded) this.bytes.push(b);
  }
  raw(values: Uint8Array): void { for (const b of values) this.bytes.push(b); }
  result(): Uint8Array { return Uint8Array.from(this.bytes); }
}

class ByteReader {
  constructor(private buf: Uint8Array, public p = 0) {}
  get done(): boolean {
    return this.p >= this.buf.length;
  }
  byte(): number {
    if (this.p >= this.buf.length) throw new Error('Truncated share link');
    return this.buf[this.p++];
  }
  varint(): number {
    const [value, next] = readVar(this.buf, this.p);
    this.p = next;
    return value;
  }
  text(): string {
    const length = this.varint();
    const value = new TextDecoder().decode(this.buf.slice(this.p, this.p + length));
    this.p += length;
    return value;
  }
  slice(length: number): Uint8Array {
    const value = this.buf.slice(this.p, this.p + length);
    this.p += length;
    return value;
  }
}

// After the staves, any version: the page layout when it is not the usual one (older apps ignore it):
//   paper (0 A4, 1 Letter, 2 none chosen: only there because of what follows), then margin, size, text, line gap, staff gap, title gap (missing in older links)
// After that, when a score has any: marks, dynamics, endings, composer, changes of key or time… as JSON (LinkExtras; older apps ignore it)
// Notes are always written in the key the score opens with, so an older app still shows the right ones after a change of key
// v12 layout (v11, for a score without a time signature: written as 0/0)
// v11 layout (v10 + per staff, after the name: the upper part's own clef (0 none, else code + 1) and the lower part's name)
// v10 layout (v9 + shared lyrics byte after the pickup: 0 each part, 1 between, 2 between and below)
// v9 layout (v8 + lyrics of verse 2, 3… after each measure's lyrics: count, then note index, verse, text)
// v8 layout (v7 + pickup): version, title, time signature, key, tempo, pickup (twelfths of a quarter), staves
// v7 layout (v6 + written accidental in the note flags): version, title, time signature, key, tempo, staves
//   staff: clef/choir byte, voice-2 byte, name, measures
//   measure: flags, note count, packed 12-bit notes, one flag byte per note, lyrics
export function encodeSheet(sheet: Sheet): string {
  const w = new ByteWriter();
  w.byte(sheet.timeSignature ? VERSION_WITH_TIME : VERSION);
  w.text(sheet.title);
  w.byte(sheet.timeSignature?.[0] ?? 0);
  w.byte(sheet.timeSignature?.[1] ?? 0);
  w.byte(sheet.keySignature + 7);
  w.varint(sheet.tempo);
  w.varint(Math.round(pickupBeats(sheet) * 12));
  w.byte(SHARED_LYRICS_CODES.indexOf(sheet.sharedLyrics));
  w.varint(sheet.staves.length);
  for (const staff of sheet.staves) {
    w.byte(Math.max(0, CLEF_CODES.indexOf(staff.clef)) | (VOICE_CODES.indexOf(staff.choirVoice) << 2) | (VOICE_CODES.indexOf(staff.voice2ChoirVoice) << 5));
    w.byte(staff.voice2Clef ? CLEF_CODES.indexOf(staff.voice2Clef) + 1 : 0);
    w.text(staff.name ?? '');
    w.byte(staff.voice1Clef ? CLEF_CODES.indexOf(staff.voice1Clef) + 1 : 0);
    w.text(staff.voice2Name ?? '');
    w.varint(staff.measures.length);
    for (const [index, bar] of staff.measures.entries()) {
      const key = keyAt(sheet, index);
      const measure = key === sheet.keySignature ? bar : { ...bar, notes: bar.notes.map(note => noteInKey(note, key, sheet.keySignature)) };
      w.byte(encodeMeasureFlags(measure));
      w.varint(measure.notes.length);
      w.raw(packNotes(measure.notes, sheet.keySignature));
      for (const note of measure.notes) {
        w.byte((note.chord ? 1 : 0) | (note.voice === 2 ? 2 : 0) | (note.tie ? 4 : 0) | (note.triplet ? 8 : 0) | (Math.max(0, ACCIDENTAL_CODES.indexOf(note.accidental)) << 4));
      }
      const lyrics = measure.notes.map((note, index) => ({ index, lyric: note.lyric })).filter(entry => entry.lyric);
      w.varint(lyrics.length);
      for (const entry of lyrics) {
        w.varint(entry.index);
        w.text(entry.lyric!);
      }
      const verses = measure.notes.flatMap((note, index) => (note.verses ?? []).map((text, at) => ({ index, verse: at + 2, text })).filter(entry => entry.text));
      w.varint(verses.length);
      for (const entry of verses) {
        w.varint(entry.index);
        w.varint(entry.verse);
        w.text(entry.text);
      }
    }
  }
  const extras = linkExtras(sheet);
  const page = sheet.page && !isDefaultPageLayout(sheet.page) ? sheet.page : null;
  if (page || extras) {
    const layout = page ?? normalizePageLayout(null);
    w.byte(page ? (page.paper === 'letter' ? 1 : 0) : 2);
    for (const key of PAGE_LINK_ORDER) w.varint(layout[key]);
  }
  if (extras) w.text(JSON.stringify(extras));
  return toBase64Url(w.result());
}

/** What was added to scores after the link format was settled. */
interface LinkExtras {
  composer?: string;
  lyricist?: string;
  /** Staff, bar and note index, and what is written there. */
  notes?: Array<[number, number, number, unknown]>;
  /** Bar index, ending (0: none), double bar line (1 or 0). */
  bars?: Array<[number, number, number]>;
  /** Bar index, and the key, time signature or tempo from there on. */
  changes?: Array<[number, BarChanges]>;
}

function linkExtras(sheet: Sheet): LinkExtras | null {
  const notes: NonNullable<LinkExtras['notes']> = [];
  sheet.staves.forEach((staff, si) => staff.measures.forEach((measure, mi) => measure.notes.forEach((note, ni) => {
    const expression = expressionOf(note);
    if (Object.keys(expression).length) notes.push([si, mi, ni, expression]);
  })));
  const bars = (sheet.staves[0]?.measures ?? []).flatMap((measure, index): Array<[number, number, number]> =>
    measure.ending || measure.doubleBar ? [[index, measure.ending ?? 0, measure.doubleBar ? 1 : 0]] : []);
  const changes = (sheet.staves[0]?.measures ?? []).flatMap((measure, index): Array<[number, BarChanges]> =>
    index > 0 && Object.keys(barChanges(measure)).length ? [[index, barChanges(measure)]] : []);
  const extras: LinkExtras = {
    ...(sheet.composer ? { composer: sheet.composer } : {}),
    ...(sheet.lyricist ? { lyricist: sheet.lyricist } : {}),
    ...(notes.length ? { notes } : {}),
    ...(bars.length ? { bars } : {}),
    ...(changes.length ? { changes } : {}),
  };
  return Object.keys(extras).length ? extras : null;
}

/** Put the extras of a link on its score; anything unreadable in them is left out, never the score. */
function withLinkExtras(sheet: Sheet, text: string): Sheet {
  let extras: unknown;
  try {
    extras = JSON.parse(text);
  } catch {
    return sheet;
  }
  if (!isRecord(extras)) return sheet;
  for (const key of ['composer', 'lyricist'] as const) if (cleanText(extras[key])) sheet[key] = cleanText(extras[key]);
  for (const entry of Array.isArray(extras.notes) ? extras.notes : []) {
    if (!Array.isArray(entry) || !isRecord(entry[3])) continue;
    const note = sheet.staves[entry[0]]?.measures[entry[1]]?.notes[entry[2]];
    if (note) Object.assign(note, normalizeExpression(entry[3]));
  }
  for (const entry of Array.isArray(extras.bars) ? extras.bars : []) {
    if (!Array.isArray(entry)) continue;
    const ending = normalizeEnding(entry[1]);
    for (const staff of sheet.staves) {
      const measure = staff.measures[entry[0]];
      if (measure && ending) measure.ending = ending;
      if (measure && entry[2] === 1) measure.doubleBar = true;
    }
  }
  for (const entry of Array.isArray(extras.changes) ? extras.changes : []) {
    if (!Array.isArray(entry) || !isRecord(entry[1]) || !(entry[0] > 0)) continue;
    for (const staff of sheet.staves) if (staff.measures[entry[0]]) Object.assign(staff.measures[entry[0]], normalizeBarChanges(entry[1]));
  }
  sheet.staves.forEach(staff => staff.measures.forEach((measure, index) => {
    measure.notes = measure.notes.map(note => noteInKey(note, sheet.keySignature, keyAt(sheet, index)));
  }));
  return sheet;
}

function decodeSheetV6(buf: Uint8Array, version = 6): Sheet {
  const r = new ByteReader(buf, 1);
  const title = r.text();
  const [beats, beatUnit] = [r.byte(), r.byte()];
  const timeSignature: TimeSignature = version >= 12 && !beats ? null : [beats, beatUnit];
  const keySignature = r.byte() - 7;
  const tempo = r.varint();
  const pickup = version >= 8 ? r.varint() / 12 : 0;
  const sharedLyrics = version >= 10 ? SHARED_LYRICS_CODES[r.byte()] : undefined;
  const staffCount = r.varint();
  const staves: Staff[] = [];
  for (let si = 0; si < staffCount; si++) {
    const staffByte = r.byte();
    const voice2ClefCode = r.byte();
    const name = r.text();
    const voice1ClefCode = version >= 11 ? r.byte() : 0;
    const voice2Name = version >= 11 ? r.text() : '';
    const staff: Staff = {
      id: genId(),
      clef: CLEF_CODES[staffByte & 0x3] ?? 'treble',
      measures: [],
    };
    const choirVoice = VOICE_CODES[(staffByte >> 2) & 0x7];
    const voice2ChoirVoice = VOICE_CODES[(staffByte >> 5) & 0x7];
    if (choirVoice) staff.choirVoice = choirVoice;
    if (voice2ChoirVoice) staff.voice2ChoirVoice = voice2ChoirVoice;
    if (voice2ClefCode) staff.voice2Clef = CLEF_CODES[voice2ClefCode - 1];
    if (name) staff.name = name;
    if (voice1ClefCode) staff.voice1Clef = CLEF_CODES[voice1ClefCode - 1];
    if (voice2Name) staff.voice2Name = voice2Name;
    const measureCount = r.varint();
    for (let mi = 0; mi < measureCount; mi++) {
      const flags = r.byte();
      const noteCount = r.varint();
      const notes = unpackNotes(r.slice(Math.ceil(noteCount / 2) * 3), noteCount, keySignature);
      for (let ni = 0; ni < noteCount; ni++) {
        const noteFlags = r.byte();
        const note = notes[ni];
        if (noteFlags & 1) note.chord = true;
        if (noteFlags & 2) note.voice = 2;
        if (noteFlags & 4) note.tie = true;
        if (noteFlags & 8) note.triplet = true;
        if (version >= 7) {
          const accidental = ACCIDENTAL_CODES[(noteFlags >> 4) & 0x3];
          const spelled = note.isRest ? null : spell(noteToMidiInKey(note.noteName, note.accidental, note.octave, keySignature), accidental, keySignature);
          if (spelled) Object.assign(note, spelled);
        } else if (noteFlags & 16 && !note.isRest) {
          note.accidental = 'n';
        }
      }
      const lyricCount = r.varint();
      for (let li = 0; li < lyricCount; li++) {
        const index = r.varint();
        const lyric = r.text();
        if (notes[index]) notes[index].lyric = lyric;
      }
      if (version >= 9) {
        const verseCount = r.varint();
        for (let vi = 0; vi < verseCount; vi++) {
          const index = r.varint();
          const verse = r.varint();
          const text = r.text();
          if (notes[index] && verse >= 2 && verse <= 20) Object.assign(notes[index], withVerseLyric(notes[index], verse, text));
        }
      }
      staff.measures.push({
        id: genId(),
        notes,
        repeatStart: (flags & 1) ? true : undefined,
        repeatEnd: (flags & 2) ? true : undefined,
      });
    }
    staves.push(staff);
  }
  let page: PageLayout | undefined;
  if (version >= 11 && !r.done) {
    const paper = r.byte();
    const layout = normalizePageLayout({ paper: paper === 1 ? 'letter' : 'a4', ...Object.fromEntries(PAGE_LINK_ORDER.map(key => [key, r.done ? undefined : r.varint()])) });
    if (paper !== 2) page = layout;
  }
  const extras = version >= 11 && !r.done ? r.text() : '';
  const sheet: Sheet = { id: genId(), title, timeSignature, keySignature, tempo, ...(page ? { page } : {}), ...(pickup ? { pickup } : {}), ...(sharedLyrics ? { sharedLyrics } : {}), staves };
  return extras ? withLinkExtras(sheet, extras) : sheet;
}

export function decodeSheet(encoded: string): Sheet | null {
  try {
    const buf = fromBase64Url(encoded);
    if (buf[0] === VERSION_SQUEEZED) {
      const inner = inflateSync(buf.subarray(1));
      return inner[0] >= 6 && inner[0] <= VERSION ? decodeSheetV6(inner, inner[0]) : null;
    }
    if (buf[0] >= 6 && buf[0] <= VERSION) return decodeSheetV6(buf, buf[0]);
    if (buf[0] === 1) return decodeSheetV1(buf);
    if (buf[0] !== 2 && buf[0] !== 3 && buf[0] !== 4 && buf[0] !== 5) return null;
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
      staves.push({ id: genId(), clef, measures, groupId } as Staff);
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

    const packed = packIntoMeasures(flat, noteDurationBeats, capacity);
    const measures: Measure[] = (packed.length ? packed : [[]]).map(notes => ({ id: genId(), notes }));

    let groupId: string | undefined;
    if (groupIdx > 0) {
      if (!groupIdMap.has(groupIdx)) groupIdMap.set(groupIdx, genId());
      groupId = groupIdMap.get(groupIdx);
    }
    staves.push({ id: genId(), clef, measures, groupId } as Staff);
  }

  return { id: genId(), title, timeSignature, keySignature, tempo, staves };
}

/** The code of a share link: `encodeSheet`, squeezed when that makes it shorter. */
export function linkCodeOf(sheet: Sheet): string {
  const plain = encodeSheet(sheet);
  const squeezed = deflateSync(fromBase64Url(plain), { level: 9 });
  const bytes = new Uint8Array(squeezed.length + 1);
  bytes[0] = VERSION_SQUEEZED;
  bytes.set(squeezed, 1);
  const code = toBase64Url(bytes);
  return code.length < plain.length ? code : plain;
}

export function getShareUrl(sheet: Sheet): string {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('s', linkCodeOf(sheet));
  return url.toString();
}
