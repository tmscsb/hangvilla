import { describe, expect, test } from 'bun:test';
import { DIVISIONS, readStaffSymbols, shiftStaff } from './symbols';
import type { StaffSymbol } from './tromr';

const symbol = (rhythm: string, pitch = '.', extra: Partial<StaffSymbol> = {}): StaffSymbol => ({ rhythm, pitch, lift: '_', slur: '_', position: 'upper', x: 0, y: 0, ...extra });
const chord: StaffSymbol = symbol('chord', '.', { position: '.' });
const same = (x: number, y: number) => ({ x, y });

describe('readStaffSymbols', () => {
  test('clef, key and time are read off the start of the staff', () => {
    const staff = readStaffSymbols([symbol('clef_F4'), symbol('keySignature_-2'), symbol('timeSignature/8'), symbol('note_4', 'B2')], -2, same);
    expect(staff.clef).toBe('bass');
    expect(staff.keySignature).toBe(-2);
    expect(staff.beatUnit).toBe(8);
    expect(staff.measures).toHaveLength(1);
  });

  test('barlines split bars; the line at the start of a staff is not one', () => {
    const staff = readStaffSymbols([
      symbol('barline'), symbol('clef_G2'),
      symbol('note_2', 'C5'), symbol('note_2', 'D5'), symbol('barline'),
      symbol('note_1', 'E5'), symbol('barline'),
    ], 0, same);
    expect(staff.measures.map(measure => measure.events.length)).toEqual([2, 1]);
    expect(staff.measures[0].events.map(event => event.at)).toEqual([0, DIVISIONS * 2]);
  });

  test('two voices on a staff: notes joined by "chord" start together, each voice keeps its own time', () => {
    // Soprano: half, half. Alto under it: four quarters.
    const alto = (pitch: string) => symbol('note_4', pitch, { position: 'upper2' });
    const staff = readStaffSymbols([
      symbol('note_2', 'C5'), chord, alto('E4'), alto('F4'),
      symbol('note_2', 'D5'), chord, alto('G4'), alto('F4'),
    ], 0, same);
    const [bar] = staff.measures;
    expect(bar.events.filter(event => event.voice === 1).map(event => event.at)).toEqual([0, DIVISIONS * 2]);
    expect(bar.events.filter(event => event.voice === 2).map(event => event.at)).toEqual([0, DIVISIONS, DIVISIONS * 2, DIVISIONS * 3]);
  });

  test('the key signature applies unless an accidental is printed', () => {
    const staff = readStaffSymbols([symbol('note_4', 'B4'), symbol('note_4', 'B4', { lift: 'N' }), symbol('note_4', 'F4', { lift: '#' })], -2, same);
    expect(staff.measures[0].events.map(event => event.pitches[0].alter)).toEqual([-1, 0, 1]);
  });

  test('a slur onto the same pitch is a tie; dotted notes are half as long again', () => {
    const staff = readStaffSymbols([symbol('note_4.', 'B3', { slur: 'slurStart' }), symbol('note_4', 'B3'), symbol('rest_8')], 0, same);
    const [first, second, rest] = staff.measures[0].events;
    expect(first.pitches[0].tie).toBe(true);
    expect(first.length).toBe(DIVISIONS * 1.5);
    expect(second.at).toBe(DIVISIONS * 1.5);
    expect(rest.rest).toBe(true);
  });

  test('triplets are written as the nearest plain note and reported', () => {
    const staff = readStaffSymbols([symbol('note_12', 'C5'), symbol('note_12', 'D5'), symbol('note_12', 'E5')], 0, same);
    expect(staff.approximated).toEqual([0, 0, 0]);
    expect(staff.measures[0].events.map(event => event.type)).toEqual(['eighth', 'eighth', 'eighth']);
  });
});

describe('shiftStaff', () => {
  test('a staff read in the wrong clef moves by steps and takes the key again', () => {
    const staff = readStaffSymbols([symbol('note_4', 'G4'), symbol('note_4', 'A4')], -2, same); // meant in bass clef: B2, C3
    shiftStaff(staff.measures, -12, -2);
    expect(staff.measures[0].events.map(event => ({ ...event.pitches[0] }))).toEqual([
      { step: 'B', alter: -1, octave: 2 },
      { step: 'C', alter: 0, octave: 3 },
    ]);
  });
});
