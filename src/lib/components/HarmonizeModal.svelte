<script lang="ts">
  import { untrack } from 'svelte';
  import { app } from '$lib/state.svelte';
  import { guessMode, harmonize, melodyPart, type HarmonyMode } from '$lib/harmonize';
  import { harmonyRequest, readHarmonyAnswer, type HarmonyStyle } from '$lib/harmonize-ai';
  import { partForRole } from '$lib/parts';
  import X from '@lucide/svelte/icons/x';
  import WandSparkles from '@lucide/svelte/icons/wand-sparkles';
  import Dices from '@lucide/svelte/icons/dices';
  import Copy from '@lucide/svelte/icons/copy';
  import ClipboardPaste from '@lucide/svelte/icons/clipboard-paste';

  type Way = 'rules' | 'assistant';
  /** Where the parts go: on a copy of the score (to compare, the score stays as it is) or into it. */
  type Target = 'copy' | 'here';

  const sheet = $derived(app.currentSheet);
  const melody = $derived(melodyPart(sheet));
  const replacing = $derived((['alto', 'tenor', 'bass'] as const).filter(role => {
    const part = partForRole(sheet, role);
    return part && sheet.staves[part.staffIndex].measures.some(measure => measure.notes.some(note => (note.voice === 2 ? 2 : 1) === part.voice && !note.isRest));
  }));

  let dialogEl = $state<HTMLDialogElement | null>(null);
  let way = $state<Way>('rules');
  let mode = $state<HarmonyMode | null>(null);
  let variation = $state(0);
  /** Plain hymn-book parts, or with suspensions and passing notes. */
  let ornamented = $state(false);
  let chords = $state<string[]>([]);
  let style = $state<HarmonyStyle>('hymn');
  let answer = $state('');
  let request = $state('');
  let copied = $state(false);
  let error = $state<string | null>(null);
  let target = $state<Target>('here');
  /** The copy harmonised from this dialog, and the score it was copied from. */
  let pair = $state<{ original: string; copy: string } | null>(null);
  const comparing = $derived(pair && app.sheets.some(s => s.id === pair!.copy) && app.sheets.some(s => s.id === pair!.original) ? pair : null);

  const guessed = $derived(guessMode(sheet));
  const chosenMode = $derived(mode ?? guessed);

  $effect(() => {
    if (!dialogEl) return;
    if (app.harmonizeOpen && !dialogEl.open) {
      error = null;
      copied = false;
      request = '';
      untrack(() => {
        // Coming back to the copy or its original: go on comparing them. Anywhere else: start afresh.
        const keep = comparing !== null && [comparing.original, comparing.copy].includes(app.currentSheetId);
        if (!keep) {
          pair = null;
          chords = [];
          variation = 0;
        }
        target = keep || replacing.length ? 'copy' : 'here';
      });
      dialogEl.showModal();
    }
    if (!app.harmonizeOpen && dialogEl.open) dialogEl.close();
  });

  function close(): void {
    app.harmonizeOpen = false;
  }

  function write(next: number): void {
    error = null;
    const result = harmonize(app.currentSheet, { mode: chosenMode, variation: next, ornamented });
    if (!result.ok) {
      error = result.error;
      return;
    }
    variation = next;
    chords = result.harmony.chords;
    apply(result.harmony, next ? `Version ${next + 1} of the alto, tenor and bass` : 'Alto, tenor and bass written');
  }

  /** Put the parts where the user chose: into the score, or on its copy (made the first time). */
  function apply(parts: Parameters<typeof app.writeLowerParts>[0], notice: string): void {
    if (target === 'here') {
      app.writeLowerParts(parts, notice);
    } else if (comparing) {
      app.selectSheet(comparing.copy);
      app.writeLowerParts(parts, notice);
    } else {
      const original = app.currentSheetId;
      const copy = app.writeLowerPartsOnCopy(parts, `${notice} on a copy; the original is unchanged`);
      pair = { original, copy };
    }
  }

  async function copyRequest(): Promise<void> {
    error = null;
    request = harmonyRequest(app.currentSheet, style) ?? '';
    try {
      await navigator.clipboard.writeText(request);
      copied = true;
    } catch {
      copied = false; // the text is shown below to copy by hand
    }
  }

  function useAnswer(): void {
    const read = readHarmonyAnswer(app.currentSheet, answer);
    if (!read.ok) {
      error = read.error;
      return;
    }
    error = null;
    apply(read.parts, 'Alto, tenor and bass from the assistant');
    answer = '';
    close();
  }
</script>

<dialog
  bind:this={dialogEl}
  class="harm-dialog"
  onclose={close}
  onclick={(event) => { if (event.target === dialogEl) close(); }}
  aria-labelledby="harmonize-title"
>
  <!-- Only while open: closed, it would work out the melody and key again after every note typed. -->
  {#if app.harmonizeOpen}
  <div class="harm-panel">
    <header>
      <h2 id="harmonize-title">Write alto, tenor and bass</h2>
      <button class="harm-icon" onclick={close} aria-label="Close"><X size={18} /></button>
    </header>

    <div class="harm-body">
      {#if !melody}
        <p class="harm-note">This needs a soprano: name the top staff Soprano in Score settings, or write the melody on it.</p>
      {:else}
        <p class="harm-note">
          Under the {melody.role === 'soprano' ? 'soprano' : melody.label.toLowerCase()}, in its rhythm.
          {#if target === 'copy'}
            The score stays as it is: the parts go on a copy, “{comparing ? app.sheets.find(s => s.id === comparing.copy)?.title : `${sheet.title} (harmonised)`}”, to compare.
          {:else if replacing.length}
            It replaces the {replacing.join(', ')} the score has; Undo brings back what was there.
          {:else}
            Missing staves are added; Undo takes them away.
          {/if}
        </p>
        {#if replacing.length || comparing}
          <div class="harm-field">
            <span>Where</span>
            <div class="harm-choice small" role="group" aria-label="Where to write them">
              <button class={{ on: target === 'copy' }} aria-pressed={target === 'copy'} onclick={() => { target = 'copy'; }}>On a copy, to compare</button>
              <button class={{ on: target === 'here' }} aria-pressed={target === 'here'} onclick={() => { target = 'here'; }}>Here, replacing them</button>
            </div>
          </div>
        {/if}
        {#if comparing}
          <div class="harm-field">
            <span>Show</span>
            <div class="harm-choice small" role="group" aria-label="Which score to show">
              <button class={{ on: app.currentSheetId === comparing.copy }} aria-pressed={app.currentSheetId === comparing.copy} onclick={() => app.selectSheet(comparing!.copy)}>Harmonised</button>
              <button class={{ on: app.currentSheetId === comparing.original }} aria-pressed={app.currentSheetId === comparing.original} onclick={() => app.selectSheet(comparing!.original)}>Original</button>
            </div>
          </div>
        {/if}

        <div class="harm-choice" role="tablist" aria-label="How to write them">
          <button role="tab" class={{ on: way === 'rules' }} aria-selected={way === 'rules'} onclick={() => { way = 'rules'; error = null; }}>
            <WandSparkles size={15} /> By the rules
          </button>
          <button role="tab" class={{ on: way === 'assistant' }} aria-selected={way === 'assistant'} onclick={() => { way = 'assistant'; error = null; }}>
            <ClipboardPaste size={15} /> With an AI assistant
          </button>
        </div>

        {#if way === 'rules'}
          <section>
            <p class="harm-muted">
              On this device, at once, in hymn-book style: all four voices sing every syllable together,
              by the rules of four-part writing. No parallel fifths or octaves, the leading tone rises, phrases end on a cadence.
            </p>
            <div class="harm-field">
              <span>Key</span>
              <div class="harm-choice small" role="group" aria-label="Major or minor">
                {#each [['major', 'Major'], ['minor', 'Minor']] as [value, label] (value)}
                  <button class={{ on: chosenMode === value }} aria-pressed={chosenMode === value} onclick={() => { mode = value as HarmonyMode; }}>
                    {label}{guessed === value ? ' (guessed)' : ''}
                  </button>
                {/each}
              </div>
            </div>
            <div class="harm-field">
              <span>Style</span>
              <div class="harm-choice small" role="group" aria-label="Plain or ornamented">
                <button class={{ on: !ornamented }} aria-pressed={!ornamented} onclick={() => { ornamented = false; }}>Plain</button>
                <button class={{ on: ornamented }} aria-pressed={ornamented} onclick={() => { ornamented = true; }}>With passing notes and suspensions</button>
              </div>
            </div>
            <div class="harm-actions">
              <button class="btn harm-go" onclick={() => write(0)}><WandSparkles size={16} /> Write the parts</button>
              {#if chords.length}
                <button class="btn" onclick={() => write(variation + 1)}><Dices size={16} /> Another version</button>
              {/if}
            </div>
            {#if chords.length}
              <p class="harm-muted">Close this to see and hear it. Chords{variation ? ` (version ${variation + 1})` : ''}:</p>
              <p class="harm-chords">{chords.join(' · ')}</p>
            {/if}
          </section>
        {:else}
          <section>
            <p class="harm-muted">
              ChatGPT, Claude, Gemini or another chat assistant writes them; nothing is sent from here.
              It can take more freedom than the rules, and sometimes makes mistakes: the answer is checked before it goes in.
            </p>
            <div class="harm-field">
              <span>Style</span>
              <div class="harm-choice small" role="group" aria-label="Style">
                <button class={{ on: style === 'hymn' }} aria-pressed={style === 'hymn'} onclick={() => { style = 'hymn'; }}>Note for note (hymn)</button>
                <button class={{ on: style === 'free' }} aria-pressed={style === 'free'} onclick={() => { style = 'free'; }}>Freer lines</button>
              </div>
            </div>
            <ol class="harm-steps">
              <li>
                <button class="btn harm-go" onclick={copyRequest}><Copy size={16} /> {copied ? 'Copied: copy again' : 'Copy the request'}</button>
                {#if request && !copied}
                  <textarea class="harm-text" readonly rows="5" value={request} aria-label="The request, to copy by hand"></textarea>
                {/if}
              </li>
              <li>Paste it into the assistant, and copy its whole answer.</li>
              <li>
                <textarea class="harm-text" rows="6" bind:value={answer} placeholder="Paste the answer here" aria-label="The assistant's answer"></textarea>
                <button class="btn harm-go" disabled={!answer.trim()} onclick={useAnswer}>Use the answer</button>
              </li>
            </ol>
          </section>
        {/if}

        {#if error}
          <p class="harm-error" role="alert">{error}</p>
        {/if}
      {/if}
    </div>
  </div>
  {/if}
</dialog>

<style>
  .harm-dialog {
    width: min(560px, 100vw);
    max-width: 100vw;
    max-height: min(88dvh, 900px);
    margin: auto;
    padding: 0;
    border: 0;
    border-radius: 16px;
    background: var(--surface);
    color: var(--ink);
    box-shadow: 0 24px 60px rgb(0 0 0 / 0.25);
  }
  .harm-dialog::backdrop {
    background: rgb(10 14 17 / 0.4);
  }
  @media (max-width: 640px) {
    .harm-dialog {
      width: 100vw;
      max-height: 90dvh;
      margin: auto 0 0;
      border-radius: 16px 16px 0 0;
    }
  }
  .harm-panel {
    display: flex;
    flex-direction: column;
    max-height: inherit;
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 14px 16px 10px;
    border-bottom: 1px solid var(--line);
  }
  h2 {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
  }
  .harm-icon {
    display: grid;
    width: 38px;
    height: 38px;
    place-items: center;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--ink-2);
    cursor: pointer;
  }
  .harm-body {
    display: grid;
    gap: 14px;
    padding: 14px 16px calc(18px + env(safe-area-inset-bottom));
    overflow-y: auto;
  }
  section {
    display: grid;
    gap: 12px;
  }
  .harm-note {
    margin: 0;
    color: var(--ink-2);
    font-size: 14px;
  }
  .harm-muted {
    margin: 0;
    color: var(--ink-3);
    font-size: 13px;
  }
  .harm-choice {
    display: flex;
    gap: 3px;
    padding: 3px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--surface-2);
  }
  .harm-choice button {
    display: flex;
    flex: 1;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 42px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--ink-3);
    font: 600 13px Inter, sans-serif;
    cursor: pointer;
  }
  .harm-choice.small button {
    min-height: 36px;
    font-size: 12px;
  }
  .harm-choice button.on {
    background: var(--surface);
    color: var(--ink);
    box-shadow: 0 1px 4px rgb(18 24 29 / 0.1);
  }
  .harm-field {
    display: grid;
    gap: 4px;
  }
  .harm-field > span {
    color: var(--ink-3);
    font-size: 11px;
    font-weight: 600;
  }
  .harm-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .harm-go {
    border-color: var(--accent);
    background: var(--accent);
    color: white;
  }
  .harm-go:hover:not(:disabled) {
    background: color-mix(in oklch, var(--accent) 88%, black);
    color: white;
  }
  .harm-chords {
    margin: 0;
    font: 500 13px 'JetBrains Mono', monospace;
    line-height: 1.6;
    color: var(--ink-2);
  }
  .harm-steps {
    display: grid;
    gap: 12px;
    margin: 0;
    padding-left: 22px;
    color: var(--ink-2);
    font-size: 14px;
  }
  .harm-steps li {
    display: grid;
    gap: 8px;
    justify-items: start;
  }
  .harm-text {
    width: 100%;
    padding: 8px 10px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: white;
    color: var(--ink);
    font: 12px 'JetBrains Mono', monospace;
    resize: vertical;
  }
  .harm-error {
    margin: 0;
    padding: 8px 10px;
    border-radius: 8px;
    background: color-mix(in oklch, #b91c1c 9%, var(--surface));
    color: #991b1b;
    font-size: 13px;
  }
</style>
