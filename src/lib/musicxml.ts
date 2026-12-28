import { cleanText, clampKey, clampTempo, normalizeEnding } from './score';
import { barSigns, createEmptyMeasure, createEmptyStaff, createNewSheet, durationToBeats, genId, measureLength, pickupBeats, keyAt, keySignatureAccidentalFor, normalizeAccidentalForKey, normalizeChordFlags, noteDurationBeats, sameTime, tempoAt, timeAt, CHOIR_VOICES, DYNAMICS, MARKS, type Accidental, type BarChanges, type ChoirVoice, type Clef, type Duration, type Dynamic, type Expression, type Mark, type Measure, type Note, type NoteName, type Sheet, type Staff, type TimeSignature, withVerseLyric } from './music';
import { patchNotes, voiceNotes, type Voice } from './editor';
import { spansOf, tidySpans } from './expression';
import { melismas, partNotes } from './lyrics';
import { planScore, planVoiceMeasure, REST_SPLIT, type Direction, type PlannedNote, type ScorePlan } from './notation';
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
  /** Print the tempo the score opens with (default: yes). Changes of tempo inside it are always printed. */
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
  // What the export dialog says wins over what the score says.
  const composer = (options.composer ?? sheet.composer)?.trim();
  const lyricist = sheet.lyricist?.trim();
  const groups: RenderedGroup[][][] = staves.map(() => []);
  const score = planScore(sheet);

  const xml: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">',
    '<score-partwise version="4.0">',
    `  <work><work-title>${escapeXml(title)}</work-title></work>`,
    `  <movement-title>${escapeXml(title)}</movement-title>`,
  ];
  if (composer || lyricist) {
    xml.push(
      '  <identification>',
      ...(composer ? [`    <creator type="composer">${escapeXml(composer)}</creator>`] : []),
      ...(lyricist ? [`    <creator type="lyricist">${escapeXml(lyricist)}</creator>`] : []),
      '  </identification>',
    );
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
      const signsAt = (index: number) => barSigns(sheet.staves[0]?.measures[index]);
      const signs = signsAt(measureIndex);
      // The bracket of an ending goes over neighbouring bars with the same number, up to a repeat sign.
      const endingStarts = !!signs.ending && (signsAt(measureIndex - 1).ending !== signs.ending || !!signsAt(measureIndex - 1).repeatEnd);
      const endingStops = !!signs.ending && (signsAt(measureIndex + 1).ending !== signs.ending || !!signs.repeatEnd);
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
          xml.push(...tempoXml(sheet.tempo));
        }
      } else {
        const key = keyAt(sheet, measureIndex);
        const time = timeXml(sheet, measureIndex);
        const changed = [
          key !== keyAt(sheet, measureIndex - 1) ? `<key><fifths>${key}</fifths></key>` : '',
          time !== timeXml(sheet, measureIndex - 1) ? time : '',
        ].join('');
        if (changed) xml.push(`      <attributes>${changed}</attributes>`);
        const tempo = tempoAt(sheet, measureIndex);
        if (staffIndex === 0 && tempo !== tempoAt(sheet, measureIndex - 1)) xml.push(...tempoXml(tempo));
      }
      if (signs.repeatStart || endingStarts) {
        xml.push(`      <barline location="left">${signs.repeatStart ? '<bar-style>heavy-light</bar-style>' : ''}`
          + `${endingStarts ? `<ending number="${signs.ending}" type="start">${signs.ending}.</ending>` : ''}`
          + `${signs.repeatStart ? '<repeat direction="forward"/>' : ''}</barline>`);
      }
      const measureGroups: RenderedGroup[] = [];
      const hasVoice2 = voiceNotes(measure, 2).length > 0;
      xml.push(...buildVoiceXml(sheet, staff, measureIndex, 1, measureGroups, score, options.forDrawing));
      if (hasVoice2) {
        xml.push(`      <backup><duration>${beatsToDivisions(measureLength(sheet, measureIndex))}</duration></backup>`);
        xml.push(...buildVoiceXml(sheet, staff, measureIndex, 2, measureGroups, score, options.forDrawing));
      }
      groups[staffIndex].push(measureGroups);
      const style = signs.repeatEnd || measureIndex === measureTotal - 1 ? 'light-heavy' : signs.doubleBar ? 'light-light' : null;
      if (style || endingStops) {
        // The last ending stays open at its right unless a repeat sign closes it.
        xml.push(`      <barline location="right">${style ? `<bar-style>${style}</bar-style>` : ''}`
          + `${endingStops ? `<ending number="${signs.ending}" type="${signs.repeatEnd ? 'stop' : 'discontinue'}"/>` : ''}`
          + `${signs.repeatEnd ? '<repeat direction="backward"/>' : ''}</barline>`);
      }
      xml.push('    </measure>');
    }
    xml.push('  </part>');
  });

  xml.push('</score-partwise>');
  return { xml: xml.join('\n'), groups, measureCount: measureTotal };
}

function tempoXml(tempo: number): string[] {
  return [
    '      <direction placement="above">',
    `        <direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${tempo}</per-minute></metronome></direction-type>`,
    `        <sound tempo="${tempo}"/>`,
    '      </direction>',
  ];
}

/**
 * The <time> of a bar. Without a time signature every bar says how long it is, but the sign
 * is not printed: programs that count bars (the engraver too) get the right length.
 */
function timeXml(sheet: Sheet, measureIndex: number): string {
  const time = ([beats, unit]: [number, number]) => `<beats>${beats}</beats><beat-type>${unit}</beat-type></time>`;
  const shown = timeAt(sheet, measureIndex);
  if (shown) return `<time>${time(shown)}`;
  const quarters = measureLength(sheet, measureIndex);
  const unit = [4, 8, 16, 32].find(candidate => Math.abs(quarters * candidate / 4 - Math.round(quarters * candidate / 4)) < 1e-6) ?? 32;
  return `<time print-object="no">${time([Math.ceil(quarters * unit / 4 - 1e-6), unit])}`;
}

const momentKey = (beat: number) => Math.round(beat * 1000);

/** Where in the bar a voice breathes: at the ends of the notes with a breath mark. */
function breathMoments(groups: PlannedNote[][]): Set<number> {
  const out = new Set<number>();
  let beat = 0;
  for (const group of groups) {
    beat += noteDurationBeats(group[0].note);
    if (group.some(planned => planned.marks.includes('breath'))) out.add(momentKey(beat));
  }
  return out;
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
  // Both parts of a staff breathe together: one comma is printed.
  const breathsAbove = forDrawing && voice === 2 ? breathMoments(planVoiceMeasure(sheet, staff, measureIndex, 1, score).groups) : null;
  let beat = 0;
  for (const group of plan.groups) {
    beat += noteDurationBeats(group[0].note);
    if (breathsAbove?.has(momentKey(beat))) group[0] = { ...group[0], marks: group[0].marks.filter(mark => mark !== 'breath') };
    for (const direction of group[0].before) out.push(directionXml(direction, voice, forDrawing));
    for (const planned of group) out.push(...noteXml(planned, voice, forDrawing));
    for (const direction of group[0].after) out.push(directionXml(direction, voice, forDrawing));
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

/**
 * OSMD takes words such as "Fine", "D.C." or "a tempo" for instructions: it moves them, sets
 * them its own way or leaves them out. An invisible break after the first letter of each word
 * keeps them ordinary words, drawn over the note they belong to.
 */
function wordsForDrawing(text: string): string {
  return text.replace(/(^|[^\p{L}])(\p{L})/gu, '$1$2\u200c');
}

function directionXml(direction: Direction, voice: Voice, forDrawing: boolean): string {
  const side = direction.kind === 'text' ? 'above' : direction.side;
  const content = direction.kind === 'text' ? `<words font-style="italic">${escapeXml(forDrawing ? wordsForDrawing(direction.text) : direction.text)}</words>`
    : direction.kind === 'dynamic' ? `<dynamics><${direction.dynamic}/></dynamics>`
    : direction.kind === 'hairpinStart' ? `<wedge type="${direction.hairpin === 'cresc' ? 'crescendo' : 'diminuendo'}" number="${voice}"/>`
    : `<wedge type="stop" number="${voice}"/>`;
  return `      <direction placement="${side}"><direction-type>${content}</direction-type><voice>${voice}</voice></direction>`;
}

const ARTICULATIONS: Partial<Record<Mark, string>> = { staccato: 'staccato', tenuto: 'tenuto', accent: 'accent', breath: 'breath-mark' };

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
  for (const slur of planned.slurs) notations.push(`<slur type="${slur.type}" number="${slur.number}" placement="${slur.placement}"/>`);
  if (planned.tuplet === 'start' || planned.tuplet === 'both') notations.push('<tuplet type="start" bracket="yes"/>');
  if (planned.tuplet === 'stop' || planned.tuplet === 'both') notations.push('<tuplet type="stop"/>');
  const articulations = planned.marks.filter(mark => ARTICULATIONS[mark]);
  if (articulations.length) notations.push(`<articulations>${articulations.map(mark => `<${ARTICULATIONS[mark]}/>`).join('')}</articulations>`);
  if (planned.marks.includes('fermata')) notations.push(`<fermata type="${voice === 2 ? 'inverted' : 'upright'}"/>`);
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
  const composer = cleanText(textContent(score.querySelector('identification > creator[type="composer"]')));
  const lyricist = cleanText(textContent(score.querySelector('identification > creator[type="lyricist"]')));
  if (composer) imported.composer = composer;
  if (lyricist) imported.lyricist = lyricist;

  const partNodes = Array.from(score.querySelectorAll(':scope > part'));
  const { opening, changes } = readBarChanges(partNodes);
  Object.assign(imported, opening);
  const partNames = new Map<string, string>();
  for (const part of Array.from(score.querySelectorAll('part-list > score-part'))) {
    partNames.set(part.getAttribute('id') ?? '', textContent(part.querySelector('part-name')));
  }

  for (const partNode of partNodes) {
    const measuresByStaff: Measure[][] = [];
    const clefs = new Map<number, Clef>();
    let divisions = DIVISIONS;
    let staffCount = 1;
    let key = imported.keySignature;
    // Words, dynamics and hairpins stand before the note they belong to; a hairpin's end after it.
    const waiting = new Map<number, Expression>();
    const lastRoot = new Map<number, Note>();
    let ending: number | undefined;

    const measureNodes = Array.from(partNode.querySelectorAll(':scope > measure'));
    measureNodes.forEach((measureNode, measureIndex) => {
      key = changes[measureIndex]?.keyChange ?? key;
      for (const attributes of Array.from(measureNode.querySelectorAll(':scope > attributes'))) {
        const divisionsText = textContent(attributes.querySelector('divisions'));
        const stavesText = textContent(attributes.querySelector('staves'));
        if (divisionsText) divisions = Math.max(1, parseInt(divisionsText, 10) || divisions);
        if (stavesText) staffCount = Math.max(1, Math.min(4, parseInt(stavesText, 10) || staffCount));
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
        if (child.tagName === 'direction') {
          const at = clamp(parseInt(textContent(child.querySelector('staff')) || '1', 10) || 1, 1, staffCount);
          const { stop, ...starts } = readDirection(child);
          if (stop) {
            const last = lastRoot.get(at);
            if (last) last.hairpinStop = true;
          }
          waiting.set(at, { ...waiting.get(at), ...starts });
          continue;
        }
        if (child.tagName !== 'note' || child.querySelector('grace') || child.querySelector('cue')) continue;
        const staffNumber = clamp(parseInt(textContent(child.querySelector('staff')) || '1', 10) || 1, 1, staffCount);
        const rawVoice = textContent(child.querySelector('voice')) || '1';
        const map = voiceMap[staffNumber - 1];
        if (!map.has(rawVoice)) map.set(rawVoice, map.size === 0 ? 1 : 2);
        const voice = map.get(rawVoice)!;
        const note = readMusicXmlNote(child, divisions, key, voice);
        (buckets[staffNumber - 1][voice] ??= []).push(note);
        if (note.chord) continue;
        const found = waiting.get(staffNumber);
        const previous = lastRoot.get(staffNumber);
        if (found?.dynamic && previous?.hairpinStop) { // it leads to this dynamic
          delete previous.hairpinStop;
          note.hairpinStop = true;
        }
        Object.assign(note, found);
        waiting.delete(staffNumber);
        lastRoot.set(staffNumber, note);
      }

      const repeatStart = !!measureNode.querySelector(':scope > barline > repeat[direction="forward"]');
      const repeatEnd = !!measureNode.querySelector(':scope > barline > repeat[direction="backward"]');
      const endings = Array.from(measureNode.querySelectorAll(':scope > barline > ending'));
      const started = endings.find(node => node.getAttribute('type') === 'start');
      if (started) ending = normalizeEnding(parseInt(started.getAttribute('number') ?? '', 10));
      const doubleBar = Array.from(measureNode.querySelectorAll(':scope > barline')).some(node => node.getAttribute('location') !== 'left' && textContent(node.querySelector('bar-style')) === 'light-light');
      for (let staffIndex = 0; staffIndex < staffCount; staffIndex++) {
        const measure: Measure = {
          id: genId(),
          notes: normalizeChordFlags([...(buckets[staffIndex][1] ?? []), ...(buckets[staffIndex][2] ?? [])]),
        };
        if (repeatStart) measure.repeatStart = true;
        if (repeatEnd) measure.repeatEnd = true;
        if (ending) measure.ending = ending;
        if (doubleBar) measure.doubleBar = true;
        Object.assign(measure, changes[measureIndex]);
        measuresByStaff[staffIndex].push(measure);
      }
      if (endings.some(node => node.getAttribute('type') !== 'start')) ending = undefined;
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
  return tidySpans(withoutHeldSlurs(asHymnBook(imported)));
}

/**
 * A hymn book's four parts on two staves, as many files have them (often as a "Piano"
 * part): soprano and alto on the treble staff, tenor and bass on the bass staff. Two
 * staves without a choir part named, each in two voices nearly all the way, of single
 * notes in singing range, are read that way.
 */
function asHymnBook(sheet: Sheet): Sheet {
  const [upper, lower] = sheet.staves;
  if (sheet.staves.length !== 2 || upper.clef !== 'treble' || lower.clef !== 'bass') return sheet;
  if (sheet.staves.some(staff => staff.choirVoice || staff.voice2ChoirVoice)) return sheet;
  const sung = (staff: Staff, voice: Voice, low: number, high: number) => {
    const bars = staff.measures.filter(measure => voiceNotes(measure, 1).some(note => !note.isRest));
    const twoVoices = bars.filter(measure => voiceNotes(measure, voice).some(note => !note.isRest)).length;
    const notes = staff.measures.flatMap(measure => voiceNotes(measure, voice).filter(note => !note.isRest));
    const pitches = notes.map(note => pitchOf(note));
    return bars.length > 0 && twoVoices >= 0.8 * bars.length
      && notes.filter(note => note.chord).length <= 0.05 * notes.length
      && pitches.every(pitch => pitch >= low && pitch <= high);
  };
  // Generous singing ranges, in MIDI numbers: soprano C4–C6, alto F3–F5, tenor C3–C5, bass C2–E4.
  if (!sung(upper, 1, 60, 84) || !sung(upper, 2, 53, 77) || !sung(lower, 1, 48, 72) || !sung(lower, 2, 36, 64)) return sheet;
  const plain = (staff: Staff) => {
    const { name: _name, ...rest } = staff;
    return rest;
  };
  return {
    ...sheet,
    staves: [
      { ...plain(upper), choirVoice: 'soprano', voice2ChoirVoice: 'alto', voice2Clef: 'treble' },
      { ...plain(lower), choirVoice: 'tenor', voice2ChoirVoice: 'bass', voice2Clef: 'bass' },
    ],
  };
}

/** About a note's MIDI number, from its letter and octave (a sharp or flat aside: enough for a range). */
function pitchOf(note: Note): number {
  const steps: Record<NoteName, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  return 12 * (note.octave + 1) + steps[note.noteName];
}

/**
 * The key, time signature and tempo a file opens with, and where they change: per kind as
 * the first part that has them says. A key or time after the first note of a bar holds
 * from the next bar; a tempo there (a slowing down for playback) is left out. A time that
 * is hidden or "senza misura" means none: those bars are as long as their notes.
 */
function readBarChanges(parts: Element[]): { opening: Partial<Pick<Sheet, 'keySignature' | 'timeSignature' | 'tempo'>>; changes: BarChanges[] } {
  const keys = new Map<number, number>();
  const times = new Map<number, TimeSignature>();
  const tempos = new Map<number, number>();
  let firstBarIsPickup = false;
  for (const part of parts) {
    const found = { keys: new Map<number, number>(), times: new Map<number, TimeSignature>(), tempos: new Map<number, number>() };
    Array.from(part.querySelectorAll(':scope > measure')).forEach((bar, index) => {
      if (index === 0) firstBarIsPickup ||= bar.getAttribute('implicit') === 'yes' || bar.getAttribute('number') === '0';
      let begun = false;
      for (const child of Array.from(bar.children)) {
        if (child.tagName === 'note') begun = true;
        const tempo = child.tagName === 'direction' || child.tagName === 'sound' ? readTempo(child) : null;
        if (tempo && (!begun || index === 0) && !found.tempos.has(index)) found.tempos.set(index, tempo);
        if (child.tagName !== 'attributes') continue;
        const at = begun ? index + 1 : index;
        const fifths = textContent(child.querySelector('key > fifths'));
        if (fifths) found.keys.set(at, clampKey(parseInt(fifths, 10) || 0));
        const time = readTime(child.querySelector('time'));
        if (time !== undefined) found.times.set(at, time);
      }
    });
    if (!keys.size) found.keys.forEach((value, at) => keys.set(at, value));
    if (!times.size) found.times.forEach((value, at) => times.set(at, value));
    if (!tempos.size) found.tempos.forEach((value, at) => tempos.set(at, value));
  }
  // Some programs hide the time of a pickup bar and print it in the bar after.
  if (firstBarIsPickup && times.get(0) === null && times.get(1)) times.set(0, times.get(1)!);

  const changes: BarChanges[] = [];
  const collect = <T>(values: Map<number, T>, start: T, same: (a: T, b: T) => boolean, change: (value: T) => BarChanges): T => {
    const opening = values.has(0) ? values.get(0)! : start;
    let current = opening;
    for (const [at, value] of [...values].sort(([a], [b]) => a - b)) {
      if (at > 0 && !same(value, current)) changes[at] = { ...changes[at], ...change(value) };
      current = value;
    }
    return opening;
  };
  const { keySignature, timeSignature, tempo } = createNewSheet('');
  return {
    opening: {
      keySignature: collect(keys, keySignature, (a, b) => a === b, keyChange => ({ keyChange })),
      timeSignature: collect(times, timeSignature, sameTime, timeChange => ({ timeChange })),
      tempo: collect(tempos, tempo, (a, b) => a === b, tempoChange => ({ tempoChange })),
    },
    changes,
  };
}

/** What a <time> says: null for none to be seen, undefined when it says nothing. */
function readTime(node: Element | null): TimeSignature | undefined {
  if (!node) return undefined;
  if (node.getAttribute('print-object') === 'no' || node.querySelector('senza-misura')) return null;
  const beats = parseInt(textContent(node.querySelector('beats')), 10);
  const unit = parseInt(textContent(node.querySelector('beat-type')), 10);
  if (!beats && !unit) return undefined;
  return [clamp(beats || 4, 1, 32), [1, 2, 4, 8, 16].includes(unit) ? unit : 4];
}

/** Slurs over a held syllable are drawn from the words (notation.ts): they are not kept a second time. */
function withoutHeldSlurs(sheet: Sheet): Sheet {
  const starts = new Set<string>();
  const stops = new Set<string>();
  for (const staff of sheet.staves) for (const voice of [1, 2] as const) {
    const notes = partNotes(staff, voice);
    const held = new Set(melismas(notes).map(run => `${run.start.id} ${run.held[run.held.length - 1].id}`));
    for (const { start, stop } of spansOf(notes, 'slur')) {
      if (!held.has(`${start.id} ${stop.id}`)) continue;
      starts.add(start.id);
      stops.add(stop.id);
    }
  }
  return patchNotes(sheet, [...starts, ...stops], note => ({
    ...note,
    slurStart: note.slurStart && !starts.has(note.id) ? true : undefined,
    slurStop: note.slurStop && !stops.has(note.id) ? true : undefined,
  }));
}

/** The words, dynamic and hairpin of a <direction>; `stop`: a hairpin ends here. */
function readDirection(node: Element): Expression & { stop?: boolean } {
  const out: Expression & { stop?: boolean } = {};
  const words = cleanText(Array.from(node.querySelectorAll('direction-type > words')).map(word => textContent(word)).join(' '));
  if (words) out.text = words;
  const dynamic = DYNAMICS.find(name => node.querySelector(`direction-type > dynamics > ${name}`));
  if (dynamic) out.dynamic = dynamic as Dynamic;
  const wedge = node.querySelector('direction-type > wedge')?.getAttribute('type');
  if (wedge === 'crescendo') out.hairpinStart = 'cresc';
  else if (wedge === 'diminuendo') out.hairpinStart = 'dim';
  else if (wedge === 'stop') out.stop = true;
  return out;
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
  if (!chord) {
    const has = (selector: string) => !!noteNode.querySelector(`notations ${selector}`);
    const marks = (Object.entries(ARTICULATIONS) as Array<[Mark, string]>).filter(([, name]) => !isRest && has(`> articulations > ${name}`)).map(([mark]) => mark);
    if (has('> fermata')) marks.push('fermata');
    if (marks.length) note.marks = MARKS.filter(mark => marks.includes(mark));
    if (!isRest && has('> slur[type="start"]')) note.slurStart = true;
    if (!isRest && has('> slur[type="stop"]')) note.slurStop = true;
  }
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

/** The tempo that a <direction> or a <sound> gives. */
function readTempo(node: Element): number | null {
  const sound = node.tagName === 'sound' ? node : node.querySelector(':scope > sound');
  const soundTempo = parseFloat(sound?.getAttribute('tempo') || '');
  if (Number.isFinite(soundTempo) && soundTempo > 0) return clampTempo(Math.round(soundTempo));
  const metronomeTempo = parseFloat(textContent(node.querySelector('per-minute')));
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



