import { describe, expect, test } from 'bun:test';
import { createNewSheet, type Sheet } from './music';
import { encodeSheet } from './sheet-url';
import { findLinkedSheet, importScore, scoreFromPageLink, sheetFromLink, withWholeBars } from './interchange';
import { AI_PAGE_GUIDE, APP_ADDRESS } from './assistant-guide';

function withNotes(): Sheet {
  const sheet = createNewSheet('Hymn');
  sheet.keySignature = -3; // E♭ major
  sheet.staves[0].measures = [
    { id: 'm1', notes: [
      { id: 'a', noteName: 'E', accidental: '', octave: 4, duration: '4', dotted: false, isRest: false },
      { id: 'b', noteName: 'D', accidental: '#', octave: 4, duration: '4', dotted: false, isRest: false },
      { id: 'c', noteName: 'A', accidental: 'n', octave: 4, duration: '2', dotted: false, isRest: false },
    ] },
    { id: 'm2', notes: [] },
  ];
  return sheet;
}

describe('score interchange', () => {
  test('share links keep the written spelling (E♭ stays E♭, D♯ stays D♯)', () => {
    const sheet = withNotes();
    const decoded = sheetFromLink(`https://choir.example/?s=${encodeSheet(sheet)}`)!;
    expect(decoded.staves[0].measures[0].notes.map(n => `${n.noteName}${n.accidental}${n.octave}`)).toEqual(['E4', 'D#4', 'An4']);
  });

  test('imports come out with equal measure counts', () => {
    const result = importScore(JSON.stringify(withNotes()));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(new Set(result.sheet.staves.map(staff => staff.measures.length))).toEqual(new Set([2]));
  });

  test('a bare link code imports too', () => {
    const result = importScore(encodeSheet(withNotes()));
    expect(result.ok && result.sheet.title).toBe('Hymn');
  });

  test('unrecognised text is a readable error', () => {
    expect(importScore('hello there')).toEqual({ ok: false, error: 'Paste a share link, a saved score, MusicXML or page text' });
    expect(importScore('{"title":1}')).toEqual({ ok: false, error: 'That file is not a saved score' });
    expect(importScore('')).toMatchObject({ ok: false });
  });

  test('page text imports as a score', () => {
    const result = importScore('title: Test\ntime: 2/4\n\nsystem 1\nS: C5:q D5:q | E5:h\n\nlyrics S: La la lu');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.sheet.title).toBe('Test');
      expect(result.sheet.staves[0].measures[1].notes[0].lyric).toBe('lu');
    }
  });

  test('a link to a score already saved finds it, whatever the ids', () => {
    const saved = importScore(JSON.stringify(withNotes()));
    if (!saved.ok) throw new Error('import failed');
    const linked = sheetFromLink(encodeSheet(withNotes()))!;
    expect(findLinkedSheet([createNewSheet('Other'), saved.sheet], linked)).toBe(saved.sheet);
    expect(findLinkedSheet([createNewSheet('Other')], linked)).toBeUndefined();
  });
});

describe('a link written by a chat assistant', () => {
  const link = `${APP_ADDRESS}/#page=title:%20Example;key:%20-1;time:%204/4;staves:%202;S:%20C5:q%20C5:q%20D5:h%20|%20C5:w;A:%20A4:q%20A4:q%20B4:h%20|%20A4:w;T:%20F4:q%20F4:q%20F4:h%20|%20F4:w;B:%20F3:q%20F3:q%20B2:h%20|%20F3:w`;

  test('opens as a score, on two staves when asked', () => {
    const result = scoreFromPageLink(link)!;
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.sheet.title).toBe('Example');
    expect(result.sheet.keySignature).toBe(-1);
    expect(result.sheet.staves).toHaveLength(2);
    expect(result.sheet.staves[0].measures).toHaveLength(2);
  });

  test('the example in the guide for assistants is a link that works', () => {
    const example = AI_PAGE_GUIDE.split('\n').map(line => line.trim()).find(line => line.startsWith(`${APP_ADDRESS}/#page=title`))!;
    expect(scoreFromPageLink(example)?.ok).toBe(true);
  });

  test('the page text example in the guide imports', () => {
    const text = AI_PAGE_GUIDE.slice(AI_PAGE_GUIDE.indexOf('title: 87.'), AI_PAGE_GUIDE.indexOf('- key: number'));
    const result = importScore(text);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.sheet.staves).toHaveLength(2);
  });

  test('sharps, real line breaks and fully encoded links are understood too', () => {
    const encoded = `${APP_ADDRESS}/#page=${encodeURIComponent('title: Sharp\nkey: 1\nS: F#4:h G4:h\nA: D4:w')}`;
    const result = scoreFromPageLink(encoded)!;
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.sheet.staves[0].measures[0].notes[0].accidental).toBe('#');
    const literal = scoreFromPageLink(`${APP_ADDRESS}/#page=key:%201;S:%20F#4:h%20G4:h;A:%20D4:w`)!;
    expect(literal.ok).toBe(true);
  });

  test('other links are left alone, broken ones say why', () => {
    expect(scoreFromPageLink(`${APP_ADDRESS}/?s=abc`)).toBeNull();
    const broken = scoreFromPageLink(`${APP_ADDRESS}/#page=S:%20X9:q`)!;
    expect(broken.ok).toBe(false);
  });
});

describe('bars a file splits in two', () => {
  const note = (noteName: 'C' | 'D' | 'E' | 'F' | 'G' | 'A' | 'B', octave: number, duration: '1' | '2' | '4', words?: string[]) => ({
    id: `${noteName}${octave}${duration}${Math.random()}`, noteName, accidental: '' as const, octave, duration, dotted: duration === '2' && words?.[2] === 'dotted', isRest: false,
    ...(words?.[0] ? { lyric: words[0] } : {}), ...(words?.[1] ? { verses: [words[1]] } : {}),
  });
  const show = (sheet: Sheet) => sheet.staves[0].measures.map(measure => measure.notes.map(n => `${n.noteName}${n.octave}${n.lyric ? `(${n.lyric})` : ''}`).join(' ')).join(' | ');

  test('3 + 1 beats of 4/4 become one bar', () => {
    const sheet = createNewSheet('Split');
    sheet.staves = [sheet.staves[0]];
    sheet.staves[0].measures = [
      { id: 'a', notes: [note('C', 4, '4'), note('D', 4, '4'), note('E', 4, '4')] },
      { id: 'b', notes: [note('F', 4, '4')], doubleBar: true },
      { id: 'c', notes: [note('G', 4, '1')] },
    ];
    const whole = withWholeBars(sheet);
    expect(show(whole)).toBe('C4 D4 E4 F4 | G4');
    expect(whole.staves[0].measures[0].doubleBar).toBe(true);
  });

  test('a repeat in the middle of a bar, back to the upbeat, is written out with the second line of words', () => {
    const sheet = createNewSheet('Ein feste Burg');
    sheet.staves = [sheet.staves[0]];
    sheet.pickup = 1;
    const dotted = (noteName: 'G', octave: number, words: string[]) => ({ ...note(noteName, octave, '2', words), dotted: true });
    sheet.staves[0].measures = [
      { id: 'p', notes: [note('D', 5, '4', ['Ein', 'Er'])] },
      { id: '1', notes: [note('D', 5, '2', ['fes-', 'hilft']), note('C', 5, '4', ['te', 'uns']), note('B', 4, '4', ['Burg', 'frei'])] },
      { id: '2', notes: [dotted('G', 4, ['Gott,', 'Not,'])], repeatEnd: true },
      { id: '2a', notes: [note('D', 4, '4', ['Der'])] },
      { id: '3', notes: [note('E', 4, '1', ['Feind.'])] },
    ];
    const whole = withWholeBars(sheet);
    expect(show(whole)).toBe('D5(Ein) | D5(fes-) C5(te) B4(Burg) | G4(Gott,) D5(Er) | D5(hilft) C5(uns) B4(frei) | G4(Not,) D4(Der) | E4(Feind.)');
    expect(whole.staves[0].measures.some(measure => measure.repeatStart || measure.repeatEnd)).toBe(false);
    expect(new Set(whole.staves[0].measures.flatMap(measure => measure.notes.map(n => n.id))).size).toBe(12);
  });

  test('a repeat in the middle of a bar, back to a whole first bar: the bar before it is a 3/4 bar of its own', () => {
    const sheet = createNewSheet('Wachet auf');
    sheet.staves = [sheet.staves[0]];
    const dotted = { ...note('G', 4, '2'), dotted: true };
    sheet.staves[0].measures = [
      { id: '1', notes: [note('C', 5, '1')] },
      { id: '2', notes: [dotted], repeatEnd: true },
      { id: '2a', notes: [note('B', 4, '4')] },
      { id: '3', notes: [note('E', 4, '1')] },
    ];
    const whole = withWholeBars(sheet);
    expect(show(whole)).toBe('C5 | G4 | C5 | G4 B4 | E4');
    expect(whole.staves[0].measures.map(measure => measure.timeChange ?? null)).toEqual([null, [3, 4], [4, 4], null, null]);
  });

  test('whole bars and a repeat at a barline are left as they are', () => {
    const sheet = createNewSheet('Whole');
    sheet.staves = [sheet.staves[0]];
    sheet.staves[0].measures = [
      { id: 'a', notes: [note('C', 4, '1')], repeatStart: true },
      { id: 'b', notes: [note('D', 4, '1')], repeatEnd: true },
      { id: 'c', notes: [note('E', 4, '1')] },
    ];
    expect(withWholeBars(sheet)).toBe(sheet);
  });
});
