// Main OMR pipeline orchestrator.
// Mirrors oemer/ete.py extract() function.
import {
  NoteType,
} from './types';
import type {
  RasterImage, OmrResult, OmrDebug,
  ModelOutputs, ExtractedStaff,
  StaffDebug, MeasureDebug, NoteDebug,
  PipelineStages, RawComponent,
} from './types';
import { resizeToTarget, toImageData, createImageDataFromBuffer, connectedComponents } from './preprocess';
import { runUnetModel, runSegNetModel } from './inference';
import { extractStafflines, extractLinePaths } from './staffline';
import { extractNoteheads, groupNoteheads } from './notehead';
import { extractSymbols } from './symbols';
import { extractRhythm } from './rhythm';
import { buildMusicXml } from './build-xml';

export async function recognize(
  image: RasterImage,
  title: string = 'OMR Scan',
): Promise<OmrResult> {
  const warnings: string[] = [];

  // Step 1: Resize to target dimensions (3M-4.35M pixels as oemer does)
  const resized = resizeToTarget(image);
  const imageData = toImageData(resized);
  const { width, height } = resized;

  // Step 2: Run both UNet models
  warnings.push('Running staff/symbols model (this may take 1-2 minutes)...');
  const { staffSymbolsMap } = await runUnetModel(imageData);

  // Parse staff and symbols maps
  const modelOutputs: ModelOutputs = parseModelOutputs(staffSymbolsMap, width, height);

  warnings.push('Running segmentation model...');
  const { segMap } = await runSegNetModel(imageData);
  const segOutputs = parseSegOutputs(segMap, width, height);

  // Step 3: Extract stafflines
  warnings.push('Extracting stafflines...');
  const staffs = extractStafflines(modelOutputs.staff, width, height);
  if (!staffs.length) {
    warnings.push('No staff lines detected. Try a higher contrast image.');
    return createEmptyResult(width, height, warnings);
  }

  // Extract per-pixel line paths for each staff
  for (const staff of staffs) {
    const paths = extractLinePaths(staff, modelOutputs.staff, width, height);
    (staff as unknown as Record<string, unknown>).paths = paths;
  }

  // Collect raw components for debugging
  const rawComponents: RawComponent[] = [];

  // Step 4: Extract noteheads per staff
  warnings.push('Extracting noteheads...');
  const allNotes: import('./types').NoteHead[] = [];
  const allGroups: import('./types').NoteGroup[] = [];

  // Create group map (for symbol extraction)
  const groupMap = new Int32Array(width * height).fill(-1);

  for (const staff of staffs) {
    const staffNotes = extractNoteheads(
      segOutputs.notehead,
      staff,
      width,
      height,
    );
    // Assign track and group
    for (const note of staffNotes) {
      note.track = staff.track;
      note.group = staff.group;
    }

    const staffGroups = groupNoteheads(staffNotes, staff);

    // Fill group map
    for (const group of staffGroups) {
      const bbox = group.bbox;
      for (let y = Math.max(0, Math.round(bbox[1])); y <= Math.min(height - 1, Math.round(bbox[3])); y++) {
        for (let x = Math.max(0, Math.round(bbox[0])); x <= Math.min(width - 1, Math.round(bbox[2])); x++) {
          groupMap[y * width + x] = group.id;
        }
      }
    }

    // Collect raw notehead components for debug
    const noteComps = connectedComponents(
      segOutputs.notehead, width, height,
      Math.max(0, Math.round(staff.xLeft)),
      Math.max(0, Math.round(staff.yUpper - staff.unitSize * 3)),
      Math.min(width - 1, Math.round(staff.xRight)),
      Math.min(height - 1, Math.round(staff.yLower + staff.unitSize * 3)),
    );

    for (const c of noteComps) {
      const typicalArea = staff.unitSize * 1.4 * staff.unitSize;
      rawComponents.push({
        x: c.x, y: c.y, w: c.w, h: c.h,
        area: c.area, cx: c.cx, cy: c.cy,
        track: staff.track, group: staff.group,
        staffIndex: staffs.indexOf(staff),
        hasStem: false,
        type: c.area > typicalArea * 0.1 ? 'notehead' : 'unknown',
      });
    }

    allNotes.push(...staffNotes);
    allGroups.push(...staffGroups);
  }

  // Step 5: Extract symbols
  warnings.push('Extracting symbols (clefs, accidentals, rests, barlines)...');
  const symbols = extractSymbols(
    modelOutputs.symbols,
    segOutputs.stemsRests,
    segOutputs.clefsKeys,
    segOutputs.notehead,
    staffs,
    groupMap,
    width,
    height,
  );

  // Assign SFNs to nearby notes
  for (const sfn of symbols.sfns) {
    let bestNote: import('./types').NoteHead | null = null;
    let bestDist = Infinity;
    for (const note of allNotes) {
      if (note.track !== sfn.track || note.group !== sfn.group) continue;
      const dx = Math.abs(note.centerX - sfn.xCenter);
      const dy = Math.abs(note.centerY - (sfn.bbox[1] + sfn.bbox[3]) / 2);
      const spacing = staffs.find((s) => s.track === sfn.track)?.unitSize ?? 10;
      if (dx < spacing * 1.5 && dy < spacing * 1.5 && dx < bestDist) {
        bestDist = dx;
        bestNote = note;
      }
    }
    if (bestNote) {
      bestNote.sfn = sfn.label;
      sfn.noteId = bestNote.id;
      sfn.isKey = false;
    }
  }

  // Step 6: Extract rhythm (dots, beams, flags)
  warnings.push('Extracting rhythm...');
  extractRhythm(
    modelOutputs.symbols,
    segOutputs.stemsRests,
    segOutputs.clefsKeys,
    allNotes,
    allGroups,
    staffs,
    width,
    height,
  );

  // Step 7: Build MusicXML
  warnings.push('Building MusicXML...');
  const musicXml = buildMusicXml(
    staffs,
    allNotes,
    allGroups,
    symbols.barlines,
    symbols.clefs,
    symbols.sfns,
    symbols.rests,
    title,
  );

  // Build debug output
  const debug = buildDebug(
    width, height, staffs, allNotes, allGroups, symbols.barlines,
    modelOutputs, segOutputs, rawComponents,
  );

  return {
    stats: {
      stavesDetected: staffs.length,
      measuresDetected: symbols.barlines.length + 1,
      notesDetected: allNotes.filter((n) => !n.invalid).length,
      warnings,
    },
    debug,
    musicXml,
  };
}

function parseModelOutputs(
  map: Float32Array,
  width: number,
  height: number,
): ModelOutputs {
  const n = width * height;
  const staff = new Uint8Array(n);
  const symbols = new Uint8Array(n);

  for (let i = 0; i < n; i++) {
    const channel0 = map[i * 3]; // background
    const channel1 = map[i * 3 + 1]; // staff
    const channel2 = map[i * 3 + 2]; // symbols

    // argmax
    if (channel1 > channel0 && channel1 > channel2) {
      staff[i] = 1;
    } else if (channel2 > channel0 && channel2 > channel1) {
      symbols[i] = 1;
    }
  }

  return { staff, symbols, stemsRests: new Uint8Array(n), notehead: new Uint8Array(n), clefsKeys: new Uint8Array(n) };
}

function parseSegOutputs(
  map: Float32Array,
  width: number,
  height: number,
): { stemsRests: Uint8Array; notehead: Uint8Array; clefsKeys: Uint8Array } {
  const n = width * height;
  const stemsRests = new Uint8Array(n);
  const notehead = new Uint8Array(n);
  const clefsKeys = new Uint8Array(n);

  for (let i = 0; i < n; i++) {
    const ch0 = map[i * 4]; // background
    const ch1 = map[i * 4 + 1]; // stems/rests
    const ch2 = map[i * 4 + 2]; // notehead
    const ch3 = map[i * 4 + 3]; // clefs/keys

    // Pure argmax (matching oemer's inference.py)
    const maxVal = Math.max(ch0, ch1, ch2, ch3);
    if (ch1 === maxVal) stemsRests[i] = 1;
    if (ch2 === maxVal) notehead[i] = 1;
    if (ch3 === maxVal) clefsKeys[i] = 1;
  }

  return { stemsRests, notehead, clefsKeys };
}

function buildDebug(
  width: number,
  height: number,
  staffs: ExtractedStaff[],
  notes: import('./types').NoteHead[],
  groups: import('./types').NoteGroup[],
  barlines: import('./types').Barline[],
  modelOutputs: ModelOutputs,
  segOutputs: { stemsRests: Uint8Array; notehead: Uint8Array; clefsKeys: Uint8Array },
  rawComponents: RawComponent[],
): OmrDebug {
  const debugStaffs: StaffDebug[] = staffs.map((staff, idx) => ({
    index: idx,
    clef: staff.track === 0 ? 'treble' : 'bass',
    lines: staff.lines.map((l) => Math.round(l.yCenter)),
    slopes: staff.lines.map((l) => l.slope),
    spacing: Math.round(staff.unitSize),
    x1: Math.round(staff.xLeft),
    x2: Math.round(staff.xRight),
    y1: Math.round(staff.yUpper),
    y2: Math.round(staff.yLower),
    paths: ((staff as unknown as Record<string, unknown>).paths) as StaffDebug['paths'],
  }));

  const debugMeasures: MeasureDebug[] = [];
  const debugNotes: NoteDebug[] = [];

  // Group notes into measures using barlines
  for (const staff of staffs) {
    const staffBarlines = barlines
      .filter((b) => b.group === staff.group)
      .map((b) => b.xCenter)
      .sort((a, b) => a - b);

    let measureStart = staff.xLeft;
    const allBars = [measureStart, ...staffBarlines, staff.xRight];

    for (let mi = 0; mi < allBars.length - 1; mi++) {
      const x1 = allBars[mi];
      const x2 = allBars[mi + 1];

      const measureNotes = notes.filter(
        (n) => n.track === staff.track && n.group === staff.group &&
          n.centerX >= x1 && n.centerX < x2 && !n.invalid,
      );

      debugMeasures.push({
        staffIndex: staffs.indexOf(staff),
        measureIndex: mi,
        x1: Math.round(x1),
        x2: Math.round(x2),
        y1: Math.round(staff.yUpper - staff.unitSize * 2),
        y2: Math.round(staff.yLower + staff.unitSize * 2),
      });

      debugNotes.push(
        ...measureNotes.map((note) => ({
          staffIndex: staffs.indexOf(staff),
          measureIndex: mi,
          x: Math.round(note.centerX),
          y: Math.round(note.centerY),
          label: `${staffLinePosToStep(note.staffLinePos)}${noteOctave(note)}`,
          score: 0.8,
          chord: false,
          noteName: staffLinePosToStep(note.staffLinePos),
          accidental: note.sfn ?? '',
          octave: noteOctave(note),
          duration: noteTypeToDuration(note.label),
          dotted: note.hasDot,
          isRest: false,
          step: note.staffLinePos,
        })),
      );
    }
  }

  return {
    width,
    height,
    staffs: debugStaffs,
    measures: debugMeasures,
    notes: debugNotes,
    warnings: [],
    stages: {
      staffPred: modelOutputs.staff,
      symbolPred: modelOutputs.symbols,
      segMap: null, // segMap is already consumed
      noteheadPred: segOutputs.notehead,
      stemsRestsPred: segOutputs.stemsRests,
      clefsKeysPred: segOutputs.clefsKeys,
      rawComponents,
    },
  };
}

function staffLinePosToStep(pos: number): string {
  const steps = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
  return steps[((pos % 7) + 7) % 7];
}

function noteTypeToDuration(label: NoteType | null): string {
  switch (label) {
    case NoteType.WHOLE: return '1';
    case NoteType.HALF: return '2';
    case NoteType.QUARTER: return '4';
    case NoteType.EIGHTH: return '8';
    case NoteType.SIXTEENTH: return '16';
    default: return '4';
  }
}

function createEmptyResult(
  width: number,
  height: number,
  warnings: string[],
): OmrResult {
  return {
    stats: { stavesDetected: 0, measuresDetected: 0, notesDetected: 0, warnings },
    debug: { width, height, staffs: [], measures: [], notes: [], warnings },
  };
}

function noteOctave(note: import('./types').NoteHead): number {
  const clefOffset = note.track === 1 ? 18 : 30; // bass: 18, treble: 30
  const diatonic = clefOffset + note.staffLinePos;
  return Math.floor(diatonic / 7);
}
