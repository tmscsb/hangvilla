import { createEmptyMeasure, createEmptyStaff, createNewSheet, BEAT_EPS, durationToBeats, genId, getMeasureCapacity, measureCapacity, pickupBeats, keySignatureAccidentalFor, normalizeAccidentalForKey, normalizeChordFlags, noteDurationBeats, CHOIR_VOICES, type Accidental, type ChoirVoice, type Clef, type Duration, type Measure, type Note, type NoteName, type Sheet, type Staff, noteLyrics, withVerseLyric, lyricsShown } from './music';
import { chordGroups, midiOf, lyricContinues, lyricText, tieTargets, voiceNotes, type Voice } from './editor';
import { drawnClef, staffHasVoice2, staffPartsLabel } from './parts';

/** 24 divisions per quarter represent 16ths, dotted 16ths and 16th triplets exactly. */
const DIVISIONS = 24;
const DURATION_TYPE_MAP: Record<Duration, string> = {
  '1': 'whole',
  '2': 'half',
  '4': 'quarter',
  '8': 'eighth',
  '16': '16th',
};
const TYPE_DURATION_MAP: Record<string, Duration> = {
  breve: '1',
  whole: '1',
  half: '2',
  quarter: '4',
  eighth: '8',
  '16th': '16',
  '32nd': '16',
  '64th': '16',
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

export type PartNameStyle = 'full' | 'letters' | 'none';

export interface MusicXmlOptions {
  title?: string;
  composer?: string;
  includeTempoMarking?: boolean;
  /** Render at least this many measures (empty bars are filled with rests). */
  measureCount?: number;
  /** Use short part names (S, A, T, B) instead of full names. */
  shortNames?: boolean;
  /** Voice names before the staves: full (Soprano…), letters (S…) or none (drawn without names). Wins over shortNames. */
  partNames?: PartNameStyle;
  /** Restrict to these staves (default: all). */
  staffIds?: string[];
}

/** One rendered event of a staff voice in a measure, in emission order. */
export interface RenderedGroup {
  voice: Voice;
  noteIds: string[];
  isRest: boolean;
  padding: boolean;
}

export interface ScoreRenderData {
  xml: string;
  /** groups[staffIndex][measureIndex] = events in the order they were written. */
  groups: RenderedGroup[][][];
  measureCount: number;
}

export function sheetToMusicXml(sheet: Sheet, options: MusicXmlOptions = {}): string {
  return buildScoreMusicXml(sheet, options).xml;
}

/** Build MusicXML for the full score: one part per staff, voice 2 on the same staff. */
export function buildScoreMusicXml(sheet: Sheet, options: MusicXmlOptions = {}): ScoreRenderData {
  const staves = options.staffIds
    ? sheet.staves.filter(staff => options.staffIds!.includes(staff.id))
    : sheet.staves;
  const measureTotal = Math.max(1, options.measureCount ?? 0, ...staves.map(staff => staff.measures.length));
  const title = options.title?.trim() || sheet.title || 'Untitled';
  const composer = options.composer?.trim();
  const groups: RenderedGroup[][][] = staves.map(() => []);
  const slurs = melismaSlurs(sheet);

  const xml: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">',
    '<score-partwise version="4.0">',
    `  <work><work-title>${escapeXml(title)}</work-title></work>`,
    `  <movement-title>${escapeXml(title)}</movement-title>`,
  ];
  if (composer) {
    xml.push('  <identification>', `    <creator type="composer">${escapeXml(composer)}</creator>`, '  </identification>');
  }
  xml.push('  <part-list>');
  const style: PartNameStyle = options.partNames ?? (options.shortNames ? 'letters' : 'full');
  staves.forEach((staff, index) => {
    const sheetIndex = sheet.staves.indexOf(staff);
    const name = staffPartsLabel(staff, sheetIndex);
    const short = staffPartsLabel(staff, sheetIndex, true);
    xml.push(
      `    <score-part id="P${index + 1}">`,
      `      <part-name>${escapeXml(style === 'full' ? name : short)}</part-name>`,
      `      <part-abbreviation>${escapeXml(short)}</part-abbreviation>`,
      '      <score-instrument id="P' + (index + 1) + '-I1"><instrument-name>Voice</instrument-name></score-instrument>',
      '    </score-part>',
    );
  });
  xml.push('  </part-list>');

  staves.forEach((staff, staffIndex) => {
    xml.push(`  <part id="P${staffIndex + 1}">`);
    for (let measureIndex = 0; measureIndex < measureTotal; measureIndex++) {
      const measure = staff.measures[measureIndex];
      const repeatSource = sheet.staves[0]?.measures[measureIndex] ?? measure;
      // A pickup bar is bar 0 and incomplete ("implicit"); the bars after it count from 1.
      const pickup = pickupBeats(sheet) > 0;
      xml.push(pickup && measureIndex === 0
        ? '    <measure number="0" implicit="yes">'
        : `    <measure number="${pickup ? measureIndex : measureIndex + 1}">`);
      if (measureIndex === 0) {
        xml.push(
          '      <attributes>',
          `        <divisions>${DIVISIONS}</divisions>`,
          `        <key><fifths>${sheet.keySignature}</fifths></key>`,
          `        <time><beats>${sheet.timeSignature[0]}</beats><beat-type>${sheet.timeSignature[1]}</beat-type></time>`,
          `        ${formatClefXml(drawnClef(staff))}`,
          '      </attributes>',
        );
        if (staffIndex === 0 && options.includeTempoMarking !== false) {
          xml.push(
            '      <direction placement="above">',
            '        <direction-type><metronome><beat-unit>quarter</beat-unit>' +
              `<per-minute>${sheet.tempo}</per-minute></metronome></direction-type>`,
            `        <sound tempo="${sheet.tempo}"/>`,
            '      </direction>',
          );
        }
      }
      if (repeatSource?.repeatStart) {
        xml.push('      <barline location="left"><bar-style>heavy-light</bar-style><repeat direction="forward"/></barline>');
      }
      const measureGroups: RenderedGroup[] = [];
      const hasVoice2 = voiceNotes(measure, 2).length > 0;
      xml.push(...buildVoiceXml(sheet, staff, measure, measureIndex, 1, measureGroups, slurs));
      if (hasVoice2) {
        xml.push(`      <backup><duration>${beatsToDivisions(measureCapacity(sheet, measureIndex))}</duration></backup>`);
        xml.push(...buildVoiceXml(sheet, staff, measure, measureIndex, 2, measureGroups, slurs));
      }
      groups[staffIndex].push(measureGroups);
      if (repeatSource?.repeatEnd) {
        xml.push('      <barline location="right"><bar-style>light-heavy</bar-style><repeat direction="backward"/></barline>');
      } else if (measureIndex === measureTotal - 1) {
        xml.push('      <barline location="right"><bar-style>light-heavy</bar-style></barline>');
      }
      xml.push('    </measure>');
    }
    xml.push('  </part>');
  });

  xml.push('</score-partwise>');
  return { xml: xml.join('\n'), groups, measureCount: measureTotal };
}

function buildVoiceXml(
  sheet: Sheet,
  staff: Staff,
  measure: Measure | undefined,
  measureIndex: number,
  voice: Voice,
  rendered: RenderedGroup[],
  slurs: Map<string, 'start' | 'stop'>,
): string[] {
  const out: string[] = [];
  const groups = chordGroups(voiceNotes(measure, voice));
  const capacity = measureCapacity(sheet, measureIndex);
  const showLyrics = lyricsShown(sheet, sheet.staves.indexOf(staff), voice);
  const accidentalState = new Map<string, number>();
  const tiedInto = new Set<string>();

  // Notes tied from the previous group (possibly the previous measure).
  const previousMeasure = measureIndex > 0 ? staff.measures[measureIndex - 1] : undefined;
  const lastPrevious = chordGroups(voiceNotes(previousMeasure, voice)).at(-1) ?? [];
  for (const note of [...lastPrevious, ...groups.flat()]) {
    if (note.tie) for (const target of tieTargets(sheet, note.id)) tiedInto.add(target.id);
  }

  const tupletState = { open: false, beats: 0 };
  const beams = beamLines(sheet, measureIndex, groups.map(group => group[0]));
  const stem = voice === 2 ? 'down' : staffHasVoice2(staff) ? 'up' : undefined;
  let used = 0;
  // The last sung note before this bar: a word split over the bar line ("gasz- | tal") goes on.
  let previousLyrics: Array<string | undefined> = [];
  for (let index = measureIndex - 1; index >= 0; index--) {
    const sung = chordGroups(voiceNotes(staff.measures[index], voice)).map(group => group[0]).filter(root => root && !root.isRest).at(-1);
    if (sung) {
      previousLyrics = noteLyrics(sung);
      break;
    }
  }

  groups.forEach((group, groupIndex) => {
    const root = group[0];
    const beats = noteDurationBeats(root);
    let tuplet: 'start' | 'stop' | 'both' | null = null;
    if (root.triplet) {
      const starting = !tupletState.open;
      tupletState.open = true;
      tupletState.beats += beats;
      const nextIsTriplet = !!groups[groupIndex + 1]?.[0]?.triplet;
      const complete = Math.abs(tupletState.beats * 2 - Math.round(tupletState.beats * 2)) < 1e-4;
      if (complete || !nextIsTriplet) {
        tuplet = starting ? 'both' : 'stop';
        tupletState.open = false;
        tupletState.beats = 0;
      } else if (starting) {
        tuplet = 'start';
      }
    } else {
      tupletState.open = false;
      tupletState.beats = 0;
    }

    const sorted = root.isRest
      ? [root]
      : [...group].sort((a, b) => midiOf(a, sheet.keySignature) - midiOf(b, sheet.keySignature));
    sorted.forEach((note, index) => {
      out.push(...formatNoteXml(sheet, note, {
        voice,
        chord: index > 0,
        tuplet: index === 0 ? tuplet : null,
        accidentalState,
        tieStart: !!note.tie && tieTargets(sheet, note.id).length > 0,
        tieStop: tiedInto.has(note.id),
        lyrics: index === 0 && !root.isRest && showLyrics ? noteLyrics(root) : undefined,
        previousLyrics,
        slur: index === 0 ? slurs.get(root.id) : undefined,
        slurPlacement: voice === 1 && staffHasVoice2(staff) ? 'above' : 'below',
        stem,
        beams: index === 0 ? beams.get(root.id) : undefined,
      }));
    });
    if (!root.isRest) previousLyrics = noteLyrics(root);
    rendered.push({ voice, noteIds: sorted.map(note => note.id), isRest: root.isRest, padding: false });
    used += beats;
  });

  const remaining = Math.max(0, capacity - used);
  for (const rest of splitRestDuration(remaining)) {
    out.push(
      '      <note>',
      groups.length === 0 && voice === 1 && Math.abs(remaining - capacity) < BEAT_EPS ? '        <rest measure="yes"/>' : '        <rest/>',
      `        <duration>${beatsToDivisions(durationToBeats(rest.duration, rest.dotted))}</duration>`,
      `        <voice>${voice}</voice>`,
      `        <type>${DURATION_TYPE_MAP[rest.duration]}</type>`,
      ...(rest.dotted ? ['        <dot/>'] : []),
      '      </note>',
    );
    rendered.push({ voice, noteIds: [], isRest: true, padding: true });
  }
  return out;
}

/** Longest run of notes drawn under one slur; a longer run is lyrics that stop, not a held syllable. */
const MAX_MELISMA_NOTES = 8;

/**
 * Slurs over held syllables (melismas): a sung syllable followed by notes without one,
 * up to the next syllable or rest, gets a slur from its note to the last held note.
 * Only in voices with lyrics; a run that is only a tie needs no slur.
 */
export function melismaSlurs(sheet: Sheet): Map<string, 'start' | 'stop'> {
  const slurs = new Map<string, 'start' | 'stop'>();
  for (const staff of sheet.staves) {
    for (const voice of [1, 2] as Voice[]) {
      const roots = staff.measures.flatMap(measure => chordGroups(voiceNotes(measure, voice)).map(group => group[0]).filter(Boolean));
      let start: Note | undefined;
      let held: Note[] = [];
      let onlyTies = true;
      const close = () => {
        if (start && held.length && !onlyTies && held.length < MAX_MELISMA_NOTES) {
          slurs.set(start.id, 'start');
          slurs.set(held[held.length - 1].id, 'stop');
        }
        start = undefined;
        held = [];
        onlyTies = true;
      };
      let previous: Note | undefined;
      for (const root of roots) {
        if (root.isRest) {
          close();
        } else if (noteLyrics(root).some(Boolean)) {
          close();
          start = root;
        } else if (start) {
          if (!previous?.tie) onlyTies = false;
          held.push(root);
        }
        previous = root;
      }
      close();
    }
  }
  return slurs;
}

function formatNoteXml(
  sheet: Sheet,
  note: Note,
  context: {
    voice: Voice;
    chord: boolean;
    tuplet: 'start' | 'stop' | 'both' | null;
    accidentalState: Map<string, number>;
    tieStart: boolean;
    tieStop: boolean;
    /** Lyric per verse (index 0 = verse 1). */
    lyrics?: Array<string | undefined>;
    previousLyrics: Array<string | undefined>;
    slur?: 'start' | 'stop';
    /** Where the slur curves: below by the lyrics, or above for the upper voice of a shared staff. */
    slurPlacement?: 'above' | 'below';
    /** Stem direction: fixed when two voices share a staff, else left to the engraver. */
    stem?: 'up' | 'down';
    /** <beam> elements of this note. */
    beams?: string[];
  },
): string[] {
  const lines: string[] = ['      <note>'];
  if (context.chord) lines.push('        <chord/>');
  let displayAccidental: Accidental | '' = '';
  if (note.isRest) {
    lines.push('        <rest/>');
  } else {
    const alter = effectiveAlter(note, sheet.keySignature);
    lines.push('        <pitch>', `          <step>${note.noteName}</step>`);
    if (alter !== 0) lines.push(`          <alter>${alter}</alter>`);
    lines.push(`          <octave>${note.octave}</octave>`, '        </pitch>');
    // Show an accidental only when it differs from what the bar already implies.
    const key = `${note.noteName}${note.octave}`;
    const implied = context.accidentalState.get(key) ?? accidentalToAlter(keySignatureAccidentalFor(note.noteName, sheet.keySignature));
    if (alter !== implied && !context.tieStop) displayAccidental = alter === 1 ? '#' : alter === -1 ? 'b' : 'n';
    context.accidentalState.set(key, alter);
  }
  lines.push(`        <duration>${beatsToDivisions(noteDurationBeats(note))}</duration>`);
  if (context.tieStop) lines.push('        <tie type="stop"/>');
  if (context.tieStart) lines.push('        <tie type="start"/>');
  lines.push(`        <voice>${context.voice}</voice>`);
  lines.push(`        <type>${DURATION_TYPE_MAP[note.duration]}</type>`);
  if (note.dotted) lines.push('        <dot/>');
  if (displayAccidental) lines.push(`        <accidental>${accidentalToMusicXml(displayAccidental)}</accidental>`);
  if (note.triplet) {
    lines.push('        <time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>');
  }
  if (context.stem && !note.isRest) lines.push(`        <stem>${context.stem}</stem>`);
  for (const beam of context.beams ?? []) lines.push(`        ${beam}`);
  const notations: string[] = [];
  if (context.tieStop) notations.push('<tied type="stop"/>');
  if (context.tieStart) notations.push('<tied type="start"/>');
  // Held-syllable slurs sit below the notes, by the lyrics; on a staff of two voices the
  // upper voice's go above, so they never cross the lower voice.
  if (context.slur) notations.push(`<slur type="${context.slur}" number="1" placement="${context.slurPlacement ?? 'below'}"/>`);
  if (context.tuplet === 'start' || context.tuplet === 'both') notations.push('<tuplet type="start" bracket="yes"/>');
  if (context.tuplet === 'stop' || context.tuplet === 'both') notations.push('<tuplet type="stop"/>');
  if (notations.length) lines.push(`        <notations>${notations.join('')}</notations>`);
  (context.lyrics ?? []).forEach((lyric, index) => {
    if (!lyric || !lyricText(lyric)) return;
    const continues = lyricContinues(lyric);
    const fromPrevious = lyricContinues(context.previousLyrics[index]);
    const syllabic = continues ? (fromPrevious ? 'middle' : 'begin') : (fromPrevious ? 'end' : 'single');
    lines.push(
      `        <lyric number="${index + 1}"><syllabic>${syllabic}</syllabic><text>${escapeXml(lyricText(lyric))}</text></lyric>`,
    );
  });
  lines.push('      </note>');
  return lines;
}

function effectiveAlter(note: Note, keySignature: number): number {
  if (note.accidental === 'n') return 0;
  if (note.accidental === '') return accidentalToAlter(keySignatureAccidentalFor(note.noteName, keySignature));
  return accidentalToAlter(note.accidental);
}

function splitRestDuration(beats: number): Array<{ duration: Duration; dotted: boolean }> {
  const parts: Array<{ duration: Duration; dotted: boolean }> = [];
  let remaining = Math.round(beats * 1e6) / 1e6;
  while (remaining > 1e-4) {
    const next = REST_SPLIT_CANDIDATES.find(candidate => candidate.beats <= remaining + 1e-4);
    if (!next) break;
    parts.push({ duration: next.duration, dotted: next.dotted });
    remaining = Math.max(0, remaining - next.beats);
  }
  return parts;
}

function beatsToDivisions(beats: number): number {
  return Math.max(1, Math.round(beats * DIVISIONS));
}

function formatClefXml(clef: Clef): string {
  if (clef === 'bass') return '<clef><sign>F</sign><line>4</line></clef>';
  if (clef === 'treble8') return '<clef><sign>G</sign><line>2</line><clef-octave-change>-1</clef-octave-change></clef>';
  return '<clef><sign>G</sign><line>2</line></clef>';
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

// ─────────────────────────────────────────────── import

export function parseMusicXml(xmlText: string): Sheet {
  if (typeof DOMParser === 'undefined') throw new Error('MusicXML import is only available in the browser');
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('Invalid MusicXML');
  const score = doc.querySelector('score-partwise');
  if (!score) throw new Error('Only score-partwise MusicXML is supported');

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
  const partNames = new Map<string, string>();
  for (const part of Array.from(score.querySelectorAll('part-list > score-part'))) {
    partNames.set(part.getAttribute('id') ?? '', textContent(part.querySelector('part-name')));
  }

  for (const partNode of Array.from(score.querySelectorAll(':scope > part'))) {
    const measuresByStaff: Measure[][] = [];
    const clefs = new Map<number, Clef>();
    let divisions = DIVISIONS;
    let staffCount = 1;
    let key = globalKey;

    const measureNodes = Array.from(partNode.querySelectorAll(':scope > measure'));
    measureNodes.forEach((measureNode, measureIndex) => {
      for (const attributes of Array.from(measureNode.querySelectorAll(':scope > attributes'))) {
        const divisionsText = textContent(attributes.querySelector('divisions'));
        const stavesText = textContent(attributes.querySelector('staves'));
        const fifthsText = textContent(attributes.querySelector('key > fifths'));
        const beatsText = textContent(attributes.querySelector('time > beats'));
        const beatTypeText = textContent(attributes.querySelector('time > beat-type'));
        if (divisionsText) divisions = Math.max(1, parseInt(divisionsText, 10) || divisions);
        if (stavesText) staffCount = Math.max(1, Math.min(4, parseInt(stavesText, 10) || staffCount));
        if (fifthsText) key = globalKey = clamp(parseInt(fifthsText, 10) || 0, -7, 7);
        if (beatsText && beatTypeText) {
          globalTime = [clamp(parseInt(beatsText, 10) || 4, 1, 32), [1, 2, 4, 8, 16].includes(parseInt(beatTypeText, 10)) ? parseInt(beatTypeText, 10) : 4];
        }
        for (const clefNode of Array.from(attributes.querySelectorAll('clef'))) {
          const staffNumber = Math.max(1, parseInt(clefNode.getAttribute('number') || '1', 10) || 1);
          if (!clefs.has(staffNumber)) {
            clefs.set(staffNumber, musicXmlClef(
              textContent(clefNode.querySelector('sign')),
              textContent(clefNode.querySelector('line')),
              textContent(clefNode.querySelector('clef-octave-change')),
            ));
          }
        }
      }
      while (measuresByStaff.length < staffCount) measuresByStaff.push([]);

      const buckets: Array<Record<number, Note[]>> = Array.from({ length: staffCount }, () => ({}));
      const voiceMap: Array<Map<string, Voice>> = Array.from({ length: staffCount }, () => new Map());
      for (const child of Array.from(measureNode.children)) {
        if (child.tagName !== 'note' || child.querySelector('grace') || child.querySelector('cue')) continue;
        const staffNumber = clamp(parseInt(textContent(child.querySelector('staff')) || '1', 10) || 1, 1, staffCount);
        const rawVoice = textContent(child.querySelector('voice')) || '1';
        const map = voiceMap[staffNumber - 1];
        if (!map.has(rawVoice)) map.set(rawVoice, map.size === 0 ? 1 : 2);
        const voice = map.get(rawVoice)!;
        const note = readMusicXmlNote(child, divisions, key, voice);
        (buckets[staffNumber - 1][voice] ??= []).push(note);
      }

      const repeatStart = !!measureNode.querySelector(':scope > barline > repeat[direction="forward"]');
      const repeatEnd = !!measureNode.querySelector(':scope > barline > repeat[direction="backward"]');
      for (let staffIndex = 0; staffIndex < staffCount; staffIndex++) {
        const measure: Measure = {
          id: genId(),
          notes: normalizeChordFlags([...(buckets[staffIndex][1] ?? []), ...(buckets[staffIndex][2] ?? [])]),
        };
        if (repeatStart) measure.repeatStart = true;
        if (repeatEnd) measure.repeatEnd = true;
        measuresByStaff[staffIndex].push(measure);
      }
      if (measureIndex === 0) {
        const tempo = findMeasureTempo(measureNode);
        if (tempo) globalTempo = tempo;
      }
    });

    const partName = partNames.get(partNode.getAttribute('id') ?? '') ?? '';
    for (let staffIndex = 0; staffIndex < measuresByStaff.length; staffIndex++) {
      const clef = clefs.get(staffIndex + 1) ?? (staffIndex === 0 ? 'treble' : 'bass');
      const staff = createEmptyStaff(clef, guessChoirVoice(partName, imported.staves.length));
      staff.measures = measuresByStaff[staffIndex].length ? measuresByStaff[staffIndex] : [createEmptyMeasure()];
      if (partName && !guessChoirVoice(partName, -1)) staff.name = measuresByStaff.length > 1 ? `${partName} ${staffIndex + 1}` : partName;
      imported.staves.push(staff);
    }
  }

  if (imported.staves.length === 0) imported.staves = [createEmptyStaff('treble')];
  imported.keySignature = globalKey;
  imported.timeSignature = globalTime;
  imported.tempo = globalTempo;
  linkImportedLyricHyphens(imported);
  return imported;
}

function guessChoirVoice(partName: string, index: number): ChoirVoice | undefined {
  const name = partName.toLowerCase();
  const match = CHOIR_VOICES.find(voice => name.startsWith(voice) || name === voice[0] || name.startsWith(`${voice[0]}.`));
  if (match) return match;
  return index >= 0 && index < 4 && !partName ? CHOIR_VOICES[index] : undefined;
}

/** Hyphenated syllables were read as "Glo-"; nothing more to link, kept for clarity. */
function linkImportedLyricHyphens(_sheet: Sheet): void {}

function readMusicXmlNote(noteNode: Element, divisions: number, keySignature: number, voice: Voice): Note {
  const typeText = textContent(noteNode.querySelector('type'));
  const durationValue = parseInt(textContent(noteNode.querySelector('duration')) || '0', 10) || 0;
  const dotted = noteNode.querySelectorAll('dot').length > 0;
  const actual = parseInt(textContent(noteNode.querySelector('time-modification > actual-notes')) || '0', 10);
  const normal = parseInt(textContent(noteNode.querySelector('time-modification > normal-notes')) || '0', 10);
  const triplet = actual === 3 && normal === 2;
  const duration = durationFromMusicXml(typeText, durationValue, divisions, dotted, triplet);
  const isRest = !!noteNode.querySelector('rest');
  const chord = !!noteNode.querySelector('chord') && !isRest;
  const step = (textContent(noteNode.querySelector('pitch > step')) || 'B') as NoteName;
  const alter = Math.round(parseFloat(textContent(noteNode.querySelector('pitch > alter')) || '0') || 0);
  const octave = parseInt(textContent(noteNode.querySelector('pitch > octave')) || '4', 10) || 4;
  const accidental = normalizeAccidentalForKey(step, alterToAccidental(alter, step, keySignature), keySignature);
  const tie = Array.from(noteNode.querySelectorAll(':scope > tie')).some(node => node.getAttribute('type') === 'start')
    || Array.from(noteNode.querySelectorAll('notations > tied')).some(node => node.getAttribute('type') === 'start');
  // One <lyric> per verse; number="2" is verse 2 (without numbers: in order).
  const lyricsByVerse: string[] = [];
  Array.from(noteNode.querySelectorAll(':scope > lyric')).forEach((lyricNode, index) => {
    const value = textContent(lyricNode.querySelector('text'));
    if (!value) return;
    const syllabic = textContent(lyricNode.querySelector('syllabic'));
    const verse = Math.max(1, Math.min(20, parseInt(lyricNode.getAttribute('number') ?? '', 10) || index + 1));
    lyricsByVerse[verse - 1] = `${value}${syllabic === 'begin' || syllabic === 'middle' ? '-' : ''}`;
  });

  const note: Note = {
    id: genId(),
    noteName: step,
    accidental: isRest ? '' : accidental,
    octave,
    duration,
    dotted,
    isRest,
  };
  if (chord) note.chord = true;
  if (voice === 2) note.voice = 2;
  if (triplet) note.triplet = true;
  if (tie && !isRest) note.tie = true;
  if (!isRest && !chord) {
    lyricsByVerse.forEach((lyric, index) => { if (lyric) Object.assign(note, withVerseLyric(note, index + 1, lyric)); });
  }
  return note;
}

function durationFromMusicXml(typeText: string, value: number, divisions: number, dotted: boolean, triplet: boolean): Duration {
  const normalized = TYPE_DURATION_MAP[typeText?.toLowerCase() ?? ''];
  if (normalized) return normalized;
  const beats = (value > 0 && divisions > 0 ? value / divisions : 1) * (triplet ? 1.5 : 1);
  const candidates = REST_SPLIT_CANDIDATES.filter(candidate => candidate.dotted === dotted);
  return candidates.reduce((best, candidate) =>
    Math.abs(candidate.beats - beats) < Math.abs(best.beats - beats) ? candidate : best, candidates[0]).duration;
}

function alterToAccidental(alter: number, step: NoteName, keySignature: number): Accidental {
  if (alter > 0) return '#';
  if (alter < 0) return 'b';
  return keySignatureAccidentalFor(step, keySignature) ? 'n' : '';
}

function findMeasureTempo(measureNode: Element): number | null {
  const soundTempo = parseFloat(measureNode.querySelector(':scope > direction > sound, :scope > sound')?.getAttribute('tempo') || '');
  if (Number.isFinite(soundTempo) && soundTempo > 0) return clamp(Math.round(soundTempo), 20, 300);
  const metronomeTempo = parseFloat(textContent(measureNode.querySelector(':scope > direction per-minute')));
  if (Number.isFinite(metronomeTempo) && metronomeTempo > 0) return clamp(Math.round(metronomeTempo), 20, 300);
  return null;
}

function musicXmlClef(sign: string, line: string, octaveChange: string): Clef {
  const s = sign.trim().toUpperCase();
  if (s === 'F') return 'bass';
  if (s === 'G') return octaveChange.trim() === '-1' ? 'treble8' : 'treble';
  return line.trim() === '4' ? 'bass' : 'treble';
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Number.isFinite(value) ? value : min));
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

/** Beams group eighths and sixteenths by the beat: a quarter, or a dotted quarter in 6/8, 9/8 and 12/8. */
function beamUnit(timeSignature: [number, number]): number {
  const [count, unit] = timeSignature;
  return unit === 8 && count % 3 === 0 ? 1.5 : 1;
}

/**
 * The <beam> elements of each note (chord root) of one voice in a bar. Written out
 * rather than left to the engraver, whose guesses go wrong when two voices share a staff.
 */
export function beamLines(sheet: Sheet, measureIndex: number, roots: Note[]): Map<string, string[]> {
  const unit = beamUnit(sheet.timeSignature);
  // A pickup bar is the end of a full bar: its beats sit on the full bar's grid.
  const gridOffset = getMeasureCapacity(sheet.timeSignature) - measureCapacity(sheet, measureIndex);
  const runs: Note[][] = [];
  let run: Note[] = [];
  let runBeat = -1;
  let at = 0;
  for (const root of roots) {
    const beamable = !root.isRest && (root.duration === '8' || root.duration === '16');
    const beat = Math.floor((at + gridOffset + 1e-6) / unit);
    if (beamable && beat === runBeat) {
      run.push(root);
    } else {
      if (run.length > 1) runs.push(run);
      run = beamable ? [root] : [];
      runBeat = beamable ? beat : -1;
    }
    at += noteDurationBeats(root);
  }
  if (run.length > 1) runs.push(run);

  const lines = new Map<string, string[]>();
  for (const notes of runs) {
    notes.forEach((note, index) => {
      const first = index === 0;
      const last = index === notes.length - 1;
      const out = [`<beam number="1">${first ? 'begin' : last ? 'end' : 'continue'}</beam>`];
      if (note.duration === '16') {
        const before = notes[index - 1]?.duration === '16';
        const after = notes[index + 1]?.duration === '16';
        const kind = before && after ? 'continue' : after ? 'begin' : before ? 'end' : first ? 'forward hook' : 'backward hook';
        out.push(`<beam number="2">${kind}</beam>`);
      }
      lines.set(note.id, out);
    });
  }
  return lines;
}

