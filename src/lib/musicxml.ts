import {
  createEmptyMeasure,
  createEmptyStaff,
  createNewSheet,
  durationToBeats,
  genId,
  keySignatureAccidentalFor,
  normalizeAccidentalForKey,
  normalizeChordFlags,
  noteToMidiInKey,
  type Accidental,
  type Clef,
  type Duration,
  type Measure,
  type Note,
  type NoteName,
  type Sheet,
  type Staff,
} from './music';

const MUSICXML_DIVISIONS = 4;
const MUSICXML_NS = 'http://www.musicxml.org/dtds/partwise.dtd';
const DURATION_TYPE_MAP: Record<Duration, string> = {
  '1': 'whole',
  '2': 'half',
  '4': 'quarter',
  '8': 'eighth',
  '16': '16th',
};
const TYPE_DURATION_MAP: Record<string, Duration> = {
  whole: '1',
  half: '2',
  quarter: '4',
  eighth: '8',
  '16th': '16',
  '32nd': '16',
};
const REST_SPLIT_CANDIDATES: Array<{ duration: Duration; dotted: boolean; beats: number }> = [
  { duration: '1', dotted: true, beats: 6 },
  { duration: '1', dotted: false, beats: 4 },
  { duration: '2', dotted: true, beats: 3 },
  { duration: '2', dotted: false, beats: 2 },
  { duration: '4', dotted: true, beats: 1.5 },
  { duration: '4', dotted: false, beats: 1 },
  { duration: '8', dotted: true, beats: 0.75 },
  { duration: '8', dotted: false, beats: 0.5 },
  { duration: '16', dotted: true, beats: 0.375 },
  { duration: '16', dotted: false, beats: 0.25 },
];
const BEAT_EPS = 1e-6;

export interface MusicXmlOptions {
  title?: string;
  composer?: string;
  includeTempoMarking?: boolean;
}

export interface StaffRenderMusicXml {
  xml: string;
  noteIdsByVoice: Record<1 | 2, string[]>;
  measureIds: string[];
}

type MusicXmlPart = {
  id: string;
  name: string;
  staves: Staff[];
};

type VoiceNotes = {
  [voice: number]: Note[];
};

export function buildStaffMusicXml(sheet: Sheet, staff: Staff): StaffRenderMusicXml {
  const noteIdsByVoice: Record<1 | 2, string[]> = { 1: [], 2: [] };
  return {
    xml: buildMusicXmlDocument(
      sheet,
      [{ id: 'P1', name: sheet.title || 'Staff', staves: [staff] }],
      { includeTempoMarking: false },
      noteIdsByVoice,
    ),
    noteIdsByVoice,
    measureIds: staff.measures.map((measure) => measure.id),
  };
}

export function buildStavesMusicXml(sheet: Sheet, staves: Staff[]): StaffRenderMusicXml {
  const noteIdsByVoice: Record<1 | 2, string[]> = { 1: [], 2: [] };
  return {
    xml: buildMusicXmlDocument(
      sheet,
      [{ id: 'P1', name: sheet.title || 'Linked staves', staves }],
      { includeTempoMarking: false },
      noteIdsByVoice,
    ),
    noteIdsByVoice,
    measureIds: staves[0]?.measures.map((measure) => measure.id) ?? [],
  };
}

export function sheetToMusicXml(sheet: Sheet, options: MusicXmlOptions = {}): string {
  const parts = buildSequentialParts(sheet);
  return buildMusicXmlDocument(sheet, parts, options);
}

export function parseMusicXml(xmlText: string): Sheet {
  if (typeof DOMParser === 'undefined') {
    throw new Error('MusicXML import is only available in the browser');
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('Invalid MusicXML');
  }

  const score = doc.querySelector('score-partwise');
  if (!score) {
    throw new Error('Only score-partwise MusicXML is supported');
  }

  const title =
    textContent(score.querySelector('work > work-title'))
    || textContent(score.querySelector('movement-title'))
    || textContent(score.querySelector('credit credit-words'))
    || 'Imported MusicXML';

  const imported = createNewSheet(title);
  imported.id = genId();
  imported.staves = [];

  let globalTempo = imported.tempo;
  let globalKey = imported.keySignature;
  let globalTime: [number, number] = imported.timeSignature;

  const partNodes = Array.from(score.querySelectorAll(':scope > part'));
  for (const partNode of partNodes) {
    const measuresByStaff: Measure[][] = [];
    const initialClefs = new Map<number, Clef>();
    const clefChanges = new Map<number, { index: number; clef: Clef }>();

    let activeDivisions = MUSICXML_DIVISIONS;
    let activeStaves = 1;
    let activeKey = globalKey;
    let activeTime = globalTime;
    const activeClefs = new Map<number, Clef>([[1, 'treble']]);

    const measureNodes = Array.from(partNode.querySelectorAll(':scope > measure'));
    for (let measureIndex = 0; measureIndex < measureNodes.length; measureIndex++) {
      const measureNode = measureNodes[measureIndex];
      const attributes = measureNode.querySelector(':scope > attributes');
      if (attributes) {
        const divisionsText = textContent(attributes.querySelector('divisions'));
        const stavesText = textContent(attributes.querySelector('staves'));
        const fifthsText = textContent(attributes.querySelector('key > fifths'));
        const beatsText = textContent(attributes.querySelector('time > beats'));
        const beatTypeText = textContent(attributes.querySelector('time > beat-type'));

        if (divisionsText) activeDivisions = Math.max(1, parseInt(divisionsText, 10) || activeDivisions);
        if (stavesText) activeStaves = Math.max(1, parseInt(stavesText, 10) || activeStaves);
        if (fifthsText) {
          activeKey = clampFifths(parseInt(fifthsText, 10) || 0);
          globalKey = activeKey;
        }
        if (beatsText && beatTypeText) {
          activeTime = [
            Math.max(1, parseInt(beatsText, 10) || activeTime[0]),
            Math.max(1, parseInt(beatTypeText, 10) || activeTime[1]),
          ];
          globalTime = activeTime;
        }

        for (const clefNode of Array.from(attributes.querySelectorAll('clef'))) {
          const staffNumber = Math.max(1, parseInt(clefNode.getAttribute('number') || '1', 10) || 1);
          const clef = musicXmlSignToClef(textContent(clefNode.querySelector('sign')), textContent(clefNode.querySelector('line')));
          activeClefs.set(staffNumber, clef);
          if (!initialClefs.has(staffNumber)) {
            initialClefs.set(staffNumber, clef);
          } else if (!clefChanges.has(staffNumber) && initialClefs.get(staffNumber) !== clef) {
            clefChanges.set(staffNumber, { index: measureIndex, clef });
          }
        }
      }

      while (measuresByStaff.length < activeStaves) {
        measuresByStaff.push([]);
      }

      const voiceBuckets: VoiceNotes[] = Array.from({ length: activeStaves }, () => ({}));
      const repeatFlags = readRepeatFlags(measureNode);

      for (const child of Array.from(measureNode.children)) {
        if (child.tagName !== 'note') continue;

        const staffNumber = Math.max(1, Math.min(activeStaves, parseInt(textContent(child.querySelector('staff')) || '1', 10) || 1));
        const voiceNumber = parseVoiceNumber(textContent(child.querySelector('voice')));
        const note = readMusicXmlNote(child, activeDivisions, activeKey, voiceNumber);
        if (!voiceBuckets[staffNumber - 1][voiceNumber]) {
          voiceBuckets[staffNumber - 1][voiceNumber] = [];
        }
        voiceBuckets[staffNumber - 1][voiceNumber].push(note);
      }

      for (let staffIndex = 0; staffIndex < activeStaves; staffIndex++) {
        const measure: Measure = {
          id: genId(),
          notes: normalizeChordFlags([
            ...(voiceBuckets[staffIndex][1] ?? []),
            ...(voiceBuckets[staffIndex][2] ?? []),
          ]),
          repeatStart: repeatFlags.repeatStart || undefined,
          repeatEnd: repeatFlags.repeatEnd || undefined,
        };
        measuresByStaff[staffIndex].push(measure);
      }

      if (measureIndex === 0) {
        const soundTempo = findMeasureTempo(measureNode);
        if (soundTempo) globalTempo = soundTempo;
      }
    }

    const groupId = measuresByStaff.length > 1 ? genId() : undefined;
    for (let staffIndex = 0; staffIndex < measuresByStaff.length; staffIndex++) {
      const staff = createEmptyStaff(initialClefs.get(staffIndex + 1) ?? (staffIndex === 0 ? 'treble' : 'bass'));
      staff.id = genId();
      staff.measures = measuresByStaff[staffIndex].length ? measuresByStaff[staffIndex] : [createEmptyMeasure()];
      if (groupId) staff.groupId = groupId;

      const clefChange = clefChanges.get(staffIndex + 1);
      if (clefChange && clefChange.index > 0 && clefChange.index < staff.measures.length) {
        staff.splitAt = clefChange.index;
        staff.splitClef = clefChange.clef;
      }

      imported.staves.push(staff);
    }
  }

  if (imported.staves.length === 0) {
    imported.staves = [createEmptyStaff('treble')];
  }

  imported.keySignature = globalKey;
  imported.timeSignature = globalTime;
  imported.tempo = globalTempo;
  return imported;
}

function buildSequentialParts(sheet: Sheet): MusicXmlPart[] {
  const parts: MusicXmlPart[] = [];
  let index = 0;

  while (index < sheet.staves.length) {
    const staff = sheet.staves[index];
    if (!staff) break;

    const staves: Staff[] = [staff];
    if (staff.groupId) {
      let cursor = index + 1;
      while (cursor < sheet.staves.length && sheet.staves[cursor]?.groupId === staff.groupId) {
        staves.push(sheet.staves[cursor]);
        cursor += 1;
      }
      index = cursor;
    } else {
      index += 1;
    }

    parts.push({
      id: `P${parts.length + 1}`,
      name: staves.length > 1 ? `${sheet.title} ${parts.length + 1}` : `${sheet.title} ${parts.length + 1}`,
      staves,
    });
  }

  return parts.length
    ? parts
    : [{ id: 'P1', name: sheet.title || 'Part 1', staves: [createEmptyStaff('treble')] }];
}

function buildMusicXmlDocument(
  sheet: Sheet,
  parts: MusicXmlPart[],
  options: MusicXmlOptions,
  renderedNoteIds?: Record<1 | 2, string[]>,
): string {
  const title = options.title?.trim() || sheet.title || 'Untitled';
  const composer = options.composer?.trim();

  const xml: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">',
    `<score-partwise version="4.0" xmlns="${MUSICXML_NS}">`,
    `  <work><work-title>${escapeXml(title)}</work-title></work>`,
    `  <movement-title>${escapeXml(title)}</movement-title>`,
  ];

  if (composer) {
    xml.push(
      '  <identification>',
      `    <creator type="composer">${escapeXml(composer)}</creator>`,
      '  </identification>',
    );
  }

  xml.push('  <part-list>');
  for (const part of parts) {
    xml.push(
      `    <score-part id="${part.id}">`,
      `      <part-name>${escapeXml(part.name)}</part-name>`,
      '    </score-part>',
    );
  }
  xml.push('  </part-list>');

  parts.forEach((part, partIndex) => {
    xml.push(...buildPartXml(sheet, part, partIndex, options, renderedNoteIds));
  });

  xml.push('</score-partwise>');
  return xml.join('\n');
}

function buildPartXml(
  sheet: Sheet,
  part: MusicXmlPart,
  partIndex: number,
  options: MusicXmlOptions,
  renderedNoteIds?: Record<1 | 2, string[]>,
): string[] {
  const measureCount = Math.max(...part.staves.map((staff) => staff.measures.length), 1);
  const out: string[] = [`  <part id="${part.id}">`];
  const previousClefs = new Map<number, Clef>();

  for (let measureIndex = 0; measureIndex < measureCount; measureIndex++) {
    const firstStaffMeasure = part.staves[0]?.measures[measureIndex];
    out.push(`    <measure number="${measureIndex + 1}">`);

    const attributes = buildMeasureAttributes(sheet, part.staves, measureIndex, previousClefs);
    if (attributes.length > 0) {
      out.push('      <attributes>');
      out.push(...attributes.map((line) => `        ${line}`));
      out.push('      </attributes>');
    }

    if (measureIndex === 0 && options.includeTempoMarking !== false) {
      out.push(
        '      <direction placement="above">',
        '        <direction-type>',
        '          <metronome>',
        '            <beat-unit>quarter</beat-unit>',
        `            <per-minute>${sheet.tempo}</per-minute>`,
        '          </metronome>',
        '        </direction-type>',
        `        <sound tempo="${sheet.tempo}"/>`,
        '      </direction>',
      );
    }

    for (let staffIndex = 0; staffIndex < part.staves.length; staffIndex++) {
      const staff = part.staves[staffIndex];
      const measure = staff?.measures[measureIndex];
      const staffNumber = staffIndex + 1;

      out.push(...buildVoiceXml(sheet, measure, staffNumber, 1, renderedNoteIds, part.staves.length > 1));
      const hasVoice2 = measure?.notes.some((note) => (note.voice ?? 1) === 2) ?? false;
      if (hasVoice2) {
        out.push(`      <backup><duration>${beatsToMusicXmlDuration(getMeasureBeats(sheet))}</duration></backup>`);
        out.push(...buildVoiceXml(sheet, measure, staffNumber, 2, renderedNoteIds, part.staves.length > 1));
      }

      if (staffIndex < part.staves.length - 1) {
        out.push(`      <backup><duration>${beatsToMusicXmlDuration(getMeasureBeats(sheet))}</duration></backup>`);
      }
    }

    if (firstStaffMeasure?.repeatStart) {
      out.push(
        '      <barline location="left">',
        '        <bar-style>heavy-light</bar-style>',
        '        <repeat direction="forward"/>',
        '      </barline>',
      );
    }
    if (firstStaffMeasure?.repeatEnd) {
      out.push(
        '      <barline location="right">',
        '        <bar-style>light-heavy</bar-style>',
        '        <repeat direction="backward"/>',
        '      </barline>',
      );
    }

    out.push('    </measure>');
  }

  out.push('  </part>');
  return out;
}

function buildMeasureAttributes(
  sheet: Sheet,
  staves: Staff[],
  measureIndex: number,
  previousClefs: Map<number, Clef>,
): string[] {
  const lines: string[] = [];
  const currentClefs = staves.map((staff) => effectiveClefForMeasure(staff, measureIndex));

  if (measureIndex === 0) {
    lines.push(`<divisions>${MUSICXML_DIVISIONS}</divisions>`);
    lines.push(`  <key><fifths>${sheet.keySignature}</fifths></key>`);
    lines.push(`  <time><beats>${sheet.timeSignature[0]}</beats><beat-type>${sheet.timeSignature[1]}</beat-type></time>`);
    if (staves.length > 1) lines.push(`  <staves>${staves.length}</staves>`);
    currentClefs.forEach((clef, index) => {
      lines.push(formatClefXml(clef, staves.length > 1 ? index + 1 : undefined));
      previousClefs.set(index + 1, clef);
    });
    return lines;
  }

  currentClefs.forEach((clef, index) => {
    const staffNumber = index + 1;
    if (previousClefs.get(staffNumber) === clef) return;
    lines.push(formatClefXml(clef, staves.length > 1 ? staffNumber : undefined));
    previousClefs.set(staffNumber, clef);
  });

  return lines;
}

function buildVoiceXml(
  sheet: Sheet,
  measure: Measure | undefined,
  staffNumber: number,
  voice: 1 | 2,
  renderedNoteIds: Record<1 | 2, string[]> | undefined,
  includeStaffTag: boolean,
): string[] {
  const notes = (measure?.notes ?? []).filter((note) => (note.voice ?? 1) === voice);
  const groups = buildVoiceGroups(notes, sheet.keySignature);
  const out: string[] = [];
  let usedBeats = 0;

  for (const group of groups) {
    const root = group[0];
    if (!root) continue;
    for (let noteIndex = 0; noteIndex < group.length; noteIndex++) {
      const note = group[noteIndex];
      const isChord = noteIndex > 0;
      out.push(...formatNoteXml(note, sheet.keySignature, voice, staffNumber, includeStaffTag, isChord));
      renderedNoteIds?.[voice].push(note.id);
    }
    usedBeats += durationToBeats(root.duration, root.dotted);
  }

  const remainingBeats = Math.max(0, getMeasureBeats(sheet) - usedBeats);
  for (const restSpec of splitRestDuration(remainingBeats)) {
    const paddingRest: Note = {
      id: genId(),
      noteName: 'C',
      accidental: '',
      octave: 4,
      duration: restSpec.duration,
      dotted: restSpec.dotted,
      isRest: true,
      voice,
    };
    out.push(...formatNoteXml(paddingRest, sheet.keySignature, voice, staffNumber, includeStaffTag, false));
  }

  return out;
}

function formatNoteXml(
  note: Note,
  keySignature: number,
  voice: 1 | 2,
  staffNumber: number,
  includeStaffTag: boolean,
  isChord: boolean,
): string[] {
  const lines: string[] = ['      <note>'];
  const displayAccidental = normalizeAccidentalForKey(note.noteName, note.accidental, keySignature);

  if (isChord) lines.push('        <chord/>');
  if (note.isRest) {
    lines.push('        <rest/>');
  } else {
    const effectiveAccidental = effectiveAccidentalForExport(note, keySignature);
    lines.push('        <pitch>');
    lines.push(`          <step>${note.noteName}</step>`);
    if (accidentalToAlter(effectiveAccidental) !== 0) {
      lines.push(`          <alter>${accidentalToAlter(effectiveAccidental)}</alter>`);
    }
    lines.push(`          <octave>${note.octave}</octave>`);
    lines.push('        </pitch>');
  }

  lines.push(`        <duration>${beatsToMusicXmlDuration(durationToBeats(note.duration, note.dotted))}</duration>`);
  lines.push(`        <voice>${voice}</voice>`);
  lines.push(`        <type>${DURATION_TYPE_MAP[note.duration]}</type>`);
  if (note.dotted) lines.push('        <dot/>');
  if (includeStaffTag || staffNumber > 1) {
    lines.push(`        <staff>${staffNumber}</staff>`);
  }
  if (!note.isRest && displayAccidental) {
    lines.push(`        <accidental>${accidentalToMusicXml(displayAccidental)}</accidental>`);
  }
  lines.push('      </note>');
  return lines;
}

function buildVoiceGroups(notes: Note[], keySignature: number): Note[][] {
  const groups: Note[][] = [];
  for (let index = 0; index < notes.length; index++) {
    const note = notes[index];
    if (!note || note.chord) continue;

    const group: Note[] = [note];
    let cursor = index + 1;
    while (cursor < notes.length && notes[cursor]?.chord) {
      group.push(notes[cursor]);
      cursor += 1;
    }

    if (group.length > 1 && !group[0].isRest) {
      group.sort((left, right) => {
        return noteToMidiInKey(left.noteName, left.accidental, left.octave, keySignature)
          - noteToMidiInKey(right.noteName, right.accidental, right.octave, keySignature);
      });
    }

    groups.push(group);
  }
  return groups;
}

function splitRestDuration(beats: number): Array<{ duration: Duration; dotted: boolean }> {
  const parts: Array<{ duration: Duration; dotted: boolean }> = [];
  let remaining = Math.round(beats * 1000) / 1000;

  while (remaining > BEAT_EPS) {
    const next = REST_SPLIT_CANDIDATES.find((candidate) => candidate.beats <= remaining + BEAT_EPS);
    if (!next) break;
    parts.push({ duration: next.duration, dotted: next.dotted });
    remaining = Math.max(0, remaining - next.beats);
  }

  return parts;
}

function getMeasureBeats(sheet: Sheet): number {
  return (sheet.timeSignature[0] / sheet.timeSignature[1]) * 4;
}

function beatsToMusicXmlDuration(beats: number): number {
  return Math.max(1, Math.round(beats * MUSICXML_DIVISIONS));
}

function effectiveClefForMeasure(staff: Staff, measureIndex: number): Clef {
  if (staff.splitAt !== undefined && staff.splitClef && measureIndex >= staff.splitAt) {
    return staff.splitClef;
  }
  return staff.clef;
}

function formatClefXml(clef: Clef, number?: number): string {
  const sign = clef === 'bass' ? 'F' : 'G';
  const line = clef === 'bass' ? '4' : '2';
  const attr = number ? ` number="${number}"` : '';
  return `<clef${attr}><sign>${sign}</sign><line>${line}</line></clef>`;
}

function effectiveAccidentalForExport(note: Note, keySignature: number): Accidental {
  if (note.accidental === 'n') return '';
  if (note.accidental === '') return keySignatureAccidentalFor(note.noteName, keySignature);
  return note.accidental;
}

function accidentalToAlter(accidental: Accidental): number {
  if (accidental === '#') return 1;
  if (accidental === 'b') return -1;
  return 0;
}

function accidentalToMusicXml(accidental: Accidental): string {
  if (accidental === '#') return 'sharp';
  if (accidental === 'b') return 'flat';
  return 'natural';
}

function readMusicXmlNote(
  noteNode: Element,
  divisions: number,
  keySignature: number,
  voice: 1 | 2,
): Note {
  const typeText = textContent(noteNode.querySelector('type'));
  const durationValue = parseInt(textContent(noteNode.querySelector('duration')) || '0', 10) || 0;
  const dotted = noteNode.querySelectorAll('dot').length > 0;
  const duration = durationFromMusicXml(typeText, durationValue, divisions, dotted);
  const isRest = !!noteNode.querySelector('rest');
  const chord = !!noteNode.querySelector('chord') && !isRest;

  const step = (textContent(noteNode.querySelector('pitch > step')) || 'C') as NoteName;
  const alter = parseInt(textContent(noteNode.querySelector('pitch > alter')) || '0', 10) || 0;
  const octave = parseInt(textContent(noteNode.querySelector('pitch > octave')) || '4', 10) || 4;
  const accidental = normalizeAccidentalForKey(
    step,
    alterToAccidental(alter, step, keySignature),
    keySignature,
  );

  return {
    id: genId(),
    noteName: step,
    accidental,
    octave,
    duration,
    dotted,
    isRest,
    chord: chord || undefined,
    ...(voice === 2 ? { voice: 2 as const } : {}),
  };
}

function durationFromMusicXml(
  typeText: string,
  durationValue: number,
  divisions: number,
  dotted: boolean,
): Duration {
  const normalized = TYPE_DURATION_MAP[typeText?.toLowerCase() ?? ''];
  if (normalized) return normalized;

  const beats = durationValue > 0 && divisions > 0 ? durationValue / divisions : 1;
  const candidates: Array<{ duration: Duration; dotted: boolean; beats: number }> = REST_SPLIT_CANDIDATES
    .filter((candidate) => candidate.dotted === dotted)
    .map((candidate) => ({ ...candidate }));

  const closest = candidates.reduce((best, candidate) => {
    return Math.abs(candidate.beats - beats) < Math.abs(best.beats - beats) ? candidate : best;
  }, candidates[0] ?? { duration: '4' as Duration, dotted: false, beats: 1 });

  return closest.duration;
}

function alterToAccidental(alter: number, step: NoteName, keySignature: number): Accidental {
  if (!Number.isFinite(alter)) return '';
  if (alter > 0) return '#';
  if (alter < 0) return 'b';
  return keySignatureAccidentalFor(step, keySignature) ? 'n' : '';
}

function parseVoiceNumber(value: string): 1 | 2 {
  return value.trim() === '2' ? 2 : 1;
}

function readRepeatFlags(measureNode: Element): { repeatStart: boolean; repeatEnd: boolean } {
  let repeatStart = false;
  let repeatEnd = false;

  for (const repeatNode of Array.from(measureNode.querySelectorAll(':scope > barline > repeat'))) {
    const direction = repeatNode.getAttribute('direction');
    if (direction === 'forward') repeatStart = true;
    if (direction === 'backward') repeatEnd = true;
  }

  return { repeatStart, repeatEnd };
}

function findMeasureTempo(measureNode: Element): number | null {
  const soundTempo = parseFloat(
    measureNode.querySelector(':scope > direction > sound')?.getAttribute('tempo') || '',
  );
  if (Number.isFinite(soundTempo) && soundTempo > 0) {
    return Math.max(20, Math.min(300, Math.round(soundTempo)));
  }

  const metronomeTempo = parseFloat(textContent(measureNode.querySelector(':scope > direction per-minute')));
  if (Number.isFinite(metronomeTempo) && metronomeTempo > 0) {
    return Math.max(20, Math.min(300, Math.round(metronomeTempo)));
  }

  return null;
}

function musicXmlSignToClef(signText: string, lineText: string): Clef {
  const sign = signText.trim().toUpperCase();
  if (sign === 'F') return 'bass';
  if (sign === 'G') return 'treble';
  return lineText.trim() === '4' ? 'bass' : 'treble';
}

function clampFifths(value: number): number {
  return Math.max(-7, Math.min(7, Number.isFinite(value) ? value : 0));
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function textContent(node: Element | null | undefined): string {
  return node?.textContent?.trim() ?? '';
}
