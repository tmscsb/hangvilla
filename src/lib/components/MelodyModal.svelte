<script lang="ts">
  /**
   * "New score from a hum or a recording": hum, whistle or sing it now, or choose a file; the
   * melody is found on this device (src/lib/melody) and opens as a score. Not part of the first
   * load: most visits never need it.
   */
  import { onMount, untrack } from 'svelte';
  import { deleteFiles, downloadName, keptFiles, sizeText, totalBytes, type Download, type Failure, type HumFailure, type Progress } from 'melody-from-audio';
  import noticesUrl from 'melody-from-audio/THIRD-PARTY-NOTICES.txt?url';
  import { app } from '$lib/state.svelte';
  import { KEY_SIGNATURES, timeSignatureFromKey, timeSignatureKey, timeSignatureLabel } from '$lib/music';
  import { TEMPO_MAX, TEMPO_MIN } from '$lib/score';
  import { playPreview, stopPlayback } from '$lib/playback';
  import { LONGEST_HUM, MelodySession } from '$lib/melody/session.svelte';
  import { restMicContext } from '$lib/melody/mic-sound';
  import { MELODY_TIMES, heardCount, scoreFromMelody, upbeatAt, upbeats } from '$lib/melody/score-from-melody';
  import OsmdStaffRenderer from '$lib/components/OsmdStaffRenderer.svelte';
  import X from '@lucide/svelte/icons/x';
  import Mic from '@lucide/svelte/icons/mic';
  import AudioLines from '@lucide/svelte/icons/audio-lines';
  import Play from '@lucide/svelte/icons/play';
  import Square from '@lucide/svelte/icons/square';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import Check from '@lucide/svelte/icons/check';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';

  const FAILURES: Record<Failure | HumFailure, string> = {
    denied: 'Hangvilla may not use the microphone. Allow it in the browser’s settings for this page, then try again.',
    noMicrophone: 'No microphone was found.',
    short: 'That was too short. Hum at least three seconds.',
    silent: 'No tune was heard in the hum.',
    apart: 'The hum does not match the recording.',
    download: 'The download did not finish. Check the connection and try again.',
    changed: 'A file on the other site has changed, so it was not used. Hangvilla needs an update for it.',
    unloaded: 'This part of Hangvilla could not be loaded. Check the connection, reload the page and try again.',
    unreadable: 'This file could not be opened as sound.',
    unreadableLong: 'This file could not be opened. It may be too long: choose a shorter part of it.',
    memory: 'This device ran out of memory. Close other tabs, or choose a shorter part.',
    nothing: 'No melody was found in it.',
    failed: 'Something went wrong. Try again.',
  };

  const session = new MelodySession();
  let title = $state('');
  let from = $state<number | null>(null);
  let to = $state<number | null>(null);
  let keyChoice = $state<'auto' | number>('auto');
  let timeChoice = $state('auto');
  let tempo = $state<number | null>(null);
  let pickupChoice = $state<'auto' | number>('auto');
  let playing = $state(false);
  let dragging = $state(false);
  let filesInput = $state<HTMLInputElement | null>(null);
  let dialog = $state<HTMLElement | null>(null);

  let kept = $state.raw<Download[]>([]);
  let keptOpen = $state(false);
  let keptNote = $state('');

  const size = (bytes: number) => sizeText(bytes, 'en');
  const downloadLabel = (download: Download) => downloadName(download) ?? 'Files of an earlier version';
  const keyLabel = (value: number) => KEY_SIGNATURES.find(key => key.value === value)?.label ?? String(value);
  const minutes = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
  const made = $derived(session.heard && scoreFromMelody(session.heard, {
    title: '',
    ...(keyChoice === 'auto' ? {} : { keySignature: keyChoice }),
    ...(timeChoice === 'auto' ? {} : { timeSignature: timeSignatureFromKey(timeChoice)! }),
    ...(tempo === null ? {} : { tempo }),
    ...(pickupChoice === 'auto' ? {} : { pickup: pickupChoice }),
  }));
  const found = $derived(session.heard && scoreFromMelody(session.heard, { title: '', ...(tempo === null ? {} : { tempo }), ...(timeChoice === 'auto' ? {} : { timeSignature: timeSignatureFromKey(timeChoice)! }) }).sheet);
  const PARTS: Record<string, string> = { '0.25': '¼', '0.5': '½', '0.75': '¾' };
  const pickupLabel = (beats: number) => beats ? `${Math.floor(beats) || ''}${PARTS[beats % 1] ?? ''} ${beats <= 1 ? 'beat' : 'beats'}` : 'none';
  const time = $derived<[number, number]>(found?.timeSignature ?? [4, 4]);
  const backwards = $derived(to !== null && to <= Math.max(0, from ?? 0));
  const tempoNow = $derived(tempo ?? (session.heard ? heardCount(session.heard).tempo : 0));

  onMount(() => {
    stopPlayback();
    void listKept();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation(); // the editor behind the dialog has a use for it too
      leave();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      session.end();
      stopPlayback();
      restMicContext();
    };
  });

  // Each step replaces the last one's buttons: the focus would fall to the page behind.
  $effect(() => {
    session.step;
    dialog?.focus();
  });

  // Another recording, another tune: what was typed or chosen for the last one goes.
  $effect(() => {
    const recording = session.recording;
    untrack(() => {
      title = recording && !recording.hummed ? recording.file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() : '';
      from = to = null;
      resetChoices();
    });
  });

  // A phone that dims its screen also pauses the listening: keep it awake meanwhile.
  $effect(() => {
    if ((session.step !== 'hum' && session.step !== 'working') || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let gone = false;
    navigator.wakeLock.request('screen').then(sentinel => { if (gone) void sentinel.release(); else lock = sentinel; }, () => {});
    return () => { gone = true; void lock?.release().catch(() => {}); };
  });

  // Another count or key is another preview.
  $effect(() => {
    made;
    return () => stopPlayback();
  });

  async function listKept(): Promise<void> {
    kept = await keptFiles().catch(() => []);
  }

  async function deleteKept(): Promise<void> {
    try {
      const result = await deleteFiles(kept);
      if (result) kept = result.left;
      keptNote = !result ? 'Not deleted: a recording is being listened to in another tab.'
        : result.failed ? 'Some files could not be deleted.' : `${size(result.deleted)} freed.`;
    } catch {
      keptNote = 'The files could not be deleted. Try again.';
      void listKept();
    }
  }

  function resetChoices(): void {
    keyChoice = timeChoice = pickupChoice = 'auto';
    tempo = null;
  }

  /** Escape or a tap beside the dialog: only when nothing is lost by it. */
  function leave(): void {
    if (!session.precious) app.closeMelody();
  }

  function hum(): void {
    keptNote = '';
    void session.hum().finally(listKept);
  }

  function pick(file: File | undefined): void {
    if (file) session.pickFile(file);
  }

  function hear(): void {
    keptNote = '';
    resetChoices();
    const part = session.recording?.hummed ? undefined : { from: Math.max(0, from ?? 0), to };
    void session.hear(part).finally(listKept);
  }

  function countAt(factor: number): void {
    if (pickupChoice !== 'auto') pickupChoice = upbeatAt(pickupChoice, factor, time) ?? 'auto';
    tempo = tempoNow * factor;
  }

  function play(): void {
    if (playing) { stopPlayback(); return; }
    if (made) void playPreview(made.sheet, { onStart: () => { playing = true; }, onFrame: () => {}, onStop: () => { playing = false; } });
  }

  function create(): void {
    if (!made) return;
    app.addImportedSheet({ ...made.sheet, title: title.trim() || 'Untitled' });
    app.setMode('edit');
    app.notify(`${made.bars} ${made.bars === 1 ? 'bar' : 'bars'} written down. Listen and correct what was misheard.`);
    app.closeMelody();
  }

  function progressText(progress: Progress | null): string {
    switch (progress?.step) {
      case 'reading': return 'Opening the sound…';
      case 'downloading': return 'Downloading';
      case 'separating': return 'Taking the accompaniment away';
      case 'following': return 'Following the tune';
      case 'noting': return 'Listening for the notes';
      case 'beats': return 'Finding the beat';
      default: return 'Starting…';
    }
  }
  const done = $derived.by(() => {
    const progress = session.progress;
    if (!progress) return null;
    if (progress.step === 'downloading') return progress.loaded / Math.max(1, progress.total);
    return 'done' in progress ? progress.done : null;
  });
</script>

<div class="ml-scrim" role="presentation" onclick={leave}></div>
<div class="ml-dialog" role="dialog" aria-modal="true" aria-labelledby="ml-title" aria-describedby="ml-step" tabindex="-1" bind:this={dialog}>
  <header class="ml-head">
    {#if session.step === 'result'}
      <button class="ml-icon" onclick={() => session.back()} aria-label="Back"><ArrowLeft size={18} /></button>
    {/if}
    <h2 id="ml-title">{session.step === 'result' ? 'Here is what was heard' : 'New score from a hum or a recording'}</h2>
    <button class="ml-icon" onclick={() => app.closeMelody()} aria-label="Close"><X size={18} /></button>
  </header>

  {#if session.step === 'pick'}
    <div
      class={['ml-body', { 'ml-dragging': dragging }]}
      role="group"
      aria-label="The tune"
      ondragover={(event) => { event.preventDefault(); dragging = true; }}
      ondragleave={() => { dragging = false; }}
      ondrop={(event) => { event.preventDefault(); dragging = false; pick(event.dataTransfer?.files[0]); }}
    >
      {#if session.failure}
        <p class="ml-warn" role="alert"><TriangleAlert size={16} /> {FAILURES[session.failure]}</p>
      {/if}
      <div class="ml-sources">
        <button class="ml-source" onclick={hum}>
          <Mic size={22} />
          <strong>Hum, whistle or sing it</strong>
          <span>One voice, in a quiet room</span>
        </button>
        <button class="ml-source" onclick={() => filesInput?.click()}>
          <AudioLines size={22} />
          <strong>Choose a recording</strong>
          <span>With or without accompaniment</span>
        </button>
        <input bind:this={filesInput} type="file" accept="audio/*,video/mp4,video/webm" hidden
          onchange={(event) => { const input = event.currentTarget; pick(input.files?.[0]); input.value = ''; }} />
      </div>

      {#if session.recording}
        <p class="ml-picked"><Check size={16} /> {session.recording.hummed ? 'Your hum is still here.' : session.recording.file.name}</p>
        {#if !session.recording.hummed}
          <div class="ml-grid">
            <label class="ml-field"><span>From (seconds)</span><input type="number" min="0" inputmode="numeric" placeholder="the beginning" bind:value={from} /></label>
            <label class="ml-field"><span>To (seconds)</span><input type="number" min="0" inputmode="numeric" placeholder="the end" bind:value={to} /></label>
          </div>
          <p class="ml-note" role="status">{backwards ? '“To” has to be later than “From”.' : 'One verse is enough, and quicker than the whole recording.'}</p>
        {/if}
      {/if}

      {#if kept.length || keptNote}
        <div class="ml-kept">
          {#if kept.length}
            <button class="ml-link" aria-expanded={keptOpen} onclick={() => { keptOpen = !keptOpen; }}>Downloaded files ({size(totalBytes(kept))})</button>
          {/if}
          {#if keptOpen && kept.length}
            <ul class="ml-files">
              {#each kept as download, index (index)}<li><span>{downloadLabel(download)}</span><span>{size(download.bytes)}</span></li>{/each}
            </ul>
            <p class="ml-note">Kept on this device so the next tune needs no download. Your scores are not touched.</p>
            <button class="ml-secondary" onclick={deleteKept}><Trash2 size={15} /> Delete them</button>
          {/if}
          <p class="ml-note" role="status">{keptNote}</p>
        </div>
      {/if}
    </div>
    <footer class="ml-foot">
      <p class="ml-note">Everything happens on this device: your voice and your recordings are not sent anywhere. The tune is found with <a href={noticesUrl} target="_blank" rel="noreferrer">open models</a>.</p>
      {#if session.heard}<button class="ml-secondary" onclick={() => session.forward()}>Back to the tune</button>{/if}
      {#if session.recording}<button class="ml-primary" onclick={hear} disabled={!session.recording.hummed && backwards}>Find the tune</button>{/if}
    </footer>

  {:else if session.step === 'hum'}
    <div class="ml-body ml-center">
      <p class="ml-big" id="ml-step">Listening…</p>
      <div class="ml-levels" aria-hidden="true">
        {#each session.levels as level, index (index)}<i style={`height:${8 + level * 92}%`}></i>{/each}
      </div>
      <p class="ml-time" role="timer">{minutes(session.seconds)}</p>
      <p class="ml-note">Hum at an even pace. It stops by itself after {LONGEST_HUM / 60} minutes.</p>
    </div>
    <footer class="ml-foot">
      <button class="ml-secondary" onclick={() => session.cancel()}>Cancel</button>
      <button class="ml-primary" onclick={() => session.stopHumming()}><Square size={15} /> Done</button>
    </footer>

  {:else if session.step === 'consent' && session.plan}
    <div class="ml-body">
      {#if session.failure}
        <p class="ml-warn" role="alert"><TriangleAlert size={16} /> {FAILURES[session.failure]}</p>
      {/if}
      <p class="ml-big" id="ml-step">{session.further ? 'There is an accompaniment' : 'One download first'}</p>
      <p class="ml-text">
        {#if session.further}
          To take it away and find the tune under it, Hangvilla needs {size(totalBytes(session.plan.downloads))} more.
        {:else}
          To find the tune on this device, Hangvilla needs {size(totalBytes(session.plan.downloads))} from the sites that publish these files.
        {/if}
      </p>
      <ul class="ml-files">
        {#each session.plan.downloads as download, index (index)}<li><span>{downloadLabel(download)} <small>from {download.sources.map(source => source === 'site' ? 'Hangvilla' : source).join(', ')}</small></span><span>{size(download.bytes)}</span></li>{/each}
      </ul>
      <p class="ml-note">Only once: the files stay on this device, and you can delete them in this window at any time.</p>
      {#if session.plan.light}<p class="ml-note">This device uses a lighter way: more notes may be wrong and the rhythm is a guess. A computer does better.</p>{/if}
    </div>
    <footer class="ml-foot">
      {#if session.further}
        <button class="ml-secondary" onclick={() => session.goWithout()}>Go on without it</button>
      {:else}
        <button class="ml-secondary" onclick={() => session.cancel()}>Not now</button>
      {/if}
      <button class="ml-primary" onclick={() => session.allow()}>Download {size(totalBytes(session.plan.downloads))}</button>
    </footer>

  {:else if session.step === 'working'}
    <div class="ml-body ml-center">
      <p class="ml-big" id="ml-step" aria-live="polite">{progressText(session.progress)}</p>
      <div class="ml-bar" role="progressbar" aria-label={progressText(session.progress)} aria-valuemin="0" aria-valuemax="100" aria-valuenow={done === null ? undefined : Math.round(done * 100)}>
        <i class={{ waiting: done === null }} style={done === null ? '' : `width:${done * 100}%`}></i>
      </div>
      {#if session.progress?.step === 'downloading'}
        <p class="ml-note">{size(session.progress.loaded)} of {size(session.progress.total)} · only this once</p>
      {/if}
      <p class="ml-note">Keep Hangvilla open meanwhile. A long recording takes minutes.</p>
    </div>
    <footer class="ml-foot">
      <span></span>
      <button class="ml-secondary" onclick={() => session.cancel()}>Stop</button>
    </footer>

  {:else if made}
    <div class="ml-body">
      <div class="ml-preview"><OsmdStaffRenderer staff={made.sheet.staves[0]} sheet={made.sheet} /></div>
      <div class="ml-row">
        <button class="ml-secondary" onclick={play}>{#if playing}<Square size={15} /> Stop{:else}<Play size={15} /> Listen{/if}</button>
        <span class="ml-note">{made.bars} {made.bars === 1 ? 'bar' : 'bars'}{made.octaves ? `, written ${Math.abs(made.octaves)} ${Math.abs(made.octaves) === 1 ? 'octave' : 'octaves'} ${made.octaves > 0 ? 'higher' : 'lower'}, where sopranos sing` : ''}</span>
      </div>
      <label class="ml-field">
        <span>Title</span>
        <input bind:value={title} placeholder="Untitled" enterkeyhint="done" />
      </label>
      <div class="ml-grid">
        <label class="ml-field">
          <span>Key</span>
          <select bind:value={keyChoice}>
            <option value="auto">Auto ({keyLabel(found?.keySignature ?? 0)})</option>
            {#each KEY_SIGNATURES as key (key.value)}<option value={key.value}>{key.label}</option>{/each}
          </select>
        </label>
        <label class="ml-field">
          <span>Time</span>
          <select bind:value={timeChoice} onchange={() => { pickupChoice = 'auto'; }}>
            <option value="auto">Auto ({heardCount(session.heard!).time.join('/')})</option>
            {#each MELODY_TIMES as option (timeSignatureKey(option))}<option value={timeSignatureKey(option)}>{timeSignatureLabel(option)}</option>{/each}
          </select>
        </label>
        <label class="ml-field">
          <span>Upbeat</span>
          <select bind:value={pickupChoice}>
            <option value="auto">Auto ({pickupLabel(found?.pickup ?? 0)})</option>
            <option value={0}>None: starts on the first beat</option>
            {#each upbeats(time) as beats (beats)}<option value={beats}>{pickupLabel(beats)}</option>{/each}
          </select>
        </label>
        <div class="ml-field">
          <span id="ml-beat">Beat ({Math.round(tempoNow)} a minute)</span>
          <div class="ml-halves" role="group" aria-labelledby="ml-beat">
            <button onclick={() => countAt(0.5)} disabled={tempoNow / 2 < TEMPO_MIN} title="Count half as many beats: shorter notes, fewer bars">Half</button>
            <button onclick={() => countAt(2)} disabled={tempoNow * 2 > TEMPO_MAX} title="Count twice as many beats: longer notes, more bars">Double</button>
          </div>
        </div>
      </div>
    </div>
    <footer class="ml-foot">
      <p class="ml-note">Bar lines in the wrong place? Try another upbeat, time or beat. Single notes you correct in the score.</p>
      <button class="ml-primary" onclick={create}><Check size={16} /> Open the score</button>
    </footer>
  {/if}
</div>

<style>
  .ml-scrim {
    position: fixed;
    inset: 0;
    z-index: 70;
    background: rgb(10 14 17 / 0.42);
  }

  .ml-dialog {
    position: fixed;
    z-index: 71;
    inset: 50% auto auto 50%;
    translate: -50% -50%;
    display: flex;
    flex-direction: column;
    width: min(620px, calc(100vw - 32px));
    max-height: min(88dvh, 820px);
    border-radius: 16px;
    background: var(--surface);
    color: var(--ink);
    box-shadow: 0 24px 60px rgb(0 0 0 / 0.28);
    overflow: hidden;
  }

  .ml-dialog:focus { outline: none; }

  .ml-head {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 12px 12px 10px 16px;
    border-bottom: 1px solid var(--line);
  }

  .ml-head h2 {
    flex: 1;
    margin: 0;
    font-size: 16px;
    font-weight: 700;
  }

  .ml-icon {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border: 0;
    border-radius: 10px;
    background: transparent;
    color: var(--ink-2);
  }

  .ml-icon:hover { background: var(--surface-2); }

  .ml-body {
    display: grid;
    align-content: start;
    gap: 14px;
    min-height: 220px;
    padding: 16px;
    overflow-y: auto;
  }

  .ml-body.ml-dragging { outline: 2px dashed var(--accent); outline-offset: -8px; }

  .ml-center {
    place-items: center;
    align-content: center;
    text-align: center;
    min-height: 280px;
  }

  .ml-sources {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }

  .ml-source {
    display: grid;
    justify-items: center;
    align-content: start;
    gap: 4px;
    padding: 18px 10px;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--surface-2);
    color: var(--ink);
    text-align: center;
  }

  .ml-source:hover { border-color: var(--accent); }
  .ml-source strong { font-size: 14px; }
  .ml-source span { color: var(--ink-3); font-size: 12px; }
  .ml-source :global(svg) { color: var(--accent); }

  .ml-picked {
    display: flex;
    gap: 8px;
    align-items: center;
    margin: 0;
    font-size: 14px;
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  .ml-picked :global(svg) { flex: none; color: var(--accent); }

  .ml-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }

  .ml-field {
    display: grid;
    align-content: start;
    gap: 4px;
    min-width: 0;
  }

  .ml-field > span {
    color: var(--ink-3);
    font-size: 11px;
    font-weight: 600;
  }

  .ml-field input,
  .ml-field select {
    width: 100%;
    height: 42px;
    padding: 0 10px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: white;
    color: var(--ink);
    font-size: 16px; /* smaller text makes iOS zoom the page on focus */
  }

  .ml-halves { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }

  .ml-halves button {
    height: 42px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    color: var(--ink);
    font-size: 13px;
    font-weight: 600;
  }

  .ml-halves button:disabled { opacity: 0.45; }

  .ml-kept { display: grid; justify-items: start; gap: 8px; }

  .ml-files {
    display: grid;
    gap: 4px;
    width: 100%;
    margin: 0;
    padding: 10px 12px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--surface-2);
    list-style: none;
    font-size: 13px;
  }

  .ml-files li { display: flex; justify-content: space-between; gap: 12px; }
  .ml-files small { color: var(--ink-3); }
  .ml-files li span:last-child { flex: none; color: var(--ink-3); font-variant-numeric: tabular-nums; }

  .ml-preview {
    min-height: 80px;
    max-height: 260px;
    padding: 6px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: white;
    overflow-y: auto;
  }

  .ml-row { display: flex; align-items: center; gap: 12px; }

  .ml-levels {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    width: min(320px, 100%);
    height: 72px;
  }

  .ml-levels i { flex: 1; max-width: 8px; border-radius: 4px; background: var(--accent); }

  .ml-time {
    margin: 0;
    font-size: 26px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }

  .ml-warn {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    margin: 0;
    padding: 10px 12px;
    border-radius: 10px;
    background: color-mix(in oklch, var(--accent) 10%, var(--surface));
    font-size: 13px;
    line-height: 1.4;
  }

  .ml-warn :global(svg) { flex: none; margin-top: 1px; color: var(--accent); }

  .ml-link {
    min-height: 32px;
    padding: 0;
    border: 0;
    background: none;
    color: var(--accent);
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    text-decoration: underline;
  }

  .ml-text { margin: 0; font-size: 14px; line-height: 1.5; }

  .ml-note {
    margin: 0;
    color: var(--ink-3);
    font-size: 12px;
    line-height: 1.45;
  }

  .ml-note:empty { display: none; }
  .ml-note a { color: inherit; text-decoration: underline; }

  .ml-big {
    margin: 0;
    font-size: 17px;
    font-weight: 650;
  }

  .ml-bar {
    width: min(360px, 100%);
    height: 8px;
    border-radius: 999px;
    background: var(--surface-2);
    overflow: hidden;
  }

  .ml-bar i {
    display: block;
    height: 100%;
    border-radius: inherit;
    background: var(--accent);
    transition: width 300ms ease;
  }

  .ml-bar i.waiting { width: 30%; animation: ml-wait 1.4s ease-in-out infinite alternate; }

  .ml-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 16px calc(12px + env(safe-area-inset-bottom));
    border-top: 1px solid var(--line);
  }

  .ml-foot .ml-note { flex: 1; }

  .ml-primary,
  .ml-secondary {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    flex: none;
    min-height: 44px;
    padding: 0 18px;
    border-radius: 10px;
    font-size: 14px;
    font-weight: 650;
  }

  .ml-primary {
    border: 0;
    background: var(--accent);
    color: white;
  }

  .ml-primary:disabled { opacity: 0.45; }

  .ml-secondary {
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--ink);
  }

  @keyframes ml-wait { to { translate: 233% 0; } }

  /* A phone, upright or on its side: the whole screen, and the buttons always in sight. */
  @media (max-width: 640px), (max-height: 500px) {
    .ml-dialog {
      inset: 0;
      translate: none;
      width: 100vw;
      max-height: none;
      height: 100dvh;
      border-radius: 0;
      padding: env(safe-area-inset-top) env(safe-area-inset-right) 0 env(safe-area-inset-left);
    }

    .ml-body { flex: 1; min-height: 0; }
  }

  @media (max-height: 500px) {
    .ml-head { padding-block: 4px; }
    .ml-foot { padding-block: 8px calc(8px + env(safe-area-inset-bottom)); }
  }

  @media (max-width: 640px) {
    .ml-foot { flex-direction: column; align-items: stretch; }
    .ml-foot .ml-note { flex: none; }
    .ml-foot .ml-primary, .ml-foot .ml-secondary { width: 100%; }
  }

  @media (prefers-reduced-motion: reduce) {
    .ml-bar i { transition: none; }
    .ml-bar i.waiting { width: 100%; animation: none; opacity: 0.4; }
  }
</style>
