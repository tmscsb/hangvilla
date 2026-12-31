import { describe, expect, test } from 'bun:test';
import { checkPage, formatPageText, pageTextToSheet, parsePageText } from './score-text';
import { compareReadings } from './page-read';
import { readOmrMusicXml } from './omr-musicxml';
import { buildScoreMusicXml } from './musicxml';
import { melismaSlurs } from './lyrics';

const TEXT = `title: Test
composer: Somebody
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

test('a printed sharp or flat is no reason to look again: the second reading never sees them', () => {
  const main = parsePageText('system 1\nS: C#5:q Bn4:q\nA: F4:q G#4:q');
  const other = parsePageText('system 1\nS: C5:q B4:q\nA: F4:q');
  if (!main.ok || !other.ok) throw new Error('parse');
  expect(compareReadings(main.page, other.page, 'Auto-detect').map(problem => problem.message)).toEqual(['Auto-detect does not see G#4 here']);
});

describe('OMR clefs', () => {
  const part = (id: string, measures: string) => `<part id="${id}">${measures}</part>`;
  const measure = (clef: string, step: string, octave: number, newSystem = false) =>
    `<measure>${newSystem ? '<print new-system="yes" />' : ''}<attributes><divisions>1</divisions><time><beats>1</beats><beat-type>4</beat-type></time>${clef}</attributes><note><pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note></measure>`;
  const bass = '<clef><sign>F</sign><line>4</line></clef>';
  const treble = '<clef><sign>G</sign><line>2</line></clef>';

  test('a guessed clef on a later system of a lower staff is put back to the first', () => {
    // Bass staff, system 2 printed without a clef: homr guessed treble and read a G2 (bottom line) as E4.
    const xml = `<score-partwise>${part('P1', measure(treble, 'C', 5) + measure('', 'C', 5, true))}${part('P2', measure(bass, 'G', 2) + measure(treble, 'E', 4, true))}</score-partwise>`;
    const { page } = readOmrMusicXml(xml, { layout: 'one-per-staff' });
    expect(page.systems[1][1].bars).toEqual(['G2:q']);
  });

  test('one part with its staffs as alternating lines keeps every clef', () => {
    const xml = `<score-partwise>${part('P1', measure(treble, 'C', 5) + measure(bass, 'G', 2, true))}</score-partwise>`;
    const { page } = readOmrMusicXml(xml, { layout: 'one-per-staff' });
    expect(page.systems[1][0].bars).toEqual(['G2:q']);
  });
});

describe('verses', () => {
  const text = `key: 0
time: 2/4

system 1
S: C4:q D4:q | E4:h

lyrics S: Ma- gasz- tal
lyrics S 2: Csen- des éj
lyrics S 3: _ Ó- ra
`;

  test('page text carries verse 2 and 3 onto the notes and back', () => {
    const parsed = parsePageText(text);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(checkPage(parsed.page)).toEqual([]);
    const notes = pageTextToSheet(parsed.page).staves[0].measures.flatMap(measure => measure.notes);
    expect(notes.map(note => [note.lyric, ...(note.verses ?? [])])).toEqual([
      ['Ma-', 'Csen-'],
      ['gasz-', 'des', 'Ó-'],
      ['tal', 'éj', 'ra'],
    ]);
    expect(parsePageText(formatPageText(parsed.page))).toEqual(parsed);
  });

  test('every verse reaches MusicXML and the share link', async () => {

    const { encodeSheet, decodeSheet } = await import('./sheet-url');
    const parsed = parsePageText(text);
    if (!parsed.ok) throw new Error(parsed.error);
    const sheet = pageTextToSheet(parsed.page);
    const { xml } = buildScoreMusicXml(sheet);
    expect(xml).toContain('<lyric number="2"><syllabic>begin</syllabic><text>Csen</text></lyric>');
    expect(xml).toContain('<lyric number="3"><syllabic>end</syllabic><text>ra</text></lyric>');
    const back = decodeSheet(encodeSheet(sheet));
    expect(back?.staves[0].measures.flatMap(measure => measure.notes).map(note => note.verses)).toEqual([['Csen-'], ['des', 'Ó-'], ['éj', 'ra']]);
  });
});

describe('ties and held syllables', () => {
  const text = [
    'title: Held', 'time: 3/4', '',
    'system 1',
    'S: B4:e. F4:s D4:e F4:e E4:e C4:e | B3:h~ B3:q',
    'A: D4:q D4:q D4:q | D4:h. ',
    '',
    'lyrics S: Szent _ fi- ú a- lud- jál!',
    'lyrics A: La la la la',
  ].join('\n');

  test('"~" ties a note, and the tied note takes no syllable', () => {
    const parsed = parsePageText(text);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(checkPage(parsed.page)).toEqual([]);
    const sheet = pageTextToSheet(parsed.page);
    const [first, second] = sheet.staves[0].measures;
    expect(first.notes.map(note => note.lyric ?? '')).toEqual(['Szent', '', 'fi-', 'ú', 'a-', 'lud-']);
    expect(second.notes[0]).toMatchObject({ tie: true, lyric: 'jál!' });
    expect(second.notes[1].lyric).toBeUndefined();
  });

  test('a held syllable gets a slur; a tie alone does not', () => {
    const parsed = parsePageText(text);
    if (!parsed.ok) throw new Error(parsed.error);
    const sheet = pageTextToSheet(parsed.page);
    const slurs = melismaSlurs(sheet);
    const [first, second] = sheet.staves[0].measures;
    expect(slurs.get(first.notes[0].id)).toBe('start');
    expect(slurs.get(first.notes[1].id)).toBe('stop');
    expect(slurs.has(second.notes[0].id)).toBe(false);
    const { xml } = buildScoreMusicXml(sheet);
    expect(xml.match(/<slur type="start"/g)).toHaveLength(1);
  });
});
