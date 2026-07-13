<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { stopPlayback, togglePlayback } from '$lib/playback';
  import { CHOIR_VOICES, CHOIR_VOICE_LABELS, type ChoirVoice } from '$lib/music';

  const sheet = $derived(app.currentSheet);
  const totalNotes = $derived(sheet?.staves.reduce((a, s) => a + s.measures.reduce((b, m) => b + m.notes.length, 0), 0) ?? 0);
  const totalBars = $derived(Math.max(1, sheet?.staves[0]?.measures.length ?? 1));
  const playbackCount = $derived(app.resolvePlaybackStaffIds().length);
  const selectedChoirVoice = $derived.by((): ChoirVoice | null => {
    if (app.playbackMode !== 'selected') return null;
    const selected = app.resolvePlaybackStaffIds()
      .map(id => {
        const staff = sheet?.staves.find(candidate => candidate.id === id);
        if (app.playbackVoiceMode === 2) return staff?.voice2ChoirVoice;
        if (app.playbackVoiceMode === 1) return staff?.choirVoice;
        return staff?.voice2ChoirVoice ? null : staff?.choirVoice;
      })
      .filter((voice): voice is ChoirVoice => !!voice);
    return selected.length && selected.every(voice => voice === selected[0]) ? selected[0] : null;
  });

  function keyLabel(ks: number): string {
    if (ks === 0) return 'C';
    const s = ['C','G','D','A','E','B','F♯','C♯'];
    const f = ['C','F','B♭','E♭','A♭','D♭','G♭','C♭'];
    return ks > 0 ? s[ks] : f[-ks];
  }
</script>

<div class="flex items-center gap-2 px-[14px] h-11 shrink-0 bg-[var(--bg)] [backdrop-filter:blur(16px)] [-webkit-backdrop-filter:blur(16px)] border-b border-[var(--line)] max-[500px]:gap-[7px] max-[500px]:px-[10px]">
  <button
    class="playbar-action-btn"
    class:playing={app.isPlaying}
    onclick={togglePlayback}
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
    class="playbar-action-btn"
    class:recording={app.recordMode}
    onclick={() => { app.setRecordMode(!app.recordMode); }}
    title={app.recordMode ? 'Estimate note lengths from live timing' : 'Use the selected fixed note duration'}
  >
    <span class="record-dot" class:recording={app.recordMode}></span>
    <span>{app.recordMode ? 'Live rhythm' : 'Fixed notes'}</span>
  </button>

  <div class="play-scope choir-scope" aria-label="Choir voice to play">
    <button class:active={app.playbackMode === 'all'} onclick={() => app.playFullChoir()} title="Play the full choir">Full choir</button>
    {#each CHOIR_VOICES as voice}
      <button
        class:active={selectedChoirVoice === voice}
        onclick={() => app.soloChoirVoice(voice)}
        disabled={!sheet?.staves.some(staff => staff.choirVoice === voice || staff.voice2ChoirVoice === voice)}
        title={`Play ${CHOIR_VOICE_LABELS[voice]} only`}
      >{CHOIR_VOICE_LABELS[voice]}</button>
    {/each}
  </div>

  <div class="inline-flex items-center text-[11px] text-[var(--ink-3)] font-['JetBrains_Mono',monospace] bg-[color-mix(in_oklch,_var(--surface-2)_72%,_transparent)] border border-[color-mix(in_oklch,_var(--line)_76%,_transparent)] rounded-full px-[10px] py-[3px] whitespace-nowrap max-[620px]:hidden">
    {selectedChoirVoice ? CHOIR_VOICE_LABELS[selectedChoirVoice] : `${playbackCount} rows`}
  </div>

  <div class="inline-flex items-center text-[11px] text-[var(--ink-3)] font-['JetBrains_Mono',monospace] bg-[color-mix(in_oklch,_var(--surface-2)_72%,_transparent)] border border-[color-mix(in_oklch,_var(--line)_76%,_transparent)] rounded-full px-[10px] py-[3px] whitespace-nowrap">
    <span class="font-['JetBrains_Mono',monospace]">{sheet?.tempo} BPM</span>
  </div>

  <div class="inline-flex items-center text-[11px] text-[var(--ink-3)] font-['JetBrains_Mono',monospace] bg-[color-mix(in_oklch,_var(--surface-2)_72%,_transparent)] border border-[color-mix(in_oklch,_var(--line)_76%,_transparent)] rounded-full px-[10px] py-[3px] whitespace-nowrap">
    {sheet?.timeSignature[0]}/{sheet?.timeSignature[1]}
  </div>

  <div class="inline-flex items-center text-[11px] text-[var(--ink-3)] font-['JetBrains_Mono',monospace] bg-[color-mix(in_oklch,_var(--surface-2)_72%,_transparent)] border border-[color-mix(in_oklch,_var(--line)_76%,_transparent)] rounded-full px-[10px] py-[3px] whitespace-nowrap">
    {keyLabel(sheet?.keySignature ?? 0)}
  </div>

  <div style="flex: 1; min-width: 0;"></div>

  <div class="flex items-center gap-2 text-[var(--ink-3)] font-['JetBrains_Mono',monospace] text-[12px] max-[500px]:hidden">
    <span>BAR</span>
    <strong class="text-[var(--ink-2)] text-[13px]">{String(Math.max(1, Math.ceil(totalNotes / 4))).padStart(2, '0')}</strong>
    <em class="not-italic text-[var(--ink-3)]">/ {String(Math.max(4, totalBars)).padStart(2, '0')}</em>
  </div>
  <div class="w-px h-6 bg-[var(--line)] max-[500px]:hidden"></div>
  <button
    class="playbar-action-btn w-8 p-0 border-transparent bg-transparent max-[500px]:hidden"
    title="Stop" aria-label="Stop"
    onclick={stopPlayback}
  >
    <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor"/>
    </svg>
  </button>
</div>

<style>
  .playbar-action-btn {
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

  .playbar-action-btn:hover {
    background: color-mix(in oklch, var(--surface-2) 54%, white);
    border-color: color-mix(in oklch, var(--muted) 55%, var(--line));
    box-shadow: 0 2px 8px rgb(18 24 29 / 0.08);
  }

  .playbar-action-btn.playing {
    background: var(--accent);
    border-color: color-mix(in oklch, var(--accent) 76%, black);
    color: var(--key-white);
    box-shadow: 0 2px 10px color-mix(in oklch, var(--accent) 28%, transparent);
  }

  .playbar-action-btn.playing:hover {
    background: color-mix(in oklch, var(--accent) 88%, black);
  }

  .play-scope {
    display: inline-flex;
    align-items: center;
    height: 32px;
    padding: 2px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    flex-shrink: 0;
  }

  .play-scope button {
    height: 26px;
    padding: 0 9px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--ink-3);
    cursor: pointer;
    font: 600 11px/1 Inter, ui-sans-serif, system-ui, sans-serif;
  }

  .play-scope button.active {
    background: var(--accent);
    color: var(--key-white);
  }

  .play-scope button:disabled {
    cursor: not-allowed;
    opacity: .34;
  }

  @media (max-width: 620px) {
    .play-scope button {
      padding: 0 7px;
      font-size: 10px;
    }
  }

  .record-dot {
    width: 8px;
    height: 8px;
    border-radius: 999px;
    background: var(--ink-3);
  }

  .record-dot.recording {
    background: var(--accent);
  }
</style>
