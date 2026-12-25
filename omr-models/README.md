# The note reader's models

Hangvilla reads photographed scores with the staff reader of
[homr](https://github.com/liebharc/homr) (Christian Liebhardt, AGPL-3.0): a neural network
in two parts, an encoder that looks at a staff and a decoder that writes its symbols.

| file | what | where it comes from |
| --- | --- | --- |
| `encoder-q8.onnx` (17 MB, in this repository) | homr's encoder, weights stored as 8-bit numbers | made with `quantize.py` |
| `decoder.onnx` (47 MB, downloaded) | homr's decoder, unchanged | homr's release `onnx_checkpoints`, fetched by `bun scripts/omr-models.ts` |
| `decoder-loop.onnx` (0.2 MB, in this repository) | how to run that decoder over a whole staff in one call; its weights are the ones in `decoder.onnx`, found by byte position | made with `loop.py` |

`bun scripts/omr-models.ts` (run by Vite before serving or building, see `vite.config.ts`) puts both into
`public/omr/` in pieces of at most 20 MB (the web host's file limit is 25 MB) with
`models.json` listing them. The app downloads the pieces once, on the first reading, and
keeps the models in its own files on the device (`src/lib/omr/models.ts`). `decoder-loop.onnx`
is part of the app itself (`src/lib/omr/omr.worker.ts`), not of that download.

A different `decoder.onnx` needs a new `decoder-loop.onnx`: run `loop.py` again.

## Licence

The models are homr's work and stay under its licence, AGPL-3.0; `src/lib/omr/tromr.ts` and
`symbols.ts` follow how homr's own code drives them. Hangvilla is published under the same
licence (`LICENSE`), its source is public, and the app names homr and links to it where
photos are read.
