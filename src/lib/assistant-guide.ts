/**
 * What a chat assistant needs to know about Hangvilla. Imports nothing: the build reads it
 * too, to publish it as /llms.txt (vite.config.ts).
 */

/** Where the published app lives: links written by assistants point here. */
export const APP_ADDRESS = 'https://hangvilla.pages.dev';

/**
 * Everything a chat assistant (ChatGPT, Claude, Gemini… in the browser) needs to turn a
 * photo of a choir score into a Hangvilla score by itself. Served as /llms.txt, and copied
 * from the app ("New score from a photo") for assistants that cannot open web pages.
 */
export const AI_PAGE_GUIDE = `# Hangvilla: writing a choir score from a photo

Hangvilla (${APP_ADDRESS}) is a free choir score editor that runs in the browser.
You, the assistant, can turn a photo or scan of a choir score into a Hangvilla score:
read the photo, write the music as "page text" (below), and give the user a link that
opens it in Hangvilla. The user needs nothing installed.

## Page text

A header, then the music system by system (a system = the staves that sound together,
one line of the page), then optional lyrics:

title: 87. Magasztaljuk Istenünket
key: -5
time: 4/4
staves: 2

system 1
S: C5:q. C5:e D5:q D5:q | E5:h. A4:e. A4:s
A: E4:q. A4:e G4:q G4:q | A4:h. G4:e. G4:s
T: A3:q. C4:e B3:q B3:q | C4:h. r:q
B: E3:q. E3:e E3:q E3:q | A3:h. r:q

lyrics S: Ma- gasz- tal- juk Is- te- nün- ket

- key: number of sharps (positive) or flats (negative) in the key signature. time: as printed, or
  "time: none" when the page prints no time signature (bars may then differ in length).
- pickup: 1 (only when the piece starts with a short upbeat bar: its length in quarter notes).
- bar 9: key 2, time 3/4 (only when the key or time signature changes inside the piece: a line
  of its own under the "system" line, saying what is new from bar 9 on; key and time are written as in the
  header). Bars are counted from 1, or from 0 when there is a pickup. Notes from that bar on
  follow the new key signature, and its bars add up to the new time.
- tempo: 90 (only when the page prints one: quarter notes a minute; a later change goes in the
  bar line too: "bar 9: tempo 72").
- staves: 2 when the page prints soprano+alto on the upper staff and tenor+bass on the
  lower one (hymn books); leave it out when every voice has its own staff.
- One line per voice per system: S, A, T, B. Bars are separated by "|". Every line of a
  system has the same number of bars.
- A note: letter, octave, ":" and length. C4 is middle C. Lengths: w whole, h half,
  q quarter, e eighth, s sixteenth; "." after the length for a dotted note (C5:q.).
- Write notes AS PRINTED. The key signature applies by itself: in a key with B flat, write
  B4, not Bb4. Write an accidental only where one is printed next to the note:
  F#4 (sharp), Bb4 (flat), Bn4 (natural).
- A tenor in a treble clef (often with a small 8 under it) sounds an octave lower than it
  looks: write it as it sounds (the middle line is B3) and add "clefs: T=treble8" to the header.
- r:q is a rest. C4+E4:h is a chord in one voice. "~" after a note ties it to the next
  note of the same pitch (B3:q.~ B3:q).
- Lyrics (optional), one line per voice that has words under it: "lyrics S: …", syllables
  in note order, "-" after a syllable when the word goes on, "_" for a note that holds
  the syllable before it (under a slur). Second verse: "lyrics S 2: …".
  When all voices sing the same words, "lyrics S: …" alone is enough.

## How to read the photo well

1. Find the key signature, the time signature and the number of systems first.
2. On a two-staff hymn page: upper staff, stems up = soprano, stems down = alto; lower
   staff (bass clef), stems up = tenor, stems down = bass. One note head with two stems,
   or a single stem where both voices have the same rhythm and pitch, belongs to both.
3. Go one system at a time, one bar at a time, one voice at a time. Read the pitch from
   the line or space the note head sits on, not from what the harmony suggests.
4. Count every bar: its lengths must add up to the time signature (4 quarters in 4/4,
   6 eighths in 6/8; with "time: none", all voices must agree). The first bar may be a short upbeat (then give "pickup:"), and the
   last bar is then short by the same amount. A bar that does not add up is misread: look
   again before going on.
5. All voices of a system must have the same number of bars.
6. If part of the photo is unreadable, say which bars you are unsure about instead of
   guessing silently. The user can compare them in Hangvilla.

## Giving the result to the user

Always give both:

1. The page text in a code block. (In Hangvilla: menu, "From a file", paste it.)
2. A link that opens it directly: ${APP_ADDRESS}/#page= followed by the page text with
   every line break written as ";" and every space as "%20", and other characters
   percent-encoded where a link needs it (a sharp sign "#" as "%23", a semicolon inside
   lyrics as "%3B"). Example:

   ${APP_ADDRESS}/#page=title:%20Example;key:%20-1;time:%204/4;staves:%202;S:%20C5:q%20C5:q%20D5:h%20|%20C5:w;A:%20A4:q%20A4:q%20B4:h%20|%20A4:w;T:%20F4:q%20F4:q%20F4:h%20|%20F4:w;B:%20F3:q%20F3:q%20B2:h%20|%20F3:w

   Write it as a clickable link, e.g. [Open in Hangvilla](…).

Hangvilla opens the score for editing, playback and printing, and saves it on the user's
device. Hangvilla can also read photos by itself, on the device ("New score from a photo"),
and shows each bar next to its photo for checking; suggest that when a page is too dense
for you to read reliably.
`;
