/**
 * Harmonise with a chat assistant: the request carries the soprano as page text
 * (`score-text.ts`), the assistant answers with the same page and A, T and B lines added,
 * and the answer's lower parts go into the score. Nothing leaves the device by itself:
 * the user copies the request into the assistant and pastes its answer back.
 */
import { chordGroups, voiceNotes } from './editor';
import { melodyPart } from './harmonize';
import {
  BEAT_EPS, noteDurationBeats, timeAt, timeSignatureKey,
  type ChoirVoice, type Measure, type Note, type Sheet,
} from './music';
import { PAGE_TEXT_HELP, changesFrom, pageTextToSheet, parsePageText } from './score-text';

/** Bars per system in the request: short lines are easier for an assistant to keep in step. */
const BARS_PER_LINE = 4;

const LENGTH: Record<Note['duration'], string> = { '1': 'w', '2': 'h', '4': 'q', '8': 'e', '16': 's' };

function pitchText(note: Note): string {
  return `${note.noteName}${note.accidental}${note.octave}`;
}

/** One bar of a part as page text, notes as written (the key signature applies). */
export function barText(notes: Note[]): string {
  return chordGroups(notes).map(group => {
    const root = group[0];
    const length = `${LENGTH[root.duration]}${root.dotted ? '.' : ''}`;
    if (root.isRest) return `r:${length}`;
    return `${group.map(pitchText).join('+')}:${length}${root.tie ? '~' : ''}`;
  }).join(' ') || 'r:q';
}

/** The soprano of the score as page text, with the header the score opens with. */
export function melodyPageText(sheet: Sheet): string | null {
  const part = melodyPart(sheet);
  if (!part) return null;
  const measures = sheet.staves[part.staffIndex].measures;
  const lines = [
    `title: ${sheet.title}`,
    `key: ${sheet.keySignature}`,
    `time: ${timeSignatureKey(sheet.timeSignature)}`,
    ...(sheet.pickup ? [`pickup: ${sheet.pickup}`] : []),
  ];
  const firstBar = sheet.pickup ? 0 : 1;
  const changes = changesFrom(sheet);
  for (let start = 0, system = 1; start < measures.length; start += BARS_PER_LINE, system++) {
    const bars = measures.slice(start, start + BARS_PER_LINE);
    lines.push('', `system ${system}`);
    for (const change of changes) {
      if (change.measure < start || change.measure >= start + bars.length) continue;
      const said = [
        ...(change.keyChange !== undefined ? [`key ${change.keyChange}`] : []),
        ...(change.timeChange !== undefined ? [`time ${timeSignatureKey(change.timeChange)}`] : []),
        ...(change.tempoChange !== undefined ? [`tempo ${change.tempoChange}`] : []),
      ];
      lines.push(`bar ${change.measure + firstBar}: ${said.join(', ')}`);
    }
    lines.push(`S: ${bars.map(measure => barText(voiceNotes(measure, part.voice))).join(' | ')}`);
  }
  return lines.join('\n');
}

export type HarmonyStyle = 'hymn' | 'free';

/** What to ask the assistant, with the melody in it. */
export function harmonyRequest(sheet: Sheet, style: HarmonyStyle = 'hymn'): string | null {
  const page = melodyPageText(sheet);
  if (!page) return null;
  const manner = style === 'hymn'
    ? '- Hymn style: the alto, tenor and bass sing with the soprano, note for note in its rhythm, so all four voices sing every syllable together. Hold a note only where the soprano is tied. Over quick passing and neighbour notes keep the harmony and let the alto (or tenor) move with the soprano in thirds or sixths; change chords mainly on the beats.'
    : '- The lower voices may have their own rhythm (passing notes, suspensions, moving lines), but every bar must add up.';
  return `You are an experienced choir arranger. Write alto, tenor and bass parts under the soprano melody below, for a four-part (SATB) choir, in the style of a good church hymn book.

Rules:
- Keep the soprano EXACTLY as it is. Write the alto (A), tenor (T) and bass (B) lines.
${manner}
- Follow the classical rules of four-part writing: functional harmony in the key, cadences at the ends of phrases (fermatas, rests, the end), no parallel fifths or octaves, the leading tone rising to the tonic, the seventh of a dominant seventh falling, smooth inner voices, no voice crossing.
- Ranges: alto G3–D5, tenor C3–G4 (written at sounding pitch), bass E2–D4. At most an octave between soprano and alto, and between alto and tenor.
- Where the soprano has a rest, the other voices rest too.

Answer with the whole page, in a single code block, and nothing else: the same header, the same systems and bar lines, each system with four lines, S (unchanged), A, T and B. Every line of a system has the same number of bars, and every bar adds up to the time signature, like the soprano's.

Format ("page text"): ${PAGE_TEXT_HELP}

The melody:

\`\`\`
${page}
\`\`\`
`;
}

export interface LowerParts {
  alto: Measure[];
  tenor: Measure[];
  bass: Measure[];
}

export type AnswerResult = { ok: true; parts: LowerParts } | { ok: false; error: string };

/** The page text in an answer: the code block if there is one, else all of it. */
function pageOf(answer: string): string {
  const block = /```[a-z]*\s*\n([\s\S]*?)```/i.exec(answer);
  return block ? block[1] : answer;
}

const LETTER: Record<ChoirVoice, string> = { soprano: 'S', alto: 'A', tenor: 'T', bass: 'B' };

/** The alto, tenor and bass of an assistant's answer, checked against the score's bars. */
export function readHarmonyAnswer(sheet: Sheet, answer: string): AnswerResult {
  if (!answer.trim()) return { ok: false, error: 'Paste the assistant’s answer first' };
  const read = parsePageText(pageOf(answer));
  if (!read.ok) return { ok: false, error: `The answer is not page text: ${read.error}` };
  const page = pageTextToSheet(read.page);
  const part = melodyPart(sheet);
  if (!part) return { ok: false, error: 'The score has no melody' };
  const bars = sheet.staves[part.staffIndex].measures;
  if (read.page.keySignature !== sheet.keySignature) return { ok: false, error: `The answer is in another key (${read.page.keySignature}, the score has ${sheet.keySignature}): ask the assistant to keep the key` };

  const staffOf = (voice: ChoirVoice) => page.staves.find(staff => staff.choirVoice === voice);
  const missing = (['alto', 'tenor', 'bass'] as const).filter(voice => !staffOf(voice));
  if (missing.length) return { ok: false, error: `The answer has no ${missing.map(voice => LETTER[voice]).join(', ')} line` };

  const parts = { alto: staffOf('alto')!.measures, tenor: staffOf('tenor')!.measures, bass: staffOf('bass')!.measures };
  const count = parts.alto.length;
  if (count !== bars.length || parts.tenor.length !== count || parts.bass.length !== count) {
    return { ok: false, error: `The answer has ${count} bars, the score ${bars.length}: ask the assistant to keep every bar` };
  }
  // Every bar of the new parts as long as the soprano's (the answer's own S line where the score has triplets).
  const length = (notes: Note[]) => chordGroups(notes).reduce((sum, group) => sum + noteDurationBeats(group[0]), 0);
  const answerSoprano = staffOf('soprano')?.measures;
  const wrong: string[] = [];
  bars.forEach((measure, index) => {
    const own = voiceNotes(measure, part.voice);
    const want = own.some(note => note.triplet) && answerSoprano ? length(answerSoprano[index].notes) : length(own);
    for (const voice of ['alto', 'tenor', 'bass'] as const) {
      if (Math.abs(length(parts[voice][index].notes) - want) > BEAT_EPS && timeAt(sheet, index)) wrong.push(`${LETTER[voice]} in bar ${index + (sheet.pickup ? 0 : 1)}`);
    }
  });
  if (wrong.length) return { ok: false, error: `These bars do not add up: ${wrong.slice(0, 6).join(', ')}${wrong.length > 6 ? '…' : ''}. Ask the assistant to fix them` };
  return { ok: true, parts };
}
