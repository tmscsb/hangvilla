import { describe, expect, test } from 'bun:test';
import { TEXT_ALPHABET } from './alphabet';
import { decodeLetters, joinPieces, mergeLooks, noteBefore, type ReadLetter } from './text';

const OUTPUTS = TEXT_ALPHABET.length + 2;
/** What the letter reader would answer: per step, letters with how sure it is. */
function answer(steps: Array<Record<string, number>>): Float32Array {
  const out = new Float32Array(steps.length * OUTPUTS);
  steps.forEach((step, at) => {
    for (const [letter, sure] of Object.entries(step)) out[at * OUTPUTS + (letter === ' ' ? OUTPUTS - 1 : TEXT_ALPHABET.indexOf(letter) + 1)] = sure;
  });
  return out;
}
const read = (steps: Array<Record<string, number>>) => decodeLetters(answer(steps), steps.length, OUTPUTS);
const textOf = (letters: ReadLetter[]) => letters.map(letter => letter.text).join('');

describe('decodeLetters', () => {
  test('a letter seen twice in a row is one, with a gap two', () => {
    expect(textOf(read([{ h: 0.9 }, { h: 0.8 }, {}, { ó: 0.9 }]))).toBe('hó');
    expect(textOf(read([{ l: 0.9 }, {}, { l: 0.9 }]))).toBe('ll');
  });

  test('all the Hungarian letters are there', () => {
    for (const letter of 'áéíóöőúüűÁÉÍÓÖŐÚÜŰ') expect(textOf(read([{ [letter]: 0.9 }]))).toBe(letter);
  });

  test('a letter no Hungarian print has stands for the one it looks like', () => {
    expect(textOf(read([{ õ: 0.9 }]))).toBe('ő');
    expect(['ö', 'ő']).toContain(textOf(read([{ ō: 0.9 }])));
    expect(read([{ ō: 0.9 }])[0].sure).toBeLessThan(0.6);
  });
});

describe('mergeLooks', () => {
  test('the surer look decides a letter', () => {
    expect(textOf(mergeLooks(read([{ s: 0.9 }, { ö: 0.5, ő: 0.4 }]), read([{ s: 0.9 }, { ő: 0.9 }])))).toBe('ső');
  });

  test('a blurred ő that looks half ö, half ó is an ő, and not a sure one', () => {
    const [letter] = mergeLooks(read([{ ö: 0.7, ó: 0.2 }]), read([{ ó: 0.6, ö: 0.3 }]));
    expect(letter.text).toBe('ő');
    expect(letter.sure).toBeLessThan(0.65);
  });

  test('a letter only one look saw counts when it was sure', () => {
    expect(textOf(mergeLooks(read([{ a: 0.9 }, {}, { b: 0.9 }]), read([{ a: 0.9 }, { ő: 0.8 }, { b: 0.9 }])))).toBe('aőb');
    expect(textOf(mergeLooks(read([{ a: 0.9 }, {}, { b: 0.9 }]), read([{ a: 0.9 }, { ő: 0.55 }, { b: 0.9 }])))).toBe('ab');
  });
});

describe('joinPieces', () => {
  const piece = (left: number, right: number, y: number, size = 20) => ({ left, right, size, middle: [{ x: left, y }, { x: right, y }] });
  test('print on one height is one line, however far apart; print below is another', () => {
    const lines = joinPieces([piece(10, 100, 50), piece(130, 200, 51), piece(10, 200, 76)], () => 0);
    expect(lines.map(line => line.length).sort()).toEqual([1, 2]);
  });
});

describe('noteBefore', () => {
  /** A note as printed before "=": stem up, head at the foot. */
  function draw(note: { hollow?: boolean; flag?: boolean; dot?: boolean }): number {
    const size = 40, width = 160, height = 160;
    const gray = new Uint8Array(width * height).fill(255);
    const ink = (x: number, y: number) => { gray[Math.round(y) * width + Math.round(x)] = 0; };
    const [headX, headY, stemX] = [70, 96, 78];
    for (let y = -8; y <= 8; y++) for (let x = -10; x <= 10; x++) {
      const far = (x / 10) ** 2 + (y / 7) ** 2;
      if (far <= 1 && !(note.hollow && far < 0.6)) ink(headX + x, headY + y);
    }
    for (let y = 46; y <= headY; y++) for (let x = stemX; x < stemX + 3; x++) ink(x, y);
    if (note.flag) for (let i = 0; i < 22; i++) for (let k = 0; k < 5; k++) ink(stemX + 2 + i * 0.6, 47 + i + k);
    if (note.dot) for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) ink(92 + x, headY + y);
    return noteBefore(gray, width, height, 105, 80, size);
  }

  test('quarter, half, eighth, and with a dot', () => {
    expect(draw({})).toBe(1);
    expect(draw({ hollow: true })).toBe(2);
    expect(draw({ flag: true })).toBe(0.5);
    expect(draw({ dot: true })).toBe(1.5);
    expect(draw({ hollow: true, dot: true })).toBe(3);
  });

  test('nothing there: a quarter', () => {
    expect(noteBefore(new Uint8Array(100 * 100).fill(255), 100, 100, 80, 50, 30)).toBe(1);
  });
});
