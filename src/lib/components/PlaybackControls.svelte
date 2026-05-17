<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { playMidi } from '$lib/audio';
  import { noteToMidi, durationToBeats } from '$lib/music';

  let stopRef = $state<(() => void) | null>(null);

  async function toggle() {
    if (app.isPlaying) {
      stopRef?.();
      stopRef = null;
      app.isPlaying = false;
      app.playingNoteId = null;
      return;
    }

    const sheet = app.currentSheet;
    const secPerBeat = 60 / sheet.tempo;
    const staff = sheet.staves[0];
    if (!staff) return;

    const notes = staff.measures.flatMap(m =>
      m.notes.map(n => ({ note: n, measureId: m.id }))
    );
    if (!notes.length) return;

    app.isPlaying = true;
    let stopped = false;
    stopRef = () => { stopped = true; };

    for (const { note } of notes) {
      if (stopped) break;
      app.playingNoteId = note.id;
      const beats = durationToBeats(note.duration, note.dotted);
      const dur = beats * secPerBeat;
      if (!note.isRest) {
        playMidi(noteToMidi(note.noteName, note.accidental, note.octave), dur * 0.9);
      }
      await new Promise<void>(res => {
        const t = setTimeout(res, dur * 1000);
        const prev = stopRef;
        stopRef = () => { clearTimeout(t); res(); prev?.(); };
      });
    }

    app.isPlaying = false;
    app.playingNoteId = null;
    stopRef = null;
  }

  const sheet = $derived(app.currentSheet);

  function keyLabel(ks: number): string {
    if (ks === 0) return 'C';
    const s = ['C','G','D','A','E','B','F♯','C♯'];
    const f = ['C','F','B♭','E♭','A♭','D♭','G♭','C♭'];
    return ks > 0 ? s[ks] : f[-ks];
  }
</script>

<div class="playbar">
  <button
    class="play-btn"
    class:playing={app.isPlaying}
    onclick={toggle}
    title={app.isPlaying ? 'Stop' : 'Play'}
  >
    {#if app.isPlaying}
      <svg width="12" height="12" viewBox="0 0 12 12"><rect x="1" y="1" width="10" height="10" fill="currentColor" rx="1.5"/></svg>
      <span>Stop</span>
    {:else}
      <svg width="12" height="14" viewBox="0 0 12 14"><path d="M0 0.5 L12 7 L0 13.5 Z" fill="currentColor"/></svg>
      <span>Play</span>
    {/if}
  </button>

  <div class="info-pill">
    <span class="mono">{sheet?.tempo} bpm</span>
  </div>

  <div class="info-pill serif-pill">
    {sheet?.timeSignature[0]}/{sheet?.timeSignature[1]}
    <span class="dot-sep">·</span>
    {keyLabel(sheet?.keySignature ?? 0)} maj
  </div>

  <div style="flex: 1; min-width: 0;"></div>

  <div class="info-pill mono" style="opacity: 0.65;">
    {sheet?.staves.reduce((a, s) => a + s.measures.reduce((b, m) => b + m.notes.length, 0), 0) ?? 0}n
    <span class="dot-sep">·</span>
    {sheet?.staves[0]?.measures.length ?? 0}m
  </div>
</div>

<style>
  .playbar {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 14px;
    height: 42px;
    flex-shrink: 0;
    background: oklch(95.8% 0.014 83 / 0.70);
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
    border-bottom: 1px solid oklch(80% 0.018 83 / 0.45);
  }

  .play-btn {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 14px;
    height: 32px;
    background: oklch(97% 0.010 83 / 0.6);
    border: 1px solid oklch(78% 0.018 83 / 0.7);
    border-radius: 20px;
    cursor: pointer;
    color: var(--ink);
    font-size: 12px;
    font-family: 'JetBrains Mono', monospace;
    transition: background 130ms, border-color 130ms, color 130ms, box-shadow 130ms;
    flex-shrink: 0;
  }

  .play-btn:hover {
    background: oklch(93% 0.018 83 / 0.9);
    border-color: oklch(60% 0.030 70 / 0.6);
    box-shadow: 0 2px 8px oklch(50% 0.020 70 / 0.12);
  }

  .play-btn.playing {
    background: var(--accent);
    border-color: oklch(38% 0.160 29);
    color: var(--key-white);
    box-shadow: 0 2px 10px oklch(44.2% 0.158 29.4 / 0.35);
  }

  .play-btn.playing:hover {
    background: oklch(40% 0.160 29);
  }

  .info-pill {
    font-size: 11px;
    color: var(--muted);
    font-family: 'JetBrains Mono', monospace;
    background: oklch(90% 0.016 83 / 0.45);
    border: 1px solid oklch(78% 0.018 83 / 0.4);
    border-radius: 10px;
    padding: 3px 10px;
    white-space: nowrap;
  }

  .serif-pill {
    font-family: 'Crimson Pro', serif;
    font-size: 13px;
    font-style: italic;
  }

  .dot-sep {
    opacity: 0.5;
    margin: 0 3px;
  }

  .mono {
    font-family: 'JetBrains Mono', monospace;
  }

  @media (max-width: 500px) {
    .playbar {
      gap: 7px;
      padding: 0 10px;
    }
  }
</style>
