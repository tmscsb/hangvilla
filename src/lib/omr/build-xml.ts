// MusicXML builder from extracted OMR elements.
// Port of oemer/build_system.py to TypeScript.
import type { ExtractedStaff, NoteHead, NoteGroup, Barline, ClefSymbol, SfnSymbol, RestSymbol } from './types';
import { NoteType } from './types';

interface MusicXmlContext {
  keySig: number; // Number of sharps (positive) or flats (negative)
  divisions: number;
  timeTop: number;
  timeBottom: number;
  tempo: number;
  currentMeasure: number;
  beatInMeasure: number;
}

export function buildMusicXml(
  staffs: ExtractedStaff[],
  notes: NoteHead[],
  groups: NoteGroup[],
  barlines: Barline[],
  clefs: ClefSymbol[],
  sfns: SfnSymbol[],
  rests: RestSymbol[],
  title: string = 'OMR Scan',
): string {
  const ctx: MusicXmlContext = {
    keySig: inferKeySignature(sfns),
    divisions: 4,
    timeTop: 4,
    timeBottom: 4,
    tempo: 120,
    currentMeasure: 0,
    beatInMeasure: 0,
  };

  // Group symbols by staff/group
  const numGroups = Math.max(...staffs.map((s) => s.group)) + 1;
  const numTracks = 2; // Default to piano grand staff

  const parts: string[] = [];
  for (let track = 0; track < numTracks; track++) {
    parts.push(buildPartXml(track, numGroups, staffs, notes, groups, barlines, clefs, sfns, rests, ctx, track));
  }

  const partsXml = parts.join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="4.0">
  <work>
    <work-title>${escapeXml(title)}</work-title>
  </work>
  <identification>
    <encoding>
      <software>Hangvilla OMR</software>
      <encoding-date>${new Date().toISOString().split('T')[0]}</encoding-date>
    </encoding>
  </identification>
  <part-list>
${Array.from({ length: numTracks }, (_, i) => buildPartListEntry(i + 1)).join('\n')}
  </part-list>
${partsXml}
</score-partwise>`;

  return xml;
}

function buildPartListEntry(trackNum: number): string {
  return `    <score-part id="P${trackNum}">
      <part-name>${trackNum === 1 ? 'Right Hand' : 'Left Hand'}</part-name>
    </score-part>`;
}

function buildPartXml(
  track: number,
  numGroups: number,
  staffs: ExtractedStaff[],
  notes: NoteHead[],
  groups: NoteGroup[],
  barlines: Barline[],
  clefs: ClefSymbol[],
  sfns: SfnSymbol[],
  rests: RestSymbol[],
  ctx: MusicXmlContext,
  partIdx: number,
): string {
  const trackStaffs = staffs.filter((s) => s.track === partIdx).sort((a, b) => a.group - b.group);
  const measures: string[] = [];

  // Get barlines sorted by x
  const trackBarlines = barlines
    .filter((b) => trackStaffs.some((s) => s.group === b.group))
    .sort((a, b) => a.xCenter - b.xCenter);

  for (const staff of trackStaffs) {
    const staffNotes = notes.filter((n) => n.track === staff.track && n.group === staff.group && !n.invalid);
    const staffGroups = groups.filter((g) => g.noteIds.some((id) => staffNotes.find((n) => n.id === id)));
    const staffRests = rests.filter((r) => r.track === staff.track && r.group === staff.group);
    const staffClefs = clefs.filter((c) => c.track === staff.track && c.group === staff.group);
    const staffSfns = sfns.filter((s) => s.track === staff.track && s.group === staff.group);

    // Partition into measures using barlines
    const staffBars = trackBarlines.filter((b) => b.group === staff.group);

    let measureStart = staff.xLeft;
    let measureIdx = 0;

    for (let bi = 0; bi <= staffBars.length; bi++) {
      const measureEnd = bi < staffBars.length ? staffBars[bi].xCenter : staff.xRight;

      const measureNotes = staffNotes.filter(
        (n) => n.centerX >= measureStart && n.centerX < measureEnd,
      );
      const measureRests = staffRests.filter(
        (r) => r.xCenter >= measureStart && r.xCenter < measureEnd,
      );
      const measureClefs = staffClefs.filter(
        (c) => c.xCenter >= measureStart && c.xCenter < measureEnd,
      );
      const measureSfns = staffSfns.filter(
        (s) => s.xCenter >= measureStart && s.xCenter < measureEnd,
      );

      const measureXml = buildMeasureXml(
        measureNotes,
        measureRests,
        measureClefs,
        measureSfns,
        staff,
        ctx,
        measureIdx === 0 && staff.group === 0,
      );

      if (measureXml) measures.push(measureXml);
      measureStart = measureEnd;
      measureIdx++;
    }
  }

  return `  <part id="P${partIdx + 1}">
${measures.join('\n')}
  </part>`;
}

function buildMeasureXml(
  notes: NoteHead[],
  rests: RestSymbol[],
  clefs: ClefSymbol[],
  sfns: SfnSymbol[],
  _staff: ExtractedStaff,
  ctx: MusicXmlContext,
  isFirstMeasure: boolean,
): string | null {
  const elements: string[] = [];

  // Attributes
  if (isFirstMeasure) {
    elements.push('      <attributes>');
    elements.push(`        <divisions>${ctx.divisions}</divisions>`);
    elements.push('        <key>');
    elements.push(`          <fifths>${ctx.keySig}</fifths>`);
    elements.push('        </key>');
    elements.push('        <time>');
    elements.push(`          <beats>${ctx.timeTop}</beats>`);
    elements.push(`          <beat-type>${ctx.timeBottom}</beat-type>`);
    elements.push('        </time>');
    // Clef
    const clef = clefs[0];
    if (clef) {
      elements.push('        <clef>');
      elements.push(`          <sign>${clef.label === 'fclef' ? 'F' : 'G'}</sign>`);
      elements.push(`          <line>${clef.label === 'fclef' ? 4 : 2}</line>`);
      elements.push('        </clef>');
    }
    elements.push('      </attributes>');

    // Tempo
    elements.push(`      <direction placement="above">
        <sound tempo="${ctx.tempo}"/>
      </direction>`);
  }

  // Sort notes and rests by x position
  const allElements: Array<{
    x: number;
    type: 'note' | 'rest';
    note?: NoteHead;
    rest?: RestSymbol;
  }> = [];

  for (const note of notes) {
    allElements.push({ x: note.centerX, type: 'note', note });
  }
  for (const rest of rests) {
    allElements.push({ x: rest.xCenter, type: 'rest', rest });
  }
  allElements.sort((a, b) => a.x - b.x);

  let beatPosition = 0;
  for (const el of allElements) {
    if (el.type === 'note' && el.note) {
      const note = el.note;
      const step = staffLinePosToStep(note.staffLinePos);
      const alter = note.sfn === 'sharp' ? 1 : note.sfn === 'flat' ? -1 : 0;
      const octave = Math.floor(note.staffLinePos / 7) + 4;
      const duration = noteTypeToDivisions(note.label, ctx.divisions);

      elements.push('      <note>');
      elements.push('        <pitch>');
      elements.push(`          <step>${step}</step>`);
      if (alter !== 0) elements.push(`          <alter>${alter}</alter>`);
      elements.push(`          <octave>${octave}</octave>`);
      elements.push('        </pitch>');
      elements.push(`        <duration>${duration}</duration>`);
      elements.push(`        <type>${noteTypeToName(note.label)}</type>`);
      if (note.hasDot) elements.push('        <dot/>');
      if (note.sfn && alter !== 0) {
        elements.push('        <accidental>');
        elements.push(`          <${note.sfn === 'sharp' ? 'sharp' : note.sfn === 'flat' ? 'flat' : 'natural'}/>`);
        elements.push('        </accidental>');
      }
      elements.push('      </note>');
      beatPosition += duration;
    } else if (el.type === 'rest' && el.rest) {
      const duration = restTypeToDivisions(el.rest.label, ctx.divisions);

      elements.push('      <note>');
      elements.push('        <rest/>');
      elements.push(`        <duration>${duration}</duration>`);
      if (el.rest.hasDot) elements.push("        <dot/>");
      elements.push('      </note>');
      beatPosition += duration;
    }
  }

  // Pad remaining beats with rests
  const totalBeats = ctx.timeTop * ctx.divisions;
  while (beatPosition < totalBeats) {
    const remain = totalBeats - beatPosition;
    const padDuration = Math.min(remain, ctx.divisions);
    elements.push('      <note>');
    elements.push('        <rest/>');
    elements.push(`        <duration>${padDuration}</duration>`);
    elements.push('      </note>');
    beatPosition += padDuration;
  }

  return `    <measure number="${ctx.currentMeasure + 1}">
${elements.join('\n')}
    </measure>`;
}

function staffLinePosToStep(pos: number): string {
  const steps = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
  return steps[((pos % 7) + 7) % 7];
}

function noteTypeToDivisions(label: NoteType | null, divisions: number): number {
  switch (label) {
    case NoteType.WHOLE: return divisions * 4;
    case NoteType.HALF: return divisions * 2;
    case NoteType.QUARTER: return divisions;
    case NoteType.EIGHTH: return Math.round(divisions / 2);
    case NoteType.SIXTEENTH: return Math.round(divisions / 4);
    default: return divisions;
  }
}

function restTypeToDivisions(label: string, divisions: number): number {
  if (label.includes('whole')) return divisions * 4;
  if (label.includes('half')) return divisions * 2;
  if (label.includes('quarter')) return divisions;
  if (label.includes('8th')) return Math.round(divisions / 2);
  if (label.includes('16th')) return Math.round(divisions / 4);
  return divisions;
}

function noteTypeToName(label: NoteType | null): string {
  switch (label) {
    case NoteType.WHOLE: return 'whole';
    case NoteType.HALF: return 'half';
    case NoteType.QUARTER: return 'quarter';
    case NoteType.EIGHTH: return 'eighth';
    case NoteType.SIXTEENTH: return '16th';
    default: return 'quarter';
  }
}

function inferKeySignature(sfns: SfnSymbol[]): number {
  if (!sfns.length) return 0;

  const sharps = sfns.filter((s) => s.label === 'sharp').length;
  const flats = sfns.filter((s) => s.label === 'flat').length;
  const naturals = sfns.filter((s) => s.label === 'natural').length;

  if (sharps > flats && sharps > naturals) return sharps;
  if (flats > sharps && flats > naturals) return -flats;
  return 0;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}
