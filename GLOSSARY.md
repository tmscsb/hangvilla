# Glossary

Domain terms used in the code and in design discussions.

**Score** (`Sheet`): a piece of music: title, key, time signature, tempo and its staves. All staves always have the same number of measures, so bar N lines up across the score.

**Staff**: one five-line staff. It carries one part, or two when two staves were merged (e.g. S+A).

**Part**: one notation voice of one staff, sung by (at most) one choir role (soprano, alto, tenor, bass). `parts.ts` answers every "which role / clef / label is this staff voice?" question.
- *Drawn clef*: the clef a staff is engraved in; both parts of a merged staff are drawn in it.
- *Home clef*: the clef a part would have on its own staff (used for its reference pitch and when splitting).

**Voice**: notation voice 1 (stems up) or 2 (stems down) on a staff.

**Chord group**: the notes of one voice that start together (a root note followed by its chord members).

**Note entry** (`entry.ts`): the MuseScore-style editing session: cursor, selection, palette and the entry commands.
- *Insertion point*: where the next note goes: right after the last entered note, or at the end of the cursor's measure. The drawn caret uses the same rule.
- *Palette*: duration, dot, triplet and chord mode for the next note.
- *Audition*: sounding the pitch the user just entered or selected.

**Selection** (`selection.ts`): one note, a *run* (neighbouring notes of one part, over bar
lines too) or a *bar block* (bars × staves). *Select more* (`AppState.selecting`) makes a tap
stretch it, the way Shift+click does. Commands act on all of it; `selectedParts` gives it
part by part.

**Expression** (`expression.ts`): what is written on a note besides its pitch, length and
words to sing. Kept on the root of a chord group.
- *Mark*: staccato, tenuto, accent, fermata, breath.
- *Dynamic* and *hairpin* (crescendo, diminuendo). They are heard in playback; a fermata, a
  breath and words such as "rit." or "D.C. al Fine" are only printed.
- *Span*: a slur or a hairpin, from the note it starts on to the note it stops on.
- *Words* (`text`): free text above the staff. Not lyrics.

**Bar signs** (`barSigns`): repeat signs, *ending* (1st, 2nd …: played on that pass only) and
double bar. The same in every staff.

**Bar change** (`BarChanges`, `bar-changes.ts`): another key signature, time signature or tempo
from a bar on, until the next change of the same kind. Stored on that bar, the same in every
staff; never on bar 1, where the score's own fields say what it *opens* with. What holds in
bar N: `keyAt`, `timeAt`, `tempoAt`.
- A change that says what already holds is kept but not printed.
- A new time signature *divides the bars again*, all parts together: a note over a new bar line
  becomes two tied ones. Repeats, endings and other changes stay at their music.
- Notes that move to a bar in another key (pushed on, pasted) keep their sound.

**Transpose**: the whole score moves together with its key signature, and every later key with
it. Changing only the key signature leaves the notes as written, and the new signs apply to them.

**Engraving** (`engraving.ts`): drawing a score with OSMD, in one of three profiles (page, screen, preview), and reading the drawing back as a **layout** (measure and note boxes) for hit-testing.

**Page layout** (`page-layout.ts`, `Sheet.page`): how a score sits on paper: paper, margins, size, text size, gaps. Kept with the score. The screen, the PDF and print engrave the same page (`drawPage`).
- *Zoom* only magnifies the page on screen and never changes what is printed.
- *Fill screen* (`AppState.scoreView` = `flow`): lines as wide as the screen instead of paper; not how it prints.

**Library** (`library-storage.ts`): every score of this device. A score's file goes away only when
the user deletes that score.
- *Copy of the app*: Hangvilla open more than once (the installed app and a browser tab) on the same
  library. Each *catches up* (`refresh`) when it comes to the front.
- *Journal*: the scores a copy has not written to their files yet, kept in browser storage.
- *Recently deleted*: deleted scores, kept for 30 days.
- *Song folder* (`score-folder.ts`, `folder.svelte.ts`): a folder of the device the user chose, where
  every score is also written as a file. It survives clearing the browser's data; choosing it again
  brings the scores back. Chrome and Edge only.
- *Backup* (`backup.ts`): all scores in one file. Opening it adds what is missing and replaces nothing.

**Share link** (`sheet-url.ts`): an address that carries the whole score. *Short link*
(`short-link.ts`): an address at TinyURL that leads to it.

**Undo** belongs to one score. It never adds, removes or switches scores.

**Gesture**: a continuous user action (e.g. dragging a note) that counts as one undo step.

**Trace project** (`trace-project.ts`, `trace-session.ts`): the photographed pages, staff rows and note marks the user draws when copying music from a picture. Applying it replaces parts of the score; bar changes stay.
- *Row place* (`traceRowPlaces`): the bars a row *lands on*. The rows of a part follow one
  another from bar 1 on, and each is read, played and divided with the key and time of its bars.

**Row text** (`trace-text.ts`): a traced row's notes written as plain text (`G4:q A4:e | C5:h r:q`), as printed on the page. Typing it replaces the row's marks; it is how an AI assistant traces without pixel-exact taps (also via `window.hangvillaTracer`).

**Interchange** (`interchange.ts`): every way a score comes in (saved JSON, MusicXML, share links) ending in a normalised score.

**Practice focus**: the part (or staff) a playback concentrates on; the others are muted, softened or left at full volume.

**Page text**: a whole page of a choir score as short text, one line per voice per
system, bars separated by `|` (`S: A4:q | A4:q. B4:e …`), plus optional `lyrics S: …`
lines. A bar change is a line of its own: `bar 9: key 2, time 3/4, tempo 72`, with the bar
number as printed. What `scripts/read-page.ts` writes and reads back (`score-text.ts`); notes are
written as printed, the key signature applies. See docs/reading-a-page.md.

**Harmonise** (`harmonize.ts`, `harmonize-ai.ts`): writing alto, tenor and bass under the
soprano. Two ways: by the rules of four-part writing, on the device (hymn-book style: every
voice sings every syllable; under each one a chord of its own or the chord before carried on,
the cheapest path through them, phrases free to move to a neighbouring key; *another version*
is a seeded variation; *ornamented* adds suspensions and passing notes), or by an AI
assistant: the request carries the soprano as page text, the pasted answer's A, T and B lines
are checked bar by bar and go in. They go into the score (one undo step, replacing any lower
parts) or, to compare, on a copy, "<title> (harmonised)", which the dialog switches to and from.

**Pickup bar**: a shorter first bar (upbeat), `Sheet.pickup` in quarter beats. Drawn
as bar 0, played straight into bar 1.

**No time** (`Sheet.timeSignature` is `null`, or a bar change to it): a score or a stretch of it printed without a time signature.
Each bar is as long as its longest voice (`measureLength`) and holds any number of notes;
the bar line command (`|`) ends it. There is no pickup: any bar may be short.

**Library** (`library-storage.ts`): all the scores on this device, one file per score in
the app's own files (OPFS), saved by themselves as you work.

**Read / Edit mode** (`AppState.mode`): Read shows and plays a score and changes nothing;
Edit adds the note keys, undo and everything that changes it.

**Note reader** (`src/lib/omr`): reads the notes off a photographed page on the device
itself, with homr's model (`omr-models/README.md`). Its result per page is **page
symbols**; they become a score in a chosen layout, key and time without reading again.

**Melody listener** (`src/lib/melody`, the package `melody-from-audio`): finds the tune in a hum, a
whistle, singing or a recording, on the device itself; nobody says which of these it is. The package
hears notes in seconds, a tempo, a time and the beats; `score-from-melody.ts` writes them as one
soprano staff, on eighths or sixteenths, in the octave where sopranos sing. What the user corrects
(key, time, upbeat, beat) is written again from the same notes without listening again.
- *Session* (`session.svelte.ts`): one visit to the dialog: the hum or file, the question before a
  download, the waiting, what was heard. A hum is kept until another hum or a file
  replaces it, or the dialog closes.

**Reading check** (`reading-check.svelte.ts`): for a score read from photos, where each
bar is on the photos and what the reader was unsure about there. The **Compare** strip
shows the photo of the bar the cursor is in.
