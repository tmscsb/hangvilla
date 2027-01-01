# Reading a page of sheet music into Hangvilla

## In the app

☰ → **From a photo** (or share a photo or PDF to Hangvilla from another app). Take or choose
one picture per page, press **Read**. The notes are read on the device itself; the first
time, the note reader is downloaded (about 70 MB, once), after that it works offline.

The score opens with the photo of the bar you are in above it. Bars the reader was unsure
about are listed (**Compare**): look, fix with the usual keys, press **Compared**.

The printed words come in too, each syllable on its note, verse by verse, and so do a
metronome mark (♩ = 56), the title and the composer. A word that was hard to read, or that
found no note, is listed with the bars to compare. What is not read: dynamics and other
marks, and a word like "Andante" without a number.

How it works: `src/lib/omr/reader.ts` (notes), `text.ts` (print) and `words.ts` (which print is
whose words) in the same folder. The models: `omr-models/README.md`.

## With a chat assistant (ChatGPT, Claude, Gemini… in the browser)

Give the assistant the photo and the instructions: either the address
https://hangvilla.pages.dev/llms.txt, or, for one that cannot open web pages, the text
itself (in the app: From a photo → *Copy the instructions for it*). It reads the photo,
writes the score as page text and answers with a link (`…/#page=…`) that opens the score in
Hangvilla. The instructions are `src/lib/assistant-guide.ts`.

## From the command line

`scripts/read-page.ts` does the same for one photo and writes the result as text, built so
that a person, or an AI with vision (a small open-source one is enough), only has to look
at the few bars that need it.

Setup (once): [Bun](https://bun.sh) and ImageMagick (`magick`). The note reader's models
are fetched on the first run (`bun scripts/omr-models.ts`).

## 1. Read

```bash
bun scripts/read-page.ts photo.jpg --title "87. Magasztaljuk Istenünket" --out page87
```

Options: `--key -5` (flats −, sharps +; read from the page when left out), `--time 3/4`,
`--layout one-per-staff` (default: as the page looks; `satb-2` is soprano+alto on the upper
staff, tenor+bass on the lower; `sa-t-b`, `s-a-tb` and `s-a-b` are three staffs; `melody` is one voice, every staff going on where the one above
ended), `--no-reader` (Hangvilla's own Auto-detect alone, weaker
on rhythm).

It writes into the folder:

| file | what |
| --- | --- |
| `page.txt` | every voice as note text, system by system, bar by bar; at the end, the bars to check |
| `bar-N.png` | a small picture of each bar to check |
| `score.json` | the score, for Hangvilla's Import (☰ → Import) |
| `link.txt` | a link that opens the score in Hangvilla |

## 2. Check only the listed bars

For each `# bar N …` line at the end of `page.txt`, open `bar-N.png` and compare it with
bar N in `page.txt` (systems are labelled with their bar numbers). Red boxes are the note
heads Auto-detect saw; they help, they are not the answer.

Note text: `A4:q` = A4 quarter; lengths `:w :h :q :e :s`, `.` dotted; `r:q` rest;
`C4+E4` chord; `|` between bars. Write notes **as printed**: the key signature applies, so
in D♭ major `B4` means B♭; write `Bn4` only for a printed natural, `F#4` for a printed sharp.
The one exception: a tenor in a treble clef with a small 8 is written as it sounds, an octave
below how it looks (`clefs: T=treble8`, and the note on the middle line is `B3`).

Change only what is wrong. Every line of a system must keep the same number of bars, and
every bar must add up (4 quarters in 4/4; the first bar may be a pickup: `pickup: 1`).

When the key, the time signature or the tempo changes inside the piece, say so in a line of
its own under the `system` line, with the bar's printed number (counted from 1, or from 0
with a pickup), and only what is new:

```
system 3   (bars 9–12)
bar 9: key 2, time 3/4, tempo 72
S: F4:q G4:q A4:q | …
```

It holds until the next such line. From bar 9 on, `F4` is now F♯ and a bar needs 3 quarters.
`time none` means no time signature from there on. What the piece opens with stays in the
header (`key:`, `time:`, and `tempo:`, which may be left out). The note reader does not see
such changes: add the line yourself, and correct the notes it read with the old key.

## 3. Lyrics

The reader fills these lines in; correct them, or write them where they are missing. One
line per voice with the syllables in note order; a syllable followed by more of
its word ends with `-`, and `_` stands for a note that holds the syllable before (a slur):

```
lyrics S: Ma- gasz- tal- juk Is- te- nün- ket nagy buz- gón ez é- jen,
```

Voices singing the same words still each need their line. Further verses go in
`lyrics S 2: …`, `lyrics S 3: …`; `Úr‿s` puts two words on one note.

A syllable is held over several notes where the print slurs or beams them under one
syllable (often the first beamed pair of a bar, as in "Csen-" of *Csendes éj*): write `_`
for each extra note, and the score draws the slur. A tie is part of the notes, not the
lyrics: write `~` after the first note (`B3:q.~ B3:q`), and the tied note takes no
syllable. The note reader already writes ties as `~`, and lists the slurs it saw among the
bars to check.

## 4. Apply

```bash
bun scripts/read-page.ts apply page87/page.txt
```

It checks every bar again and rewrites `score.json` and `link.txt`. Repeat 2–4 until it
says every bar adds up, then open the link (or import `score.json`) and listen.

## Notes for AI agents

- Do not re-read the whole page. Look only at the listed `bar-N.png` pictures, and at one
  picture of the lyric lines if you add lyrics. Answer each bar with corrected note text,
  or leave it as it is.
- The command does the counting; trust its "adds up" checks over your own arithmetic.
- In the browser instead (the tracer, "Type in from a picture"): `hangvillaTracer.autoDetect()`
  places everything and returns `checkBars`; fix those with `hangvillaTracer.setNotes(rowId, text)`.
  `hangvillaTracer.help()` explains the rest.
- The tracer reads each row with the key and time of the bars it lands on in the score (the
  rows of a voice follow one another from bar 1 on). If the piece changes key or time, set
  that in the editor first (select the bar, open Marks), then trace or detect.
