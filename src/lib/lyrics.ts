/**
 * Lyrics: which notes of a part take a syllable, held syllables (melismas), words split
 * over notes, verses, and where shared lyrics are printed. Every writer and reader of
 * lyrics (MusicXML, page text, the lyric editor, the two-staff layout) asks here.
 *
 * Lyric strings: a syllable that a word continues after ends in "-" ("Csen-"); verse 1 is
 * `note.lyric`, verse 2… `note.verses` (see noteLyrics / withVerseLyric in music.ts).
 */
import { getMeasureCapacity, measureLength, noteDurationBeats, noteLyrics, timeAt, withVerseLyric, type Measure, type Note, type Sheet, type Staff } from './music';
import { noteVoice, staffHasVoice2, type Voice } from './parts';

export { noteLyrics, withVerseLyric };

/** A lyric's text without the hyphen that says the word goes on. */
export function lyricText(lyric: string | undefined): string {
  return (lyric ?? '').replace(/-+$/, '').trim();
}

/** Whether the word goes on to the next syllable ("Csen-"). */
export function lyricContinues(lyric: string | undefined): boolean {
  return /-$/.test(lyric ?? '');
}

/** The notes of a part (one staff voice), bar after bar: chord roots and rests, no chord members. */
export function partNotes(staff: Staff, voice: Voice, measures: Measure[] = staff.measures): Note[] {
  return measures.flatMap(measure => measure.notes.filter(note => noteVoice(note) === voice && !note.chord));
}

/**
 * The notes that take a syllable: no rests, no chord members, and not a note that a tie
 * continues (the tied-over note sounds on, so it sings the same syllable).
 */
export function syllableNotes(notes: Note[]): Note[] {
  const out: Note[] = [];
  let tied = false;
  for (const note of notes) {
    if (note.chord) continue;
    if (note.isRest) {
      tied = false;
      continue;
    }
    if (!tied) out.push(note);
    tied = !!note.tie;
  }
  return out;
}

/**
 * Lay a verse of words on notes, one syllable per syllable note. "_" holds the syllable
 * before over this note; "‿" joins two words on one note (shown as a space).
 * Changes the notes in place; returns how many syllables did not fit.
 */
export function layWords(notes: Note[], text: string, verse: number): number {
  const syllables = text.split(/\s+/).filter(Boolean);
  let next = 0;
  for (const note of syllableNotes(notes)) {
    if (next >= syllables.length) break;
    const syllable = syllables[next++];
    if (syllable !== '_') Object.assign(note, withVerseLyric(note, verse, syllable.replace(/‿/g, ' ')));
  }
  return Math.max(0, syllables.length - next);
}

/** The words of a part, verse by verse: its syllables in order. */
export function partWords(staff: Staff, voice: Voice = 1): string[] {
  const verses: string[][] = [];
  for (const note of partNotes(staff, voice)) {
    if (note.isRest) continue;
    noteLyrics(note).forEach((lyric, verse) => {
      if (lyric && lyricText(lyric)) (verses[verse] ??= []).push(lyric);
    });
  }
  return verses.map(syllables => syllables.join(' '));
}

/** Whether every staff's upper part sings the same words (and there are words). */
export function everyPartSingsTheSameWords(staves: Staff[]): boolean {
  const words = staves.map(staff => partWords(staff).join('\n'));
  return words[0] !== '' && words.every(text => text === words[0]);
}

/** Whether a staff voice prints its lyrics (see Sheet.sharedLyrics). */
export function lyricsShown(sheet: Pick<Sheet, 'sharedLyrics' | 'staves'>, staffIndex: number, voice: Voice): boolean {
  if (!sheet.sharedLyrics) return true;
  if (voice !== 1) return false;
  return staffIndex === 0 || (sheet.sharedLyrics === 'between-and-below' && staffIndex === sheet.staves.length - 1);
}

/** Where a syllable is printed; `repeated`: the lower part's words under the staff already say it. */
export type LyricPlace = 'above' | 'below' | 'repeated';

/** A stretch of shared words between two passages of different words is printed twice when it is this short (bars). */
const MAX_SHARED_GAP = 2;
/** How far (bars) a passage of different words reaches out to begin and end with the phrase. */
const MAX_PHRASE_REACH = 1;

interface SungSyllable {
  note: Note;
  /** Quarter beats from the start of the score. */
  at: number;
  lyrics: string;
  /** The word goes on to the next syllable. */
  continues: boolean;
  endsPhrase: boolean;
}

/**
 * Where the syllables of a staff with two parts go, by note id. Where the parts sing the
 * same words together these are printed once, below the staff. Where they do not, the upper
 * part's words go above the staff and the lower part's below it, for the whole phrase and
 * never from the middle of a word.
 */
export function lyricPlaces(sheet: Pick<Sheet, 'timeSignature' | 'pickup' | 'staves'>, staff: Staff): Map<string, LyricPlace> {
  const places = new Map<string, LyricPlace>();
  if (!staffHasVoice2(staff)) return places;
  const barStarts: number[] = [];
  staff.measures.reduce((at, _, index) => (barStarts.push(at), at + measureLength(sheet, index)), 0);
  // How far "nearby" reaches: a bar, or a whole note where bars have no fixed length.
  const barAt = (at: number) => getMeasureCapacity(timeAt(sheet, barStarts.filter(start => start <= at + 1e-6).length - 1) ?? [4, 4]);

  const [upper, lower] = ([1, 2] as Voice[]).map(voice => sungSyllables(staff, voice, barStarts));
  if (!upper.sung.length || !lower.sung.length) return places;

  // Every moment a syllable starts, and whether the parts agree there.
  const keyOf = (at: number) => at.toFixed(3);
  const upperAt = new Map(upper.sung.map(syllable => [keyOf(syllable.at), syllable]));
  const lowerAt = new Map(lower.sung.map(syllable => [keyOf(syllable.at), syllable]));
  const moments = [...new Map([...upper.sung, ...lower.sung].map(syllable => [keyOf(syllable.at), syllable.at]))]
    .sort((a, b) => a[1] - b[1])
    .map(([key, at]) => {
      const [high, low] = [upperAt.get(key), lowerAt.get(key)];
      // Words typed under one part only, over notes the other has no words for: they are for both.
      const untyped = (!high && upper.untyped(at)) || (!low && lower.untyped(at));
      return { at, high, low, own: !untyped && high?.lyrics !== low?.lyrics };
    });

  // A short stretch of shared words inside a passage stays with it.
  for (let index = 0, last = -1; index < moments.length; index++) {
    if (!moments[index].own) continue;
    if (last >= 0 && index - last > 1 && moments[index].at - moments[last + 1].at <= MAX_SHARED_GAP * barAt(moments[index].at)) {
      for (let between = last + 1; between < index; between++) moments[between].own = true;
    }
    last = index;
  }

  // Whole phrases, when they begin and end nearby; whole words always.
  const phraseEnds = (index: number) => !!(moments[index].high?.endsPhrase || moments[index].low?.endsPhrase);
  const wordGoesOn = (index: number, part: 'high' | 'low') => {
    while (index >= 0 && !moments[index][part]) index--;
    return index >= 0 && moments[index][part]!.continues;
  };
  const insideWord = (index: number) => wordGoesOn(index - 1, 'high') || wordGoesOn(index - 1, 'low');
  const passages: Array<[first: number, last: number]> = [];
  moments.forEach(({ own }, index) => {
    if (!own) return;
    if (index && moments[index - 1].own) passages[passages.length - 1][1] = index;
    else passages.push([index, index]);
  });
  for (const [first, last] of passages) {
    let from = first;
    while (from > 0 && !phraseEnds(from - 1)) from--;
    if (moments[first].at - moments[from].at > MAX_PHRASE_REACH * barAt(moments[first].at)) from = first;
    while (from > 0 && insideWord(from)) from--;
    let to = last;
    while (to < moments.length - 1 && !phraseEnds(to)) to++;
    if (moments[to].at - moments[last].at > MAX_PHRASE_REACH * barAt(moments[last].at)) to = last;
    while (to < moments.length - 1 && insideWord(to + 1)) to++;
    for (let index = from; index <= to; index++) moments[index].own = true;
  }

  for (const { high, low, own } of moments) {
    if (high) places.set(high.note.id, own ? 'above' : low ? 'repeated' : 'below');
    if (low) places.set(low.note.id, 'below');
  }
  return places;
}

/** The syllables of a part with their time, and whether a moment is in a bar whose notes were left without words. */
function sungSyllables(staff: Staff, voice: Voice, barStarts: number[]): { sung: SungSyllable[]; untyped: (at: number) => boolean } {
  const notes = partNotes(staff, voice);
  const held = new Set(melismas(notes).flatMap(run => run.held.map(note => note.id)));
  const singable = new Set(syllableNotes(notes).map(note => note.id));
  const sung: SungSyllable[] = [];
  const untypedBars = staff.measures.map((measure, index) => {
    let at = barStarts[index];
    let missing = false;
    let typed = false;
    for (const note of partNotes(staff, voice, [measure])) {
      const lyrics = noteLyrics(note).map(text => text ?? '');
      if (!note.isRest && lyrics.some(Boolean)) {
        typed = true;
        sung.push({
          note,
          at,
          lyrics: lyrics.join('|'),
          continues: lyrics.some(lyricContinues),
          endsPhrase: lyrics.some(text => /[.,;:!?…]["”»’)]*$/.test(text)),
        });
      } else if (singable.has(note.id) && !held.has(note.id)) {
        missing = true;
      }
      at += noteDurationBeats(note);
    }
    return missing && !typed;
  });
  return { sung, untyped: at => untypedBars[barStarts.filter(start => start <= at + 1e-6).length - 1] ?? false };
}

/**
 * The next (or previous) note of the same part that takes a syllable, for stepping
 * through the words while typing them.
 */
export function nextSyllableNote(sheet: Sheet, noteId: string, direction: 1 | -1 = 1): string | null {
  for (const staff of sheet.staves) {
    for (const voice of [1, 2] as Voice[]) {
      const notes = partNotes(staff, voice);
      const index = notes.findIndex(note => note.id === noteId);
      if (index < 0) continue;
      const singable = new Set(syllableNotes(notes).map(note => note.id));
      for (let at = index + direction; at >= 0 && at < notes.length; at += direction) {
        if (singable.has(notes[at].id)) return notes[at].id;
      }
      return null;
    }
  }
  return null;
}

/** Longest run of notes drawn under one slur; a longer run is lyrics that stop, not a held syllable. */
const MAX_MELISMA_NOTES = 8;

const sameKey = (a: Note, b: Note) => a.noteName === b.noteName && a.octave === b.octave && a.accidental === b.accidental;

/** Notes without words that strike a pitch again are sung on their own ("bam, (la la la)"), not held: a held syllable moves on. */
function strikesAgain(start: Note, held: Note[]): boolean {
  return held.length >= 3 && held.some((note, index) => {
    const before = index ? held[index - 1] : start;
    return !before.tie && sameKey(before, note);
  });
}

/**
 * Held syllables (melismas) of a part: a sung syllable followed by notes without one, up
 * to the next syllable or rest. A run that is only a tie is not one (the tie shows it).
 */
export function melismas(notes: Note[]): Array<{ start: Note; held: Note[] }> {
  const runs: Array<{ start: Note; held: Note[] }> = [];
  let start: Note | undefined;
  let held: Note[] = [];
  let onlyTies = true;
  const close = () => {
    if (start && held.length && !onlyTies && held.length < MAX_MELISMA_NOTES && !strikesAgain(start, held)) runs.push({ start, held });
    start = undefined;
    held = [];
    onlyTies = true;
  };
  let previous: Note | undefined;
  for (const note of notes) {
    if (note.chord) continue;
    if (note.isRest) {
      close();
    } else if (noteLyrics(note).some(Boolean)) {
      close();
      start = note;
    } else if (start) {
      if (!previous?.tie) onlyTies = false;
      held.push(note);
    }
    previous = note;
  }
  close();
  return runs;
}

/**
 * Every held syllable of the score as a slur from its sung note to the last held note.
 * Parts whose lyrics are not printed (shared lyrics) keep their slurs: the notes are
 * still held, and the printed words belong to them too.
 */
export function melismaSlurs(sheet: Sheet): Map<string, 'start' | 'stop'> {
  const slurs = new Map<string, 'start' | 'stop'>();
  for (const staff of sheet.staves) {
    for (const voice of [1, 2] as Voice[]) {
      for (const run of melismas(partNotes(staff, voice))) {
        slurs.set(run.start.id, 'start');
        slurs.set(run.held[run.held.length - 1].id, 'stop');
      }
    }
  }
  return slurs;
}

// ─────────────────────────────────────────────── a verse as plain text

/**
 * A verse as people write it, split into one entry per note: "Csen_-des éj," →
 * ["Csen-", "_", "des", "éj,"]. A hyphen joins syllables of a word (also "Csen - des"),
 * "_" right after a syllable holds it over one more note each ("Csen_-des", "éj,__"),
 * a lone "_" is a note without a syllable, and "‿" (or "+") puts two words on one note.
 */
export function verseSyllables(text: string): string[] {
  return verseTokens(text).map(token => token.syllable);
}

/** The syllables of a verse with where each is written in the text ([start, end) characters). */
export function verseTokens(text: string): Array<{ syllable: string; start: number; end: number }> {
  const out: Array<{ syllable: string; start: number; end: number }> = [];
  const joinHyphen = () => {
    // A lone hyphen joins the syllable before (not a hold) to the next.
    for (let index = out.length - 1; index >= 0; index--) {
      if (out[index].syllable === '_') continue;
      if (!out[index].syllable.endsWith('-')) out[index].syllable += '-';
      return;
    }
  };
  const source = text.replace(/\+/g, '‿');
  for (const found of source.matchAll(/\S+/g)) {
    const word = found[0];
    if (/^-+$/.test(word)) {
      joinHyphen();
      continue;
    }
    let at = found.index!;
    for (const piece of word.split(/(?<=-)(?!-)/)) {
      const [, body, holds, hyphens] = /^(.*?)(_*)(-*)$/.exec(piece)!;
      if (body) out.push({ syllable: hyphens ? `${body}-` : body, start: at, end: at + body.length });
      else if (hyphens) joinHyphen();
      for (let index = 0; index < holds.length; index++) {
        const holdAt = at + body.length + index;
        out.push({ syllable: '_', start: holdAt, end: holdAt + 1 });
      }
      at += piece.length;
    }
  }
  return out;
}

/** The syllable notes of a part with the syllable each sings in `verse` ('' = none). */
export function verseOnNotes(staff: Staff, voice: Voice, verse: number): Array<{ note: Note; syllable: string }> {
  return syllableNotes(partNotes(staff, voice)).map(note => ({ note, syllable: noteLyrics(note)[verse - 1] ?? '' }));
}

/**
 * A part's verse as plain text, the way verseSyllables reads it: "Csen_-des éj,
 * szent-sé-ges éj!". A held note is a "_" glued to its syllable, so it stays with the
 * word when the words around it are edited; notes before the first syllable are a lone
 * "_"; silent notes at the end are left out.
 */
export function verseText(staff: Staff, voice: Voice, verse: number): string {
  const entries = verseOnNotes(staff, voice, verse);
  let last = entries.length - 1;
  while (last >= 0 && !entries[last].syllable) last--;
  const tokens: Array<{ text: string; holds: number }> = [];
  for (let index = 0; index <= last; index++) {
    const syllable = entries[index].syllable.replace(/\u00a0/g, '‿');
    if (syllable) tokens.push({ text: syllable, holds: 0 });
    else if (tokens.length && tokens[tokens.length - 1].text) tokens[tokens.length - 1].holds += 1;
    else tokens.push({ text: '', holds: 1 });
  }
  let text = '';
  for (const token of tokens) {
    const hyphen = token.text.endsWith('-');
    const written = `${token.text.replace(/-+$/, '')}${'_'.repeat(token.holds)}${hyphen ? '-' : ''}`;
    text += (text && !text.endsWith('-') ? ' ' : '') + written;
  }
  return text;
}

/**
 * Set a part's verse from plain text: one syllable per syllable note in order, clearing
 * the verse on the notes after the last syllable. Returns the new score and how many
 * syllables found no note.
 */
export function setPartVerse(sheet: Sheet, staffId: string, voice: Voice, verse: number, text: string): { sheet: Sheet; extra: number } {
  const staff = sheet.staves.find(candidate => candidate.id === staffId);
  if (!staff) return { sheet, extra: 0 };
  const syllables = verseSyllables(text);
  const notes = syllableNotes(partNotes(staff, voice));
  const values = new Map<string, string>();
  notes.forEach((note, index) => {
    const syllable = syllables[index];
    values.set(note.id, !syllable || syllable === '_' ? '' : syllable.replace(/‿/g, ' '));
  });
  let changed = false;
  const staves = sheet.staves.map(candidate => candidate !== staff ? candidate : {
    ...candidate,
    measures: candidate.measures.map(measure => {
      if (!measure.notes.some(note => values.has(note.id))) return measure;
      return {
        ...measure,
        notes: measure.notes.map(note => {
          const value = values.get(note.id);
          const current = noteLyrics(note)[verse - 1] ?? '';
          if (value === undefined || current.replace(/‿/g, '\u00a0') === value) return note;
          changed = true;
          return withVerseLyric(note, verse, value);
        }),
      };
    }),
  });
  return { sheet: changed ? { ...sheet, staves } : sheet, extra: Math.max(0, syllables.length - notes.length) };
}
