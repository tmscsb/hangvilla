<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { audioNow, ensureAudioReady, playMidiAt, stopAllMidi } from '$lib/audio';
  import { noteToMidiInKey, durationToBeats, getMeasureCapacity } from '$lib/music';
  import type { Measure, Note, Staff } from '$lib/music';

  let stopRef = $state<(() => void) | null>(null);

  $effect(() => {
    function handle() { toggle(); }
    window.addEventListener('hangvilla-playback-toggle', handle);
    return () => window.removeEventListener('hangvilla-playback-toggle', handle);
  });

  async function toggle() {
    if (app.isPlaying) {
      stopRef?.();
      stopRef = null;
      app.isPlaying = false;
      app.playingNoteId = null;
      app.playingNoteIds = [];
      return;
    }

    const sheet = app.currentSheet;
    const secPerBeat = 60 / sheet.tempo;
    const playbackStaffIds = app.resolvePlaybackStaffIds();
    const staffIds = new Set(playbackStaffIds);
    const events = buildPlaybackEvents(sheet.staves.filter(staff => staffIds.has(staff.id)), secPerBeat);
    if (!events.length) return;
    const ready = await ensureAudioReady();
    if (!ready) return;

    const playbackEndSec = events.reduce(
      (end, event) => Math.max(end, event.offsetSec + Math.max(...event.notes.map(note => note.durationSec))),
      0
    );

    window.dispatchEvent(new CustomEvent('hangvilla-playback-start', {
      detail: { staffIds: playbackStaffIds }
    }));

    app.isPlaying = true;
    let stopped = false;
    const timers: ReturnType<typeof setTimeout>[] = [];
    stopRef = () => {
      stopped = true;
      timers.forEach(clearTimeout);
      stopAllMidi();
      app.isPlaying = false;
      app.playingNoteId = null;
      app.playingNoteIds = [];
      stopRef = null;
    };

    for (const event of events) {
      const eventTimer = setTimeout(() => {
        if (stopped) return;
        app.playingNoteIds = event.notes.map(({ note }) => note.id);
        app.playingNoteId = app.playingNoteIds[0] ?? null;

        const now = audioNow();
        for (let i = 0; i < event.notes.length; i++) {
          const { note, durationSec } = event.notes[i];
          const gate = playbackGate(durationSec);
          const velocity = eventVelocity(event.offsetBeat, i, getMeasureCapacity(sheet.timeSignature));
          playMidiAt(
            noteToMidiInKey(note.noteName, note.accidental, note.octave, sheet.keySignature),
            gate,
            now + 0.004,
            velocity
          );
        }
      }, event.offsetSec * 1000);
      timers.push(eventTimer);
    }

    const endTimer = setTimeout(() => {
      if (stopped) return;
      app.isPlaying = false;
      app.playingNoteId = null;
      app.playingNoteIds = [];
      stopRef = null;
    }, (playbackEndSec + 0.08) * 1000);
    timers.push(endTimer);
  }

  function buildPlaybackEvents(staves: Staff[], secPerBeat: number): Array<{
    offsetBeat: number;
    offsetSec: number;
    notes: Array<{ note: Note; durationSec: number }>;
  }> {
    const byOffset = new Map<number, Array<{ note: Note; durationSec: number }>>();
    const measureOrder = buildMeasureOrder(staves[0]?.measures ?? []);
    const measureCapacity = getMeasureCapacity(app.currentSheet.timeSignature);

    for (const staff of staves) {
      let beat = 0;
      for (const measureIndex of measureOrder) {
        const measure = staff.measures[measureIndex];
        if (!measure) {
          beat += measureCapacity;
          continue;
        }
        let measureBeats = 0;
        const measureStartBeat = beat;
        let lastOnsetBeat = beat;
        for (const note of measure.notes) {
          const beats = durationToBeats(note.duration, note.dotted);
          const noteBeat = note.chord ? lastOnsetBeat : beat;
          if (!note.isRest) {
            const offset = Math.round(noteBeat * 1000) / 1000;
            const notes = byOffset.get(offset) ?? [];
            notes.push({ note, durationSec: beats * secPerBeat });
            byOffset.set(offset, notes);
          }
          if (!note.chord) {
            lastOnsetBeat = beat;
            measureBeats += beats;
            beat += beats;
          }
        }
        beat = measureStartBeat + Math.max(measureCapacity, measureBeats);
      }
    }

    return [...byOffset.entries()]
      .sort(([a], [b]) => a - b)
      .map(([offsetBeat, notes]) => ({ offsetBeat, offsetSec: offsetBeat * secPerBeat, notes }));
  }

  function playbackGate(durationSec: number): number {
    if (durationSec <= 0.08) return durationSec * 0.9;
    return Math.max(0.03, durationSec - Math.min(0.035, durationSec * 0.08));
  }

  function eventVelocity(offsetBeat: number, chordIndex: number, measureCapacity: number): number {
    const inMeasure = ((offsetBeat % measureCapacity) + measureCapacity) % measureCapacity;
    const onBeat = Math.abs(inMeasure - Math.round(inMeasure)) < 0.001;
    const downbeat = inMeasure < 0.001;
    const base = downbeat ? 0.84 : onBeat ? 0.76 : 0.68;
    return Math.max(0.52, base - chordIndex * 0.03);
  }

  function buildMeasureOrder(measures: Measure[]): number[] {
    const order: number[] = [];
    const repeatedEnds = new Set<number>();
    let repeatStart = 0;

    for (let i = 0; i < measures.length; i++) {
      const measure = measures[i];
      order.push(i);
      if (measure.repeatStart) repeatStart = i;
      if (measure.repeatEnd && !repeatedEnds.has(i)) {
        repeatedEnds.add(i);
        i = repeatStart - 1;
      }
    }

    return order;
  }

  const sheet = $derived(app.currentSheet);
  const totalNotes = $derived(sheet?.staves.reduce((a, s) => a + s.measures.reduce((b, m) => b + m.notes.length, 0), 0) ?? 0);
  const totalBars = $derived(Math.max(1, sheet?.staves[0]?.measures.length ?? 1));
  const playbackCount = $derived(app.resolvePlaybackStaffIds().length);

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
    class="playbar-action-btn"
    class:recording={app.recordMode}
    onclick={() => { app.setRecordMode(!app.recordMode); }}
    title={app.recordMode ? 'Record mode' : 'Play-only mode'}
  >
    <span class="record-dot" class:recording={app.recordMode}></span>
    <span>{app.recordMode ? 'Record' : 'Play only'}</span>
  </button>

  <div class="play-scope" aria-label="Playback scope">
    <button class:active={app.playbackMode === 'active'} onclick={() => { app.playbackMode = 'active'; }} title="Play active staff">One</button>
    <button class:active={app.playbackMode === 'linked'} onclick={() => { app.playbackMode = 'linked'; }} title="Play active linked group">Linked</button>
    <button class:active={app.playbackMode === 'selected'} onclick={() => { app.playbackMode = 'selected'; }} title="Play checked staves">Selected</button>
    <button class:active={app.playbackMode === 'all'} onclick={() => { app.playbackMode = 'all'; }} title="Play all staves">All</button>
  </div>

  <div class="inline-flex items-center text-[11px] text-[var(--ink-3)] font-['JetBrains_Mono',monospace] bg-[color-mix(in_oklch,_var(--surface-2)_72%,_transparent)] border border-[color-mix(in_oklch,_var(--line)_76%,_transparent)] rounded-full px-[10px] py-[3px] whitespace-nowrap max-[620px]:hidden">
    {playbackCount} staff{playbackCount === 1 ? '' : 's'}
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
    onclick={() => { stopRef?.(); app.isPlaying = false; app.playingNoteId = null; app.playingNoteIds = []; }}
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
