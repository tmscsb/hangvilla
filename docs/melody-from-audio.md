# A score from a hum or a recording

"New score from a hum or a recording" finds the tune in what was hummed, whistled, sung or chosen
as a file, on the device, and opens it as one soprano staff. Code: `src/lib/melody`,
`src/lib/components/MelodyModal.svelte`.

## The package

The listening is the package `melody-from-audio`, kept as one packed file in `vendor/`, because the
repository it comes from is private and a build server cannot read it. Its README, in
`node_modules/melody-from-audio`, shows its interface.

A new version: in the package's folder `bun pm pack --destination <hangvilla>/vendor` (with its
`version` raised), here `bun add ./vendor/melody-from-audio-<version>.tgz`, then delete the old file.

## Downloads

Nothing is downloaded before the user has seen the names, sizes and sources and tapped Download:
about 205 MB, or 235 MB in a browser with WebGPU, and 15 MB on a phone without it (the lighter way).
Taking an accompaniment away needs about 180 MB more, or 40 MB the lighter way. The files come from GitHub, Hugging Face and jsDelivr, and the engine from
Hangvilla's own `/assets/`.

- They are kept in the browser cache `melody-from-audio`, not by the service worker: `pwa/sw.js`
  leaves that cache alone and lets the engine pass, or a second copy would stay after the user
  deletes them (`src/lib/sw.test.ts`).
- Those sites answer with CORS headers, so they work under `Cross-Origin-Embedder-Policy: credentialless`.
- The dialog lists what is kept and deletes it.

## The microphone

It has an audio context of its own (`mic-sound.ts`): an iPhone that opens the microphone
may change or interrupt the one that asked, and playback (`src/lib/audio-context.ts`) keeps its own.

## Limits

- The lighter way, on a phone without WebGPU, does not hear the beats but guesses them from the notes:
  an upbeat has to be chosen in the dialog.
- The time is 4/4, 3/4 or 2/4. A tune in 6/8 comes in as one of these; change it in the score settings.
- Triplets are written as eighths or sixteenths.

## Whose it is

The package is the owner's own code, under the AGPL-3.0-or-later like Hangvilla (its `LICENSE` is in the
packed file). What it contains, runs and loads is others': the dialog links to their notices.
