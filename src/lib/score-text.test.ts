import { describe, expect, test } from 'bun:test';
import { checkPage, formatPageText, pageTextToSheet, parsePageText } from './score-text';
import { compareReadings } from './page-read';
import { readOmrMusicXml } from './omr-musicxml';

const TEXT = `title: Test
key: -1
time: 4/4
pickup: 1

system 1
S: F4:q | A4:h G4:q F4:q
B: F3:q | F3:w

lyrics S: Al- le- lu- ja
`;

describe('page text', () => {
  test('parses, checks and becomes a score with lyrics and a pickup', () => {
    const parsed = parsePageText(TEXT);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(checkPage(parsed.page)).toEqual([]);
    const sheet = pageTextToSheet(parsed.page);
    expect(sheet.pickup).toBe(1);
    expect(sheet.keySignature).toBe(-1);
    expect(sheet.staves.map(staff => staff.choirVoice)).toEqual(['soprano', 'bass']);
    expect(sheet.staves[0].measures[1].notes.map(note => note.lyric)).toEqual(['le-', 'lu-', 'ja']);
    expect(parsePageText(formatPageText(parsed.page))).toEqual(parsed);
  });

  test('lists bars that do not add up and unusual notes', () => {
    const parsed = parsePageText(TEXT.replace('A4:h G4:q F4:q', 'A4:h G4:q F7:q') .replace('F3:w', 'F3:h'));
    if (!parsed.ok) throw new Error(parsed.error);
    const messages = checkPage(parsed.page).map(problem => `${problem.bar} ${problem.voice}: ${problem.message}`);
    expect(messages).toContain('1 bass: 2 beats, the bar needs 4');
    expect(messages.some(message => message.startsWith('1 soprano: F7'))).toBe(true);
  });

  test('says where it cannot understand a line', () => {
    expect(parsePageText('S: A4:q H4:q')).toEqual({ ok: false, error: 'line 1: "H4" in "H4:q" is not a note (write e.g. C4, F#4, Bb3)' });
  });
});

describe('OMR MusicXML (homr)', () => {
  const note = (step: string, octave: number, type: string, duration: number, extra = '', x = 100) =>
    `<note>${extra}<pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>${duration}</duration><voice>1</voice><type>${type}</type></note><!-- imgpos: ${x}, 200 -->`;
  const xml = `<score-partwise><part id="P1">
    <measure number="1"><attributes><divisions>4</divisions><key><fifths>-1</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
      ${note('C', 4, 'quarter', 4)}${note('F', 4, 'quarter', 4, '<chord />')}</measure>
    <measure number="2">${note('F', 4, 'half', 8)}${note('A', 4, 'half', 8, '<chord />')}
      ${note('E', 4, 'half', 8, '', 300)}${note('G', 4, 'half', 8, '<chord />', 300)}</measure>
  </part></score-partwise>`;

  test('splits a two-voice staff into upper and lower voices, with the pickup', () => {
    const { page, boxes } = readOmrMusicXml(xml, { layout: 'one-per-staff' });
    expect(page.pickup).toBe(1);
    expect(page.systems[0][0].bars).toEqual(['C4+F4:q', 'F4+A4:h E4+G4:h']);
    expect(boxes.map(box => box.bar)).toEqual([0, 1]);
  });

  test('flags pitches the second reading does not see', () => {
    const main = parsePageText('system 1\nS: A4:q B4:q\nA: F4:q G4:q');
    const other = parsePageText('system 1\nS: A4:e B4:q D6:q\nA: F4:q');
    if (!main.ok || !other.ok) throw new Error('parse');
    const problems = compareReadings(main.page, other.page, 'Auto-detect');
    expect(problems.map(problem => problem.message)).toEqual(['Auto-detect does not see G4 here']);
  });
});
