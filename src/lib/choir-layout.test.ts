import { describe, expect, test } from 'bun:test';
import { choirOnTwoStaves, mergeStavesAsVoices } from './editor';
import { buildScoreMusicXml } from './musicxml';
import { pageTextToSheet, parsePageText } from './score-text';
import { decodeSheet, encodeSheet } from './sheet-url';
import { normalizeSheet } from './score';

function satb(lyrics: Record<string, string>) {
  const parsed = parsePageText([
    'title: Test', 'time: 2/4', '',
    'system 1',
    'S: C5:q D5:q | E5:h', 'A: A4:q B4:q | C5:h', 'T: E4:q F4:q | G4:h', 'B: A2:q G2:q | C3:h',
    ...Object.entries(lyrics).map(([voice, words]) => `lyrics ${voice}: ${words}`),
  ].join('\n'));
  if (!parsed.ok) throw new Error(parsed.error);
  return pageTextToSheet(parsed.page);
}

/** The lyric texts printed on each MusicXML part, in order. */
function printedLyrics(xml: string): string[][] {
  return xml.split('<part id=').slice(1).map(part => [...part.matchAll(/<text>([^<]*)<\/text>/g)].map(match => match[1]));
}

describe('choir on two staves', () => {
  const same = { S: 'Glo- ri- a', A: 'Glo- ri- a', T: 'Glo- ri- a', B: 'Glo- ri- a' };

  test('Soprano + Alto above in treble, Tenor + Bass below in bass', () => {
    const sheet = choirOnTwoStaves(satb(same))!;
    expect(sheet.staves.map(staff => [staff.clef, staff.choirVoice, staff.voice2ChoirVoice])).toEqual([
      ['treble', 'soprano', 'alto'],
      ['bass', 'tenor', 'bass'],
    ]);
    expect(sheet.staves[1].measures[0].notes.filter(note => note.voice === 2).length).toBe(2); // the bass line
  });

  test('the same words for everyone are printed once, between the staves', () => {
    const sheet = choirOnTwoStaves(satb(same))!;
    expect(sheet.sharedLyrics).toBe('between');
    expect(printedLyrics(buildScoreMusicXml(sheet).xml)).toEqual([['Glo', 'ri', 'a'], []]);
    expect(printedLyrics(buildScoreMusicXml({ ...sheet, sharedLyrics: 'between-and-below' }).xml)).toEqual([['Glo', 'ri', 'a'], ['Glo', 'ri', 'a']]);
  });

  test('different words stay with each part', () => {
    const sheet = choirOnTwoStaves(satb({ ...same, B: 'A- men' }))!;
    expect(sheet.sharedLyrics).toBeUndefined();
    expect(printedLyrics(buildScoreMusicXml(sheet).xml)[1]).toEqual(['Glo', 'ri', 'A', 'men', 'a']); // bar by bar: tenor and bass both
  });

  describe('two parts with their own words on one staff', () => {
    /** The lines drawn on the top staff: line number → its syllables. */
    function drawnLines(soprano: string, alto: string, words: Record<string, string>): Record<string, string> {
      const parsed = parsePageText(['title: Test', 'time: 2/4', '', 'system 1', `S: ${soprano}`, `A: ${alto}`, ...Object.entries(words).map(([voice, text]) => `lyrics ${voice}: ${text}`)].join('\n'));
      if (!parsed.ok) throw new Error(parsed.error);
      const sheet = pageTextToSheet(parsed.page);
      const merged = mergeStavesAsVoices(sheet, sheet.staves[0].id, sheet.staves[1].id);
      const lines: Record<string, string[]> = {};
      for (const [, number, text] of buildScoreMusicXml(merged, { forDrawing: true }).xml.matchAll(/<lyric number="([^"]+)".*?<text>([^<]*)<\/text>/g)) (lines[number] ??= []).push(text);
      return Object.fromEntries(Object.entries(lines).map(([number, texts]) => [number, texts.join(' ')]));
    }
    const four = 'C5:q D5:q | E5:q F5:q';
    const low = 'A4:q B4:q | C5:q C5:q';

    test('different words: the upper part above, the lower part below', () => {
      expect(drawnLines(four, low, { S: 'Glo- ri- a Pa-', A: 'A- men, a- men' })).toEqual({ 'above-1': 'Glo ri a Pa', '1': 'A men, a men' });
    });

    test('the same words are printed once', () => {
      expect(drawnLines(four, low, { S: 'Glo- ri- a Deo', A: 'Glo- ri- a Deo' })).toEqual({ '1': 'Glo ri a Deo' });
    });

    test('the same words at other moments are printed for each', () => {
      expect(drawnLines(four, 'A4:e B4:e B4:q | C5:h', { S: 'Glo- ri- a, Deo', A: 'Glo- ri- a, Deo' })['above-1']).toContain('Glo ri a');
    });

    test('words typed under one part only stay below, for both', () => {
      expect(drawnLines(four, low, { S: 'Glo- ri- a Deo' })).toEqual({ '1': 'Glo ri a Deo' });
      expect(drawnLines('C5:q D5:q | r:h | E5:q F5:q', 'A4:q B4:q | r:h | C5:q C5:q', { S: 'Glo- ri, a Deo', A: 'Glo- ri,' })).toEqual({ '1': 'Glo ri, a Deo' });
    });

    test('each verse has its own line on both sides', () => {
      expect(drawnLines(four, low, { S: 'a b c d', A: 'e f g h', 'S 2': 'i j k l', 'A 2': 'm n o p' })).toEqual({ 'above-1': 'a b c d', 'above-2': 'i j k l', '1': 'e f g h', '2': 'm n o p' });
    });

    test('a MusicXML file keeps the words of both parts, by verse', () => {
      const xml = buildScoreMusicXml(choirOnTwoStaves(satb({ ...same, S: 'A- men, a' }))!).xml;
      expect(printedLyrics(xml)[0]).toHaveLength(6);
      expect(xml).toContain('<lyric number="1" placement="above">');
      expect(xml).not.toContain('above-');
    });
  });

  test('only a four-part score of one part per staff', () => {
    const sheet = satb(same);
    expect(choirOnTwoStaves(choirOnTwoStaves(sheet)!)).toBeNull();
    expect(choirOnTwoStaves({ ...sheet, staves: sheet.staves.slice(0, 3) })).toBeNull();
  });

  test('the lyrics placement survives links and saving', () => {
    const sheet = choirOnTwoStaves(satb(same))!;
    expect(decodeSheet(encodeSheet(sheet))?.sharedLyrics).toBe('between');
    expect(decodeSheet(encodeSheet({ ...sheet, sharedLyrics: undefined }))?.sharedLyrics).toBeUndefined();
    expect(normalizeSheet(JSON.parse(JSON.stringify(sheet))).sharedLyrics).toBe('between');
  });
});

describe('beams and stems', () => {
  function bar(time: string, soprano: string, alto?: string) {
    const parsed = parsePageText(['title: Beams', `time: ${time}`, '', 'system 1', `S: ${soprano}`, ...(alto ? [`A: ${alto}`] : [])].join('\n'));
    if (!parsed.ok) throw new Error(parsed.error);
    return pageTextToSheet(parsed.page);
  }
  const beams = (xml: string) => [...xml.matchAll(/<beam number="(\d)">([^<]+)<\/beam>/g)].map(match => `${match[1]}:${match[2]}`);

  test('eighths are beamed by the beat', () => {
    expect(beams(buildScoreMusicXml(bar('2/4', 'C5:e D5:e E5:e F5:e')).xml)).toEqual(['1:begin', '1:end', '1:begin', '1:end']);
    expect(beams(buildScoreMusicXml(bar('2/4', 'C5:q D5:e E5:e')).xml)).toEqual(['1:begin', '1:end']);
    expect(beams(buildScoreMusicXml(bar('6/8', 'C5:e D5:e E5:e F5:q G5:e')).xml)).toEqual(['1:begin', '1:continue', '1:end']);
    expect(beams(buildScoreMusicXml(bar('2/4', 'C5:e. D5:s E5:s F5:s G5:e')).xml)).toEqual(['1:begin', '1:end', '2:backward hook', '1:begin', '2:begin', '1:continue', '2:end', '1:end']);
  });

  test('two voices on a staff: stems up above, down below', () => {
    const sheet = choirOnTwoStaves(satb({ S: 'a', A: 'a', T: 'a', B: 'a' }))!;
    const top = buildScoreMusicXml(sheet).xml.split('<part id=')[1];
    expect([...top.matchAll(/<voice>(\d)<\/voice>[\s\S]*?<stem>(\w+)<\/stem>/g)].map(match => `${match[1]}${match[2]}`)).toEqual(
      ['1up', '1up', '2down', '2down', '1up', '2down'], // bar by bar: voice 1, then voice 2
    );
    // One voice per staff: away from the note farthest from the middle line (B4 in treble).
    const soprano = buildScoreMusicXml(satb({})).xml.split('<part id=')[1];
    expect([...soprano.matchAll(/<stem>(\w+)<\/stem>/g)].map(match => match[1])).toEqual(['down', 'down', 'down']);
    const alto = buildScoreMusicXml(satb({})).xml.split('<part id=')[2];
    expect([...alto.matchAll(/<stem>(\w+)<\/stem>/g)].map(match => match[1])).toEqual(['up', 'down', 'down']);
  });
});
