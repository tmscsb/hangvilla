# Hangvilla

A choir score editor that runs in the browser: write, read and practise SATB scores, and
turn photographed pages, a hum or a recording into clean scores. Installable, works offline, and your scores stay
on your device.

Live: https://hangvilla.pages.dev

```bash
bun install
bun run dev
bun test
```

- For chat assistants (how to write a score Hangvilla opens): https://hangvilla.pages.dev/llms.txt
- Words used in the code: `GLOSSARY.md`
- Reading scores from photos: `docs/reading-a-page.md`, `omr-models/README.md`
- Scores from a hum or a recording: `docs/melody-from-audio.md`

## Licence

AGPL-3.0-or-later, see `LICENSE`. The note reader uses the model of
[homr](https://github.com/liebharc/homr) by Christian Liebhardt (AGPL-3.0).
