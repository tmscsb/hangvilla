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
  const totalNotes = $derived(sheet?.staves.reduce((a, s) => a + s.measures.reduce((b, m) => b + m.notes.length, 0), 0) ?? 0);
  const totalBars = $derived(Math.max(1, sheet?.staves[0]?.measures.length ?? 1));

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

  <button
    class="record-btn"
    class:recording={app.recordMode}
    onclick={() => { app.recordMode = !app.recordMode; }}
    title={app.recordMode ? 'Record mode' : 'Play-only mode'}
  >
    <span class="record-dot"></span>
    <span>{app.recordMode ? 'Record' : 'Play only'}</span>
  </button>

  <div class="info-pill">
    <span class="mono">{sheet?.tempo} BPM</span>
  </div>

  <div class="info-pill serif-pill">
    {sheet?.timeSignature[0]}/{sheet?.timeSignature[1]}
  </div>

  <div class="info-pill serif-pill">
    {keyLabel(sheet?.keySignature ?? 0)}
  </div>

  <div style="flex: 1; min-width: 0;"></div>

  <div class="bar-readout">
    <span>BAR</span>
    <strong>{String(Math.max(1, Math.ceil(totalNotes / 4))).padStart(2, '0')}</strong>
    <em>/ {String(Math.max(4, totalBars)).padStart(2, '0')}</em>
  </div>
  <div class="play-divider"></div>
  <button class="stop-btn" title="Stop" aria-label="Stop" onclick={() => { stopRef?.(); app.isPlaying = false; app.playingNoteId = null; }}>
    <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor"/>
    </svg>
  </button>
</div>

<style>
  .playbar {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 14px;
    height: 44px;
    flex-shrink: 0;
    background: var(--bg);
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
    border-bottom: 1px solid var(--line);
  }

  .play-btn,
  .record-btn,
  .stop-btn {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 14px;
    height: 32px;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 8px;
    cursor: pointer;
    color: var(--ink-2);
    font-size: 12px;
    font-family: 'JetBrains Mono', monospace;
    transition: background 130ms, border-color 130ms, color 130ms, box-shadow 130ms;
    flex-shrink: 0;
  }

  .play-btn:hover,
  .record-btn:hover,
  .stop-btn:hover {
    background: color-mix(in oklch, var(--surface-2) 54%, white);
    border-color: color-mix(in oklch, var(--muted) 55%, var(--line));
    box-shadow: 0 2px 8px rgb(18 24 29 / 0.08);
  }

  .play-btn.playing {
    background: var(--accent);
    border-color: color-mix(in oklch, var(--accent) 76%, black);
    color: var(--key-white);
    box-shadow: 0 2px 10px color-mix(in oklch, var(--accent) 28%, transparent);
  }

  .play-btn.playing:hover {
    background: color-mix(in oklch, var(--accent) 88%, black);
  }

  .record-btn.recording {
    border-color: var(--line);
  }

  .record-dot {
    width: 8px;
    height: 8px;
    border-radius: 999px;
    background: var(--ink-3);
  }

  .record-btn.recording .record-dot {
    background: var(--accent);
  }

  .info-pill {
    font-size: 11px;
    color: var(--ink-3);
    font-family: 'JetBrains Mono', monospace;
    background: color-mix(in oklch, var(--surface-2) 72%, transparent);
    border: 1px solid color-mix(in oklch, var(--line) 76%, transparent);
    border-radius: 999px;
    padding: 3px 10px;
    white-space: nowrap;
  }

  .serif-pill {
    font-family: "JetBrains Mono", ui-monospace, monospace;
    font-size: 11px;
    font-style: normal;
  }

  .mono {
    font-family: 'JetBrains Mono', monospace;
  }

  .bar-readout {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--ink-3);
    font-family: "JetBrains Mono", ui-monospace, monospace;
    font-size: 12px;
  }

  .bar-readout strong {
    color: var(--ink-2);
    font-size: 13px;
  }

  .bar-readout em {
    color: var(--ink-3);
    font-style: normal;
  }

  .play-divider {
    width: 1px;
    height: 24px;
    background: var(--line);
  }

  .stop-btn {
    width: 32px;
    padding: 0;
    border-color: transparent;
    background: transparent;
  }

  @media (max-width: 500px) {
    .playbar {
      gap: 7px;
      padding: 0 10px;
    }

    .bar-readout,
    .play-divider,
    .stop-btn {
      display: none;
    }
  }
</style>
