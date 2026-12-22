import { clampKey, clampTempo } from './score';
import { createEmptyMeasure, createEmptyStaff, createNewSheet, durationToBeats, genId, measureLength, pickupBeats, keySignatureAccidentalFor, normalizeAccidentalForKey, normalizeChordFlags, noteDurationBeats, CHOIR_VOICES, type Accidental, type ChoirVoice, type Clef, type Duration, type Measure, type Note, type NoteName, type Sheet, type Staff, type TimeSignature, withVerseLyric } from './music';
import { voiceNotes, type Voice } from './editor';
import { planScore, planVoiceMeasure, REST_SPLIT, type PlannedNote, type ScorePlan } from './notation';
import { drawnClef, staffPartsLabel } from './parts';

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
  /**
   * For our own drawing rather than a file: words both parts of a staff sing are written
   * once, and lines above the staff are numbered "above-1"… (see engraving.ts).
   */
  forDrawing?: boolean;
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
  const score = planScore(sheet);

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
          `        ${timeXml(sheet, 0)}`,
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
      } else if (!sheet.timeSignature && timeXml(sheet, measureIndex) !== timeXml(sheet, measureIndex - 1)) {
        xml.push(`      <attributes>${timeXml(sheet, measureIndex)}</attributes>`);
      }
      if (repeatSource?.repeatStart) {
        xml.push('      <barline location="left"><bar-style>heavy-light</bar-style><repeat direction="forward"/></barline>');
      }
      const measureGroups: RenderedGroup[] = [];
      const hasVoice2 = voiceNotes(measure, 2).length > 0;
      xml.push(...buildVoiceXml(sheet, staff, measureIndex, 1, measureGroups, score, options.forDrawing));
      if (hasVoice2) {
        xml.push(`      <backup><duration>${beatsToDivisions(measureLength(sheet, measureIndex))}</duration></backup>`);
        xml.push(...buildVoiceXml(sheet, staff, measureIndex, 2, measureGroups, score, options.forDrawing));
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

/**
 * The <time> of a bar. Without a time signature every bar says how long it is, but the sign
 * is not printed: programs that count bars (the engraver too) get the right length.
 */
function timeXml(sheet: Sheet, measureIndex: number): string {
  const time = ([beats, unit]: [number, number]) => `<beats>${beats}</beats><beat-type>${unit}</beat-type></time>`;
  if (sheet.timeSignature) return `<time>${time(sheet.timeSignature)}`;
  const quarters = measureLength(sheet, measureIndex);
  const unit = [4, 8, 16, 32].find(candidate => Math.abs(quarters * candidate / 4 - Math.round(quarters * candidate / 4)) < 1e-6) ?? 32;
  return `<time print-object="no">${time([Math.ceil(quarters * unit / 4 - 1e-6), unit])}`;
}

/** Print one voice of one bar as planned by the notation module. */
function buildVoiceXml(
  sheet: Sheet,
  staff: Staff,
  measureIndex: number,
  voice: Voice,
  rendered: RenderedGroup[],
  score: ScorePlan,
  forDrawing = false,
): string[] {
  const plan = planVoiceMeasure(sheet, staff, measureIndex, voice, score);
  const out: string[] = [];
  for (const group of plan.groups) {
    for (const planned of group) out.push(...noteXml(planned, voice, forDrawing));
    rendered.push({ voice, noteIds: group.map(planned => planned.note.id), isRest: group[0].note.isRest, padding: false });
  }
  for (const rest of plan.padding) {
    out.push(
      '      <note>',
      rest.wholeBar ? '        <rest measure="yes"/>' : '        <rest/>',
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

/** The lyric line number of a verse printed above the staff, in the XML we draw from. */
export const ABOVE_LINE = 'above-';

function noteXml(planned: PlannedNote, voice: Voice, forDrawing: boolean): string[] {
  const { note } = planned;
  const lines: string[] = ['      <note>'];
  if (planned.chord) lines.push('        <chord/>');
  if (note.isRest) {
    lines.push('        <rest/>');
  } else {
    lines.push('        <pitch>', `          <step>${note.noteName}</step>`);
    if (planned.alter !== 0) lines.push(`          <alter>${planned.alter}</alter>`);
    lines.push(`          <octave>${note.octave}</octave>`, '        </pitch>');
  }
  lines.push(`        <duration>${beatsToDivisions(noteDurationBeats(note))}</duration>`);
  if (planned.tieStop) lines.push('        <tie type="stop"/>');
  if (planned.tieStart) lines.push('        <tie type="start"/>');
  lines.push(`        <voice>${voice}</voice>`);
  lines.push(`        <type>${DURATION_TYPE_MAP[note.duration]}</type>`);
  if (note.dotted) lines.push('        <dot/>');
  if (planned.shownAccidental) lines.push(`        <accidental>${ACCIDENTAL_NAMES[planned.shownAccidental]}</accidental>`);
  if (note.triplet) {
    lines.push('        <time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>');
  }
  if (planned.stem) lines.push(`        <stem>${planned.stem}</stem>`);
  for (const beam of planned.beams) lines.push(`        <beam number="${beam.level}">${beam.kind}</beam>`);
  const notations: string[] = [];
  if (planned.tieStop) notations.push('<tied type="stop"/>');
  if (planned.tieStart) notations.push('<tied type="start"/>');
  if (planned.slur) notations.push(`<slur type="${planned.slur.type}" number="1" placement="${planned.slur.placement}"/>`);
  if (planned.tuplet === 'start' || planned.tuplet === 'both') notations.push('<tuplet type="start" bracket="yes"/>');
  if (planned.tuplet === 'stop' || planned.tuplet === 'both') notations.push('<tuplet type="stop"/>');
  if (notations.length) lines.push(`        <notations>${notations.join('')}</notations>`);
  for (const lyric of planned.lyrics) {
    if (forDrawing && lyric.place === 'repeated') continue;
    const above = lyric.place === 'above';
    const number = forDrawing && above ? `${ABOVE_LINE}${lyric.verse}` : `${lyric.verse}`;
    lines.push(`        <lyric number="${number}"${above ? ' placement="above"' : ''}><syllabic>${lyric.syllabic}</syllabic><text>${escapeXml(lyric.text)}</text></lyric>`);
  }
  lines.push('      </note>');
  return lines;
}

const ACCIDENTAL_NAMES: Record<Accidental, string> = { '#': 'sharp', b: 'flat', n: 'natural', '': '' };

function beatsToDivisions(beats: number): number {
  return Math.max(1, Math.round(beats * DIVISIONS));
}

function formatClefXml(clef: Clef): string {
  if (clef === 'bass') return '<clef><sign>F</sign><line>4</line></clef>';
  if (clef === 'treble8') return '<clef><sign>G</sign><line>2</line><clef-octave-change>-1</clef-octave-change></clef>';
  return '<clef><sign>G</sign><line>2</line></clef>';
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
  let globalTime: TimeSignature = imported.timeSignature;
  // Times that are all hidden, or "senza misura": the page shows none, and bars are as long as their notes.
  let hiddenTimes = 0;
  let shownTimes = 0;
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
        for (const time of Array.from(attributes.querySelectorAll('time'))) {
          if (time.getAttribute('print-object') === 'no' || time.querySelector('senza-misura')) hiddenTimes++;
          else shownTimes++;
        }
        if (divisionsText) divisions = Math.max(1, parseInt(divisionsText, 10) || divisions);
        if (stavesText) staffCount = Math.max(1, Math.min(4, parseInt(stavesText, 10) || staffCount));
        if (fifthsText) key = globalKey = clampKey(parseInt(fifthsText, 10) || 0);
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
  imported.timeSignature = hiddenTimes && !shownTimes ? null : globalTime;
  imported.tempo = globalTempo;
  return imported;
}

function guessChoirVoice(partName: string, index: number): ChoirVoice | undefined {
  const name = partName.toLowerCase();
  const match = CHOIR_VOICES.find(voice => name.startsWith(voice) || name === voice[0] || name.startsWith(`${voice[0]}.`));
  if (match) return match;
  return index >= 0 && index < 4 && !partName ? CHOIR_VOICES[index] : undefined;
}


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
  const candidates = REST_SPLIT.filter(candidate => candidate.dotted === dotted);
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
  if (Number.isFinite(soundTempo) && soundTempo > 0) return clampTempo(Math.round(soundTempo));
  const metronomeTempo = parseFloat(textContent(measureNode.querySelector(':scope > direction per-minute')));
  if (Number.isFinite(metronomeTempo) && metronomeTempo > 0) return clampTempo(Math.round(metronomeTempo));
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



