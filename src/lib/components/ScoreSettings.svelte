<script lang="ts">
  import type { PartNameStyle } from '$lib/musicxml';
  import { app } from '$lib/state.svelte';
  import { changesAt } from '$lib/bar-changes';
  import {
    CHOIR_VOICES, CHOIR_VOICE_LABELS, CLEF_LABELS, KEY_SIGNATURES, TIME_SIGNATURES, staffLabel, timeSignatureFromKey, timeSignatureKey, timeSignatureLabel,
    type ChoirVoice, type Clef, type TimeSignature,
  } from '$lib/music';
  import { measureCount } from '$lib/editor';
  import { pickupBeats, type SharedLyrics } from '$lib/music';

  /** Upbeat lengths that fit a bar: 1 … (n−1) of the time signature's beat unit. */
  function pickupOptions(ts: TimeSignature): Array<{ beats: number; label: string }> {
    if (!ts) return [];
    const unit = 4 / ts[1];
    const name = ts[1] === 8 ? 'eighth' : ts[1] === 2 ? 'half' : ts[1] === 16 ? 'sixteenth' : 'beat';
    return Array.from({ length: Math.max(0, ts[0] - 1) }, (_, index) => {
      const count = index + 1;
      return { beats: count * unit, label: `${count} ${name}${count === 1 ? '' : 's'}` };
    });
  }
  import { staffHasVoice2 } from '$lib/parts';
  import X from '@lucide/svelte/icons/x';
  import ArrowUp from '@lucide/svelte/icons/arrow-up';
  import ArrowDown from '@lucide/svelte/icons/arrow-down';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import Merge from '@lucide/svelte/icons/merge';
  import Split from '@lucide/svelte/icons/split';
  import Plus from '@lucide/svelte/icons/plus';
  import WandSparkles from '@lucide/svelte/icons/wand-sparkles';
  import FileSliders from '@lucide/svelte/icons/file-sliders';

  const sheet = $derived(app.currentSheet);
  /** The bars, as people count them, where the key, time or tempo changes. */
  const changeBars = $derived(sheet.staves[0]?.measures.flatMap((_, index) => (['key', 'time', 'tempo'] as const).some(kind => changesAt(sheet, kind, index)) ? [index + 1] : []) ?? []);
  const canUseTwoStaves = $derived(sheet.staves.map(staff => staffHasVoice2(staff) ? null : staff.choirVoice).join() === 'soprano,alto,tenor,bass');
  const LYRIC_PLACES: Array<[SharedLyrics | null, string]> = [[null, 'Under every part'], ['between', 'Once, between'], ['between-and-below', 'Between and bottom']];
  const CLEFS: Clef[] = ['treble', 'treble8', 'bass'];
  let dialogEl = $state<HTMLDialogElement | null>(null);

  $effect(() => {
    if (!dialogEl) return;
    if (app.scoreSettingsOpen && !dialogEl.open) dialogEl.showModal();
    if (!app.scoreSettingsOpen && dialogEl.open) dialogEl.close();
  });

  function close(): void {
    app.scoreSettingsOpen = false;
  }

  function hasVoice2(staffIndex: number): boolean {
    const staff = sheet.staves[staffIndex];
    return !!staff && staffHasVoice2(staff);
  }

  function voiceValue(value: string): ChoirVoice | null {
    return (CHOIR_VOICES as string[]).includes(value) ? value as ChoirVoice : null;
  }
</script>

<dialog
  bind:this={dialogEl}
  class="sheet-dialog"
  onclose={close}
  onclick={(event) => { if (event.target === dialogEl) close(); }}
  aria-labelledby="score-settings-title"
>
  <!-- Only while open: closed, it would follow every note typed. -->
  {#if app.scoreSettingsOpen}
  <div class="panel">
    <header>
      <h2 id="score-settings-title">Score settings</h2>
      <button class="close" onclick={close} aria-label="Close"><X size={18} /></button>
    </header>

    <div class="body">
      <section>
        <label class="field full">
          <span>Title</span>
          <input
            value={sheet.title}
            onchange={(event) => app.renameSheet(sheet.id, (event.currentTarget as HTMLInputElement).value.trim() || 'Untitled')}
          />
        </label>
        <div class="grid two">
          <label class="field">
            <span>Music by</span>
            <input value={sheet.composer ?? ''} maxlength="60" onchange={(event) => app.setCredit('composer', event.currentTarget.value)} />
          </label>
          <label class="field">
            <span>Words by</span>
            <input value={sheet.lyricist ?? ''} maxlength="60" onchange={(event) => app.setCredit('lyricist', event.currentTarget.value)} />
          </label>
        </div>
        <div class="grid">
          <label class="field">
            <span>Time</span>
            <select
              value={timeSignatureKey(sheet.timeSignature)}
              onchange={(event) => app.setTimeSignature(timeSignatureFromKey((event.currentTarget as HTMLSelectElement).value))}
            >
              {#each TIME_SIGNATURES as ts (timeSignatureKey(ts))}
                <option value={timeSignatureKey(ts)}>{timeSignatureLabel(ts)}</option>
              {/each}
            </select>
          </label>
          <label class="field">
            <span title="Changes the signature only; to move the notes too, transpose">Key signature</span>
            <select value={sheet.keySignature} onchange={(event) => app.setKeySignature(Number((event.currentTarget as HTMLSelectElement).value))}>
              {#each KEY_SIGNATURES as key (key.value)}
                <option value={key.value}>{key.label}</option>
              {/each}
            </select>
          </label>
          <label class="field">
            <span>Pickup bar</span>
            <select disabled={!sheet.timeSignature} value={String(pickupBeats(sheet))} onchange={(event) => app.setPickup(Number((event.currentTarget as HTMLSelectElement).value))}>
              <option value="0">None</option>
              {#each pickupOptions(sheet.timeSignature) as option (option.beats)}
                <option value={String(option.beats)}>{option.label}</option>
              {/each}
            </select>
          </label>
          <label class="field">
            <span>Tempo ♩</span>
            <input type="number" min="20" max="300" inputmode="numeric" value={sheet.tempo} onchange={(event) => app.setTempo(Number((event.currentTarget as HTMLInputElement).value))} />
          </label>
        </div>
        {#if changeBars.length}
          <p class="muted changes-note">These are what the score opens with. It changes at {changeBars.length === 1 ? 'bar' : 'bars'} {changeBars.join(', ')}: select a bar and open Marks.</p>
        {/if}
        <div class="row-actions">
          <span class="muted">Transpose all, key included</span>
          <button class="btn btn-small" onclick={() => app.transposeScore(-1)} aria-label="Down a semitone">−1</button>
          <button class="btn btn-small" onclick={() => app.transposeScore(1)} aria-label="Up a semitone">+1</button>
          <select class="to-key" aria-label="Transpose to a key" value="" onchange={(event) => { const { value } = event.currentTarget; event.currentTarget.value = ''; if (value) app.transposeToKey(Number(value)); }}>
            <option value="" disabled>To key…</option>
            {#each KEY_SIGNATURES.filter(key => key.value !== sheet.keySignature) as key (key.value)}
              <option value={String(key.value)}>{key.label}</option>
            {/each}
          </select>
          <button class="btn btn-small" onclick={() => app.transposeScore(-12)}>−8va</button>
          <button class="btn btn-small" onclick={() => app.transposeScore(12)}>+8va</button>
          <span class="muted push">{measureCount(sheet)} measures</span>
        </div>
      </section>

      <section>
        <h3>Staves</h3>
        <p class="muted small">Every staff is a part sung at the same time. Merge two parts onto one staff (e.g. S+A) as voice 1 / voice 2.</p>
        <ul class="staves">
          {#each sheet.staves as staff, index (staff.id)}
            <li>
              <div class="staff-head">
                <span class="staff-num">{index + 1}</span>
                <input
                  class="name"
                  value={staff.name ?? ''}
                  placeholder={staffLabel({ choirVoice: staff.choirVoice }, index)}
                  onchange={(event) => app.updateStaff(staff.id, { name: (event.currentTarget as HTMLInputElement).value })}
                  aria-label={`Name of staff ${index + 1}`}
                />
                <button class="icon" disabled={index === 0} onclick={() => app.moveStaff(staff.id, -1)} aria-label="Move up"><ArrowUp size={15} /></button>
                <button class="icon" disabled={index === sheet.staves.length - 1} onclick={() => app.moveStaff(staff.id, 1)} aria-label="Move down"><ArrowDown size={15} /></button>
                <button class="icon danger" disabled={sheet.staves.length <= 1} onclick={() => { if (confirm(`Remove ${staffLabel(staff, index)} and its notes?`)) app.removeStaff(staff.id); }} aria-label="Remove staff"><Trash2 size={15} /></button>
              </div>
              <div class="staff-fields">
                <label class="field">
                  <span>{hasVoice2(index) ? 'Voice 1 part' : 'Part'}</span>
                  <select value={staff.choirVoice ?? ''} onchange={(event) => app.updateStaff(staff.id, { choirVoice: voiceValue((event.currentTarget as HTMLSelectElement).value) })}>
                    <option value="">—</option>
                    {#each CHOIR_VOICES as voice (voice)}<option value={voice}>{CHOIR_VOICE_LABELS[voice]}</option>{/each}
                  </select>
                </label>
                <label class="field">
                  <span>Clef</span>
                  <select value={staff.clef} onchange={(event) => app.updateStaff(staff.id, { clef: (event.currentTarget as HTMLSelectElement).value as Clef })}>
                    {#each CLEFS as clef (clef)}<option value={clef}>{CLEF_LABELS[clef]}</option>{/each}
                  </select>
                </label>
                {#if hasVoice2(index)}
                  <label class="field">
                    <span>Voice 2 part</span>
                    <select value={staff.voice2ChoirVoice ?? ''} onchange={(event) => app.updateStaff(staff.id, { voice2ChoirVoice: voiceValue((event.currentTarget as HTMLSelectElement).value) })}>
                      <option value="">—</option>
                      {#each CHOIR_VOICES as voice (voice)}<option value={voice}>{CHOIR_VOICE_LABELS[voice]}</option>{/each}
                    </select>
                  </label>
                {/if}
              </div>
              <div class="row-actions">
                {#if hasVoice2(index)}
                  <button class="btn btn-small" onclick={() => app.splitVoices(staff.id)}><Split size={14} /> Split voices into two staves</button>
                {:else if index < sheet.staves.length - 1}
                  <button class="btn btn-small" onclick={() => app.mergeWithNextAsVoices(staff.id)}><Merge size={14} /> Merge with {staffLabel(sheet.staves[index + 1], index + 1)} as voices</button>
                {/if}
              </div>
            </li>
          {/each}
        </ul>
        <div class="row-actions">
          <button class="btn" onclick={() => app.addStaff()}><Plus size={15} /> Add staff</button>
          <button class="btn" onclick={() => { close(); app.harmonizeOpen = true; }} title="Write alto, tenor and bass under the soprano"><WandSparkles size={15} /> Write alto, tenor, bass</button>
          {#if canUseTwoStaves}
            <button class="btn" onclick={() => app.choirOnTwoStaves()} title="Soprano + Alto on the top staff, Tenor + Bass on the bottom one"><Merge size={15} /> Choir on two staves</button>
          {/if}
        </div>
        <div class="field full lyric-place">
          <span>Lyrics</span>
          <div class="choice" role="group" aria-label="Where the lyrics are printed">
            {#each LYRIC_PLACES as [value, label] (label)}
              <button class={{ on: (sheet.sharedLyrics ?? null) === value }} aria-pressed={(sheet.sharedLyrics ?? null) === value} onclick={() => app.setSharedLyrics(value)}>{label}</button>
            {/each}
          </div>
          <span class="muted small">When every part sings the same words, print them once: under the top staff, which with two staves is between them, or there and under the bottom staff too.</span>
        </div>
      </section>

      <section>
        <h3>View</h3>
        <div class="row-actions">
          <button class="btn" onclick={() => { close(); app.pageSettingsOpen = true; }}><FileSliders size={15} /> Page layout: margins, sizes, gaps</button>
        </div>
        <div class="field full">
          <span>Voice names before the staves (screen and print)</span>
          <div class="choice" role="group" aria-label="Voice names">
            {#each [['full', 'Soprano, Alto…'], ['letters', 'S, A, T, B'], ['none', 'None']] as [value, label] (value)}
              <button class={{ on: app.partNames === value }} aria-pressed={app.partNames === value} onclick={() => app.setPartNames(value as PartNameStyle)}>{label}</button>
            {/each}
          </div>
        </div>
        <label class="check">
          <input type="checkbox" checked={app.pianoVisible} onchange={(event) => app.setPianoVisible(event.currentTarget.checked)} />
          <span>Show the note keys at the bottom</span>
        </label>
      </section>
    </div>
  </div>
  {/if}
</dialog>

<style>
  .choice {
    display: flex;
    gap: 3px;
    padding: 3px;
    border: 1px solid var(--line);
    border-radius: 9px;
    background: var(--surface-2);
  }

  .choice button {
    flex: 1;
    min-height: 38px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--ink-3);
    font: 600 12px Inter, sans-serif;
  }

  .choice button.on {
    background: var(--surface);
    color: var(--ink);
    box-shadow: 0 1px 4px rgb(18 24 29 / 0.1);
  }

  .lyric-place {
    margin-top: 12px;
  }

  .check {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 10px;
    color: var(--ink-2);
    font-size: 13px;
  }

  .sheet-dialog {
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

  .sheet-dialog::backdrop {
    background: rgb(10 14 17 / 0.4);
  }

  @media (max-width: 640px) {
    .sheet-dialog {
      width: 100vw;
      max-height: 90dvh;
      margin: auto 0 0;
      border-radius: 16px 16px 0 0;
    }
  }


  .panel {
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

  h3 {
    margin: 0 0 4px;
    font-size: 13px;
    font-weight: 700;
  }

  .close,
  .icon {
    display: grid;
    width: 34px;
    height: 34px;
    place-items: center;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--ink-2);
    cursor: pointer;
  }

  .icon:disabled {
    opacity: 0.3;
  }

  .icon.danger:hover:not(:disabled) {
    color: #b91c1c;
  }

  .body {
    display: grid;
    gap: 18px;
    padding: 14px 16px calc(18px + env(safe-area-inset-bottom));
    overflow-y: auto;
  }

  section {
    display: grid;
    gap: 10px;
  }

  .grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
  }

  .grid.two {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .to-key {
    height: 32px;
    padding: 0 8px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: white;
    color: var(--ink-2);
    font: 600 12px Inter, sans-serif;
  }

  .field {
    display: grid;
    gap: 4px;
    min-width: 0;
  }

  .field span {
    color: var(--ink-3);
    font-size: 11px;
    font-weight: 600;
  }

  .field input,
  .field select,
  .name {
    width: 100%;
    height: 38px;
    padding: 0 10px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: white;
    color: var(--ink);
    font-size: 14px;
  }

  .row-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }

  .muted {
    color: var(--ink-3);
    font-size: 12px;
  }

  .changes-note {
    margin: 10px 0 0;
  }

  .small {
    margin: 0;
  }

  .push {
    margin-left: auto;
  }

  .staves {
    display: grid;
    gap: 10px;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .staves li {
    display: grid;
    gap: 8px;
    padding: 10px;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--bg);
  }

  .staff-head {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .staff-num {
    display: grid;
    width: 24px;
    height: 24px;
    flex: none;
    place-items: center;
    border-radius: 999px;
    background: var(--ink);
    color: white;
    font-size: 11px;
    font-weight: 700;
  }

  .name {
    flex: 1;
    min-width: 0;
  }

  .staff-fields {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
    gap: 8px;
  }

  /* Fingertip-sized: these come after the rules they change. */
  @media (pointer: coarse) {
    .close,
    .icon {
      width: 40px;
      height: 40px;
    }

    .to-key {
      height: 38px;
      font-size: 13px;
    }
  }
</style>
