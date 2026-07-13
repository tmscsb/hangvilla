// Oemer-style OMR types for browser implementation.

export interface RasterImage {
  width: number;
  height: number;
  data: Uint8ClampedArray | number[];
}

export interface OmrDebug {
  width: number;
  height: number;
  staffs: StaffDebug[];
  measures: MeasureDebug[];
  notes: NoteDebug[];
  warnings: string[];
  stages?: PipelineStages;
}

export interface PipelineStages {
  staffPred: Uint8Array | null;
  symbolPred: Uint8Array | null;
  segMap: Float32Array | null;
  noteheadPred: Uint8Array | null;
  stemsRestsPred: Uint8Array | null;
  clefsKeysPred: Uint8Array | null;
  rawComponents: RawComponent[] | null;
}

export interface RawComponent {
  x: number;
  y: number;
  w: number;
  h: number;
  area: number;
  cx: number;
  cy: number;
  track: number;
  group: number;
  staffIndex: number;
  hasStem: boolean;
  type: 'notehead' | 'rest' | 'sfn' | 'clef' | 'barline' | 'unknown';
}

export interface StaffDebug {
  index: number;
  clef: string;
  lines: number[];
  slopes: number[];
  spacing: number;
  x1: number;
  x2: number;
  y1: number;
  y2: number;
  paths?: Array<Array<{ x: number; y: number; confidence?: number }>>;
}

export interface MeasureDebug {
  staffIndex: number;
  measureIndex: number;
  x1: number;
  x2: number;
  y1: number;
  y2: number;
}

export interface NoteDebug {
  staffIndex: number;
  measureIndex: number;
  x: number;
  y: number;
  label: string;
  score: number;
  chord: boolean;
  noteName: string;
  accidental: string;
  octave: number;
  duration: string;
  dotted: boolean;
  isRest: boolean;
  step: number;
}

export interface OmrResult {
  stats: {
    stavesDetected: number;
    measuresDetected: number;
    notesDetected: number;
    warnings: string[];
  };
  debug: OmrDebug;
  musicXml?: string;
  debugOverlayUrl?: string;
  sourceImageUrl?: string;
}

// Internal model output types
export type StaffSymbolsMap = Float32Array; // channel 1=staff, 2=symbols
export type SegmentationMap = Float32Array; // channels: stems_rests, notehead, clefs_keys

export interface ModelOutputs {
  staff: Uint8Array;
  symbols: Uint8Array;
  stemsRests: Uint8Array;
  notehead: Uint8Array;
  clefsKeys: Uint8Array;
}

// Staff extraction types
export interface ExtractedLine {
  points: Array<[number, number]>; // [y, x] pairs
  label: number; // 0-4 for staff line index
  yCenter: number;
  yUpper: number;
  yLower: number;
  xCenter: number;
  xLeft: number;
  xRight: number;
  slope: number;
}

export interface ExtractedStaff {
  lines: ExtractedLine[];
  track: number;
  group: number;
  yCenter: number;
  yUpper: number;
  yLower: number;
  xCenter: number;
  xLeft: number;
  xRight: number;
  unitSize: number;
  slope: number;
  isInterp: boolean;
}

// Notehead types
export enum NoteType {
  QUARTER = 'quarter',
  HALF = 'half',
  WHOLE = 'whole',
  EIGHTH = 'eighth',
  SIXTEENTH = '16th',
}

export interface NoteHead {
  id: number;
  bbox: [number, number, number, number]; // x1, y1, x2, y2
  centerX: number;
  centerY: number;
  track: number;
  group: number;
  staffLinePos: number;
  label: NoteType | null;
  stemUp: boolean | null;
  hasStem: boolean;
  hasDot: boolean;
  sfn: string | null; // accidental type
  invalid: boolean;
  forceLabel: NoteType | null;
}

// Symbol types
export interface Barline {
  bbox: [number, number, number, number];
  xCenter: number;
  group: number;
}

export interface ClefSymbol {
  bbox: [number, number, number, number];
  xCenter: number;
  label: 'gclef' | 'fclef';
  track: number;
  group: number;
}

export interface SfnSymbol {
  bbox: [number, number, number, number];
  xCenter: number;
  noteId: number | null;
  isKey: boolean;
  track: number;
  group: number;
  label: 'sharp' | 'flat' | 'natural';
}

export interface RestSymbol {
  bbox: [number, number, number, number];
  xCenter: number;
  label: string;
  hasDot: boolean | null;
  track: number;
  group: number;
}

// Note group types
export interface NoteGroup {
  id: number;
  bbox: [number, number, number, number];
  noteIds: number[];
  stemUp: boolean | null;
  hasStem: boolean;
  topNoteIds: number[];
  bottomNoteIds: number[];
  allSameType: boolean;
}
