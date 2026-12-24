/** The picture tracer and page text on whole scores, also where key, time signature or tempo changes at a bar. */
import { describe, expect, test } from 'bun:test';
import { setBarChange } from './bar-changes';
import { chordGroups, replaceStaffVoices, setBarSigns, voiceBeats, voiceNotes } from './editor';
import { SONGS } from './fixtures/songs';
import { scoreFromPageLink } from './interchange';
import { barChanges, barSigns, getMeasureCapacity, keyAt, noteToMidiInKey, timeAt, timeSignatureKey, type Measure, type Sheet, type Staff } from './music';
import { detectPage, type PageDetection } from './page-detect';
import { readDetection, staffFirstBars, type PageReading } from './page-read';
import { buildPlaybackTimeline } from './playback-timeline';
import { changesFrom, checkPage, formatPageText, pageTextToSheet, parsePageText, type PageText } from './score-text';
import { decodeSheet } from './sheet-url';
import { barOfMark, createTraceProject, firstBarOfPage, traceProjectToStaffUpdates, traceRowPlaces, tracedExcerpt, type TraceProject, type TraceRow } from './trace-project';
import { rowMarksFromText } from './trace-text';

const songs = Object.entries(SONGS).map(([name, code]) => [name, decodeSheet(code)!] as [string, Sheet]);
const LETTER = { '1': 'w', '2': 'h', '4': 'q', '8': 'e', '16': 's' } as const;

/** Another key from bar index 3 on, another time from 5 on, a third key and a tempo from 7 on. */
function withChanges(sheet: Sheet): Sheet {
  let next = setBarChange(sheet, 'key', 3, sheet.keySignature + 3)!;
  next = setBarChange(next, 'time', 5, sheet.timeSignature?.[1] === 8 ? [3, 8] : [2, 4])!;
  next = setBarChange(next, 'key', 7, sheet.keySignature - 1)!;
  return setBarChange(next, 'tempo', 7, 72)!;
}

/** A bar as printed, in the notation of row text and page text. */
function barText(measure: Measure, ties: boolean): string {
  return chordGroups(voiceNotes(measure, 1)).map(group => {
    const [root] = group;
    const length = `:${LETTER[root.duration]}${root.dotted ? '.' : ''}`;
    if (root.isRest) return `r${length}`;
    return `${group.map(note => `${note.noteName}${note.accidental}${note.octave}`).join('+')}${length}${ties && root.tie ? '~' : ''}`;
  }).join(' ');
}

function pageOf(sheet: Sheet, barsPerSystem = 4): PageText {
  const count = sheet.staves[0].measures.length;
  const changes = changesFrom(sheet);
  return {
    title: sheet.title,
    keySignature: sheet.keySignature,
    timeSignature: sheet.timeSignature,
    ...(sheet.pickup ? { pickup: sheet.pickup } : {}),
    ...(changes.length ? { changes } : {}),
    clefs: Object.fromEntries(sheet.staves.map(staff => [staff.choirVoice, staff.clef])),
    systems: Array.from({ length: Math.ceil(count / barsPerSystem) }, (_, system) => sheet.staves.map(staff => ({
      voice: staff.choirVoice!,
      bars: staff.measures.slice(system * barsPerSystem, (system + 1) * barsPerSystem).map(bar => barText(bar, true)),
    }))),
    lyrics: {},
  };
}

/**
 * The score traced from pictures: `barsPerRow` bars in a row, two systems on a page. A bar
 * line only where counting beats does not find it (after a pickup), or everywhere.
 */
function traced(sheet: Sheet, { barsPerRow = 3, barlines = false } = {}): TraceProject {
  const rowCount = Math.ceil(sheet.staves[0].measures.length / barsPerRow);
  const pages = Array.from({ length: Math.ceil(rowCount / 2) }, (_, index) => ({ id: `page-${index}`, assetId: '', width: 1000, height: 1400, pageNumber: index + 1 }));
  const project = createTraceProject(sheet.id, 'hymn', 'image', pages);
  sheet.staves.forEach((staff, part) => {
    for (let index = 0; index < rowCount; index++) {
      const row: TraceRow = {
        id: `${staff.id}-${index}`, pageId: `page-${index >> 1}`, x: 0.1, y: 0.05 + (index % 2) * 0.45 + part * 0.1, width: 0.8, height: 0.04, tilt: 0,
        choirVoice: staff.choirVoice!, clef: staff.clef, targetStaffId: staff.id,
      };
      const first = index * barsPerRow;
      const text = staff.measures.slice(first, first + barsPerRow)
        .map((bar, at) => `${barText(bar, false)} ${barlines || voiceBeats(bar, 1) < getMeasureCapacity(timeAt(sheet, first + at)) ? '|' : ''}`).join(' ');
      const read = rowMarksFromText(row, text, []);
      if (!read.ok) throw new Error(read.error);
      project.rows.push(row);
      project.marks.push(...read.marks);
    }
  });
  return project;
}

const timeOf = (sheet: Sheet) => (bar: number) => timeAt(sheet, bar);
const written = (sheet: Sheet) => sheet.staves.map(staff => staff.measures.map(bar => barText(bar, false)));
const emptied = (sheet: Sheet): Sheet => ({ ...sheet, staves: sheet.staves.map(staff => ({ ...staff, measures: staff.measures.map(bar => ({ ...bar, notes: [] })) })) });
const untied = (staff: Staff): Staff => ({ ...staff, measures: staff.measures.map(bar => ({ ...bar, notes: bar.notes.map(({ tie: _tie, ...note }) => note) })) });
const changesOf = (sheet: Sheet) => sheet.staves.map(staff => staff.measures.map(barChanges));
const music = (sheet: Sheet, options?: Parameters<typeof buildPlaybackTimeline>[1]) => {
  const { notes, bars } = buildPlaybackTimeline(sheet, options);
  return { notes: notes.map(note => `${note.midi}@${note.beat.toFixed(3)}+${note.beats.toFixed(3)}`), bars: bars.map(bar => [bar.start, timeSignatureKey(bar.time), bar.tempo]) };
};

describe('tracing into a score that changes', () => {
  for (const [name, song] of songs) {
    for (const [kind, sheet] of [['without changes', song], ['with changes', withChanges(song)]] as const) {
      test(`${name} ${kind}: every bar gets its own notes, with and without drawn bar lines`, () => {
        for (const barlines of [true, false]) {
          const updates = traceProjectToStaffUpdates(traced(sheet, { barlines }), timeOf(sheet));
          const result = replaceStaffVoices(emptied(sheet), updates).sheet;
          expect(written(result)).toEqual(written(sheet));
          expect(changesOf(result)).toEqual(changesOf(sheet));
        }
      });

      test(`${name} ${kind}: a row alone sounds like its bars in the score`, () => {
        const places = traceRowPlaces(traced(sheet), timeOf(sheet));
        for (const place of places) {
          const staff = untied(sheet.staves.find(candidate => candidate.id === place.row.targetStaffId)!);
          const row = tracedExcerpt(sheet, staff, place.firstBar, place.measures);
          const whole = { ...sheet, staves: [staff] };
          expect(music(row)).toEqual(music(whole, { startMeasure: place.firstBar, endMeasure: place.firstBar + place.measures.length - 1 }));
        }
      });
    }

    test(`${name}: a note tapped on the picture sounds in the key of its bar`, () => {
      const sheet = withChanges(song);
      const project = traced(sheet);
      const places = traceRowPlaces(project, timeOf(sheet), () => 1, { keepMarkIds: true });
      const keys = new Set<number>();
      for (const staff of sheet.staves) {
        const sounds = places.filter(place => place.row.targetStaffId === staff.id).flatMap(place => place.measures.flatMap(bar => bar.notes)).filter(note => !note.isRest).map(note => {
          const key = keyAt(sheet, barOfMark(places, project.marks.find(mark => mark.id === note.id)!));
          keys.add(key);
          return noteToMidiInKey(note.noteName, note.accidental, note.octave, key);
        });
        expect(sounds).toEqual(staff.measures.flatMap((bar, index) => voiceNotes(bar, 1).filter(note => !note.isRest).map(note => noteToMidiInKey(note.noteName, note.accidental, note.octave, keyAt(sheet, index)))));
      }
      expect(keys.size).toBe(3);
    });

    test(`${name}: one time signature for all bars is the same as asking for each`, () => {
      const project = traced(song);
      const notes = (times: Parameters<typeof traceProjectToStaffUpdates>[1]) => traceProjectToStaffUpdates(project, times).map(update => update.measures.map(bar => barText(bar, false)));
      expect(notes(song.timeSignature)).toEqual(notes(timeOf(song)));
    });
  }

  test('replacing one part, also with more bars than there were, keeps the changes in every staff', () => {
    const sheet = withChanges(songs[0][1]);
    const [soprano, alto] = sheet.staves;
    const extra: Measure = { id: 'extra', notes: soprano.measures[0].notes };
    const { sheet: result } = replaceStaffVoices(sheet, [{ staffId: alto.id, measures: [...soprano.measures.map(({ notes }, index) => ({ id: `new-${index}`, notes })), extra] }]);
    const count = sheet.staves[0].measures.length;
    for (const staff of result.staves) {
      expect(staff.measures).toHaveLength(count + 1);
      expect(staff.measures.slice(0, count).map(barChanges)).toEqual(soprano.measures.map(barChanges));
    }
    expect(written(result)[0].slice(0, count)).toEqual(written(sheet)[0]);
  });

  for (const [name, song] of songs) {
    test(`${name}: replacing one part keeps the repeats, endings and double bars in every staff`, () => {
      let sheet = setBarSigns(song, 1, { repeatStart: true });
      sheet = setBarSigns(sheet, 3, { repeatEnd: true, ending: 1 });
      sheet = setBarSigns(sheet, 4, { ending: 2, doubleBar: true });
      const signs = sheet.staves[0].measures.map(barSigns);
      for (const staff of sheet.staves) {
        const updates = traceProjectToStaffUpdates(traced(sheet), timeOf(sheet)).filter(update => update.staffId === staff.id);
        const result = replaceStaffVoices(sheet, updates).sheet;
        for (const after of result.staves) expect(after.measures.map(barSigns)).toEqual(signs);
        expect(written(result)).toEqual(written(sheet));
      }
    });
  }

  test('a page starts where the longest part of the pages before it ends; an empty row waits there', () => {
    const sheet = withChanges(songs[1][1]);
    const project = traced(sheet);
    project.marks = project.marks.filter(mark => project.rows.find(row => row.id === mark.rowId)!.pageId === 'page-0');
    const places = traceRowPlaces(project, timeOf(sheet));
    expect([0, 1].map(page => firstBarOfPage(project, places, `page-${page}`))).toEqual([0, 6]);
    expect(places.find(place => place.row.pageId === 'page-1')).toMatchObject({ firstBar: 6, measures: [] });
  });
});

describe('Auto-detect on a page that changes', () => {
  /** Quarter notes on one voice's staffs, `counts` per bar and system. */
  function detection(counts: number[][]): PageDetection {
    const staffs = counts.flatMap((_, system) => [0, 1, 2, 3].map(part => ({ left: 100, right: 900, spacing: 10, tops: [{ x: 100, y: 100 + system * 400 + part * 90 }, { x: 900, y: 100 + system * 400 + part * 90 }] })));
    const heads: PageDetection['heads'] = [];
    const barlines: PageDetection['barlines'] = [];
    counts.forEach((bars, system) => {
      for (let staff = system * 4; staff < system * 4 + 4; staff++) {
        let x = 200;
        for (const count of bars) {
          for (let note = 0; note < count; note++, x += 40) heads.push({ staff, x, y: 0, step: 4, hollow: false, duration: '4', dotted: false, stem: 'up', group: heads.length });
          barlines.push({ staff, x });
          x += 40;
        }
      }
    });
    return { width: 1000, height: 1000, staffs, heads, barlines };
  }

  test('bars are counted in the time that holds in them', () => {
    const found = detection([[4, 4], [3, 3, 4]]);
    const options = { timeSignature: [4, 4] as [number, number], layout: 'one-per-staff' as const };
    const badBars = (reading: PageReading) => [...new Set(reading.problems.filter(problem => problem.message.includes('the bar needs')).map(problem => problem.bar))];
    expect(badBars(readDetection(found, options))).toEqual([3, 4]);
    const reading = readDetection(found, { ...options, changes: [{ measure: 2, timeChange: [3, 4] }] });
    expect(badBars(reading)).toEqual([5]);
    expect(staffFirstBars(reading, 'one-per-staff', 8)).toEqual([0, 0, 0, 0, 2, 2, 2, 2]);
  });

  test('each staff skips the signs of its own key', () => {
    const [W, H] = [900, 300];
    const gray = new Uint8Array(W * H).fill(235);
    const ink = (x: number, y: number) => { gray[Math.round(y) * W + Math.round(x)] = 20; };
    for (let line = 0; line < 5; line++) for (let x = 40; x < 860; x++) { ink(x, 100 + line * 16); ink(x, 101 + line * 16); }
    for (const cx of [200, 400]) {
      for (let dy = -7; dy <= 7; dy++) for (let dx = -10; dx <= 10; dx++) if ((dx / 10) ** 2 + (dy / 6.5) ** 2 <= 1) ink(cx + dx, 132 + dy);
      for (let y = 76; y <= 132; y++) { ink(cx + 9, y); ink(cx + 10, y); }
    }
    const heads = (keyAccidentals: number | number[]) => detectPage(gray, W, H, { keyAccidentals }).heads.length;
    expect([heads(0), heads([0]), heads(7), heads([7])]).toEqual([2, 2, 1, 1]);
  });
});

describe('page text that changes', () => {
  const TEXT = `title: Test
key: -1
time: 4/4
pickup: 1
tempo: 90

system 1
bar 2: key 2, time 3/4, tempo 72
S: F4:q | A4:h G4:q F4:q | F4:h. | B4:h.
bar 3: time none
`;

  test('says what is new from a bar on, and is written back under its system', () => {
    const parsed = parsePageText(TEXT);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.page.changes).toEqual([{ measure: 2, keyChange: 2, timeChange: [3, 4], tempoChange: 72 }, { measure: 3, timeChange: null }]);
    expect(checkPage(parsed.page)).toEqual([]);
    const text = formatPageText(parsed.page);
    expect(text).toContain('system 1   (bars 0–3)\nbar 2: key 2, time 3/4, tempo 72\nbar 3: time none\nS: ');
    expect(parsePageText(text)).toEqual(parsed);
    const sheet = pageTextToSheet(parsed.page);
    expect([sheet.tempo, ...[0, 1, 2, 3].map(bar => `${keyAt(sheet, bar)} ${timeSignatureKey(timeAt(sheet, bar))}`)]).toEqual([90, '-1 4/4', '-1 4/4', '2 3/4', '2 none']);
  });

  test('a bar is checked against the time that holds in it', () => {
    const parsed = parsePageText(TEXT.replace('| F4:h. |', '| F4:w |'));
    if (!parsed.ok) throw new Error(parsed.error);
    expect(checkPage(parsed.page).map(problem => `${problem.bar}: ${problem.message}`)).toEqual(['2: 4 beats, the bar needs 3']);
  });

  test('said of the first bar it is what the page opens with', () => {
    const parsed = parsePageText('key: 1\nsystem 1\nS: C5:h. | C5:h.\nbar 1: key: -2, time: 3/4, tempo: 100');
    expect(parsed.ok && parsed.page).toMatchObject({ keySignature: -2, timeSignature: [3, 4], tempo: 100 });
    expect(parsed.ok && parsed.page.changes).toBeUndefined();
  });

  test('says what it cannot understand', () => {
    const error = (line: string) => { const parsed = parsePageText(`system 1\nS: C5:w | C5:w\n${line}`); return parsed.ok ? null : parsed.error; };
    expect(error('bar 9: key 2')).toBe('line 3: there is no bar 9 (the page has bars 1–2)');
    expect(error('bar 0: key 2')).toBe('line 3: there is no bar 0 (the page has bars 1–2)');
    expect(error('bar 2: key 2, time 3/5')).toBe('line 3: "time 3/5" — write e.g. bar 2: key 2, time 3/4, tempo 72');
    expect(error('bar 2: key D major')).toContain('"key D major"');
    expect(error('bar 2:')).toContain('write e.g. bar 2:');
  });

  test('comes in through a link an assistant writes', () => {
    const result = scoreFromPageLink('https://hangvilla.pages.dev/#page=title:%20X;key:%200;time:%204/4;S:%20C5:w%20|%20F5:h.;bar%202:%20key%202,%20time%203/4');
    if (!result?.ok) throw new Error(result?.error ?? 'no link');
    expect(changesOf(result.sheet)).toEqual([[{}, { keyChange: 2, timeChange: [3, 4] }]]);
  });

  for (const [name, song] of songs) {
    test(`${name}: with changes, written and read back it sounds the same`, () => {
      const sheet = withChanges(song);
      const page = pageOf(sheet);
      const parsed = parsePageText(formatPageText(page));
      if (!parsed.ok) throw new Error(parsed.error);
      expect(parsed.page).toEqual(page);
      const back = pageTextToSheet(parsed.page);
      expect(music(back)).toEqual(music(sheet));
      expect(changesOf(back)).toEqual(changesOf(sheet));
      const wrongBeats = checkPage(page).filter(problem => problem.message.includes('the bar needs'));
      expect(wrongBeats).toEqual([]);
    });

    test(`${name}: without changes nothing about them is written`, () => {
      const page = pageOf(song);
      const text = formatPageText(page);
      expect(text).not.toMatch(/^(bar|tempo)\b|bar 9/m);
      const parsed = parsePageText(text);
      expect(parsed).toEqual({ ok: true, page });
      expect(parsed.ok && music(pageTextToSheet(parsed.page))).toEqual(music(song));
    });
  }
});
