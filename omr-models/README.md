# The note reader's models

Hangvilla reads photographed scores with the staff reader of
[homr](https://github.com/liebharc/homr) (Christian Liebhardt, AGPL-3.0): a neural network
in two files, an encoder that looks at a staff and a decoder that writes its symbols.

| file | what | where it comes from |
| --- | --- | --- |
| `encoder-q8.onnx` (17 MB, in this repository) | homr's encoder, weights stored as 8-bit numbers | made with `quantize.py` |
| `decoder.onnx` (47 MB, downloaded) | homr's decoder, unchanged | homr's release `onnx_checkpoints`, fetched by `bun scripts/omr-models.ts` |

`bun scripts/omr-models.ts` (run by Vite before serving or building, see `vite.config.ts`) puts both into
`public/omr/` in pieces of at most 20 MB (the web host's file limit is 25 MB) with
`models.json` listing them. The app downloads the pieces once, on the first reading, and
keeps the models in its own files on the device (`src/lib/omr/models.ts`).

## Licence

The models are homr's work and stay under its licence, AGPL-3.0; `src/lib/omr/tromr.ts` and
`symbols.ts` follow how homr's own code drives them. The app names homr and links to it
where photos are read. AGPL asks that people who use a program over a network can get its
source: keep that in mind when deciding whether this repository is public.
