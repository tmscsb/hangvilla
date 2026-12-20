# Reading a page of sheet music into Hangvilla

`scripts/read-page.ts` turns a photo or scan of a choir score into a Hangvilla score.
It is built so that a person, or an AI with vision (a small open-source one is enough),
only has to look at the few bars that need it.

## Setup (once)

- [Bun](https://bun.sh) and ImageMagick (`magick`).
- Recommended: [homr](https://github.com/liebharc/homr) (open-source optical music
  recognition, AGPL-3.0), which reads photos very well. Without it, Hangvilla's own
  Auto-detect is used alone (weaker on rhythm).

```bash
uv venv --python 3.12 ~/.local/share/hangvilla-omr/venv
uv pip install --python ~/.local/share/hangvilla-omr/venv/bin/python homr onnxruntime
```

homr downloads its models on the first run. Elsewhere: `--homr PATH` or `HANGVILLA_HOMR=PATH`.

## 1. Read

```bash
bun scripts/read-page.ts photo.jpg --title "87. Magasztaljuk Istenünket" --out page87
```

Options: `--key -5` (flats −, sharps +; homr reads it itself), `--time 3/4`,
`--layout one-per-staff` (default `satb-2`: soprano+alto on the upper staff, tenor+bass on
the lower), `--no-homr`.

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

Change only what is wrong. Every line of a system must keep the same number of bars, and
every bar must add up (4 quarters in 4/4; the first bar may be a pickup: `pickup: 1`).

## 3. Lyrics (optional)

Add one line per voice with the syllables in note order; a syllable followed by more of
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
syllable. The OMR reading already writes homr's ties as `~`, and lists its slurs among the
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
