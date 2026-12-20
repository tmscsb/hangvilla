<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { locateNote } from '$lib/editor';
  import { playMidi } from '$lib/audio';
  import { midi as midiInput } from '$lib/midi.svelte';
  import type { NoteName } from '$lib/music';
  import PianoKeyboard from './PianoKeyboard.svelte';
  import NoteIcon from './NoteIcon.svelte';
  import ChevronsUp from '@lucide/svelte/icons/chevrons-up';
  import ChevronsDown from '@lucide/svelte/icons/chevrons-down';
  import Piano from '@lucide/svelte/icons/piano';
  import CaseUpper from '@lucide/svelte/icons/case-upper';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';

  type Mode = 'letters' | 'piano' | 'hidden';

  interface Props {
    phone: boolean;
  }

  let { phone }: Props = $props();

  const stored = typeof localStorage !== 'undefined' ? localStorage.getItem('hangvilla-entry') : null;
  let mode = $state<Mode | null>(stored === 'letters' || stored === 'piano' || stored === 'hidden' ? stored : null);

  const effectiveMode = $derived<Mode>(mode ?? (phone ? 'letters' : 'piano'));

  function setMode(next: Mode): void {
    mode = next;
    try { localStorage.setItem('hangvilla-entry', next); } catch { /* optional */ }
  }

  const LETTERS: NoteName[] = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];

  const marked = $derived.by(() => {
    const location = locateNote(app.currentSheet, app.focusNoteId);
    if (!location || location.note.isRest) return [] as number[];
    return [app.notePitchMidi(location.note)];
  });

  function previewFocus(): void {
    const location = locateNote(app.currentSheet, app.focusNoteId);
    if (location && !location.note.isRest) playMidi(app.notePitchMidi(location.note), 0.5);
  }

  function letter(name: NoteName): void {
    app.enterLetter(name);
    previewFocus();
  }

  function pianoKey(value: number, event: PointerEvent): void {
    playMidi(value, 0.6);
    app.enterMidi(value, { chord: event.shiftKey });
  }

  $effect(() => {
    void midiInput.init();
    const offOn = midiInput.onNoteOn(value => {
      if (app.traceOpen || app.lyricEditing) return;
      playMidi(value, 0.6);
      app.enterMidi(value);
    });
    return () => { offOn(); };
  });
</script>

<div class="entry" class:phone>
  {#if effectiveMode === 'letters'}
    <div class="letters" role="group" aria-label="Enter notes by name">
      {#each LETTERS as name (name)}
        <button class="letter" onclick={() => letter(name)} aria-label={`Enter ${name}`}>{name}</button>
      {/each}
      <button class="letter side" onclick={() => app.enterRest()} aria-label="Enter rest"><NoteIcon kind="rest" size={22} /></button>
      <div class="octave">
        <button onclick={() => { app.transposeFocus(12); previewFocus(); }} aria-label="Octave up"><ChevronsUp size={18} /></button>
        <button onclick={() => { app.transposeFocus(-12); previewFocus(); }} aria-label="Octave down"><ChevronsDown size={18} /></button>
      </div>
    </div>
  {:else if effectiveMode === 'piano'}
    <PianoKeyboard onKeyPress={pianoKey} {marked} compact={phone} />
  {/if}

  <div class="switcher" role="group" aria-label="Input method">
    {#if phone}
      {#if effectiveMode === 'letters'}
        <button onclick={() => setMode('piano')} title="Piano" aria-label="Show piano"><Piano size={16} /></button>
      {:else}
        <button onclick={() => setMode('letters')} title="Letter pad" aria-label="Show letter pad"><CaseUpper size={16} /></button>
      {/if}
      {#if effectiveMode !== 'hidden'}
        <button onclick={() => setMode('hidden')} title="Hide input" aria-label="Hide input"><ChevronDown size={16} /></button>
      {/if}
    {:else}
      <button class:on={effectiveMode === 'letters'} onclick={() => setMode('letters')} title="Letter pad" aria-label="Letter pad"><CaseUpper size={16} /></button>
      <button class:on={effectiveMode === 'piano'} onclick={() => setMode('piano')} title="Piano" aria-label="Piano"><Piano size={16} /></button>
      <button class:on={effectiveMode === 'hidden'} onclick={() => setMode('hidden')} title="Hide input" aria-label="Hide input"><ChevronDown size={16} /></button>
    {/if}
    {#if midiInput.connected}<span class="midi" title={midiInput.deviceName ?? ''}>MIDI</span>{/if}
  </div>
</div>

<style>
  .entry {
    display: flex;
    align-items: flex-end;
    gap: 8px;
    padding: 6px 10px 8px;
  }

  .entry > :global(:first-child:not(.switcher)) {
    flex: 1;
    min-width: 0;
  }

  .letters {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr)) minmax(0, 1fr) 44px;
    gap: 5px;
  }

  .letter {
    height: 52px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--surface);
    box-shadow: 0 1px 0 color-mix(in oklch, var(--line) 80%, transparent);
    color: var(--ink);
    font: 600 20px 'Crimson Pro', Georgia, serif;
    cursor: pointer;
    touch-action: manipulation;
  }

  .letter:active {
    background: color-mix(in oklch, var(--accent) 16%, var(--surface));
    transform: translateY(1px);
  }

  .letter.side {
    display: grid;
    place-items: center;
    color: var(--ink-2);
  }

  .octave {
    display: grid;
    grid-template-rows: 1fr 1fr;
    gap: 4px;
  }

  .octave button {
    display: grid;
    place-items: center;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    color: var(--ink-2);
    touch-action: manipulation;
  }

  .switcher {
    display: flex;
    flex-direction: column;
    flex: none;
    gap: 3px;
  }

  .entry:has(.switcher:first-child) {
    justify-content: flex-end;
  }

  .entry:has(.switcher:first-child) .switcher {
    flex-direction: row;
  }

  .switcher button {
    display: grid;
    width: 30px;
    height: 26px;
    place-items: center;
    border: 1px solid var(--line);
    border-radius: 7px;
    background: var(--surface);
    color: var(--ink-3);
    cursor: pointer;
  }

  .switcher button.on {
    border-color: var(--ink-2);
    color: var(--ink);
  }

  .midi {
    color: #15803d;
    font: 700 9px Inter, sans-serif;
    text-align: center;
  }

  .phone .switcher button {
    width: 34px;
    height: 22px;
  }

  .phone .letter {
    height: 48px;
    font-size: 19px;
  }

  .phone .letters {
    grid-template-columns: repeat(7, minmax(0, 1fr)) minmax(0, 1fr) 40px;
    gap: 4px;
  }
</style>
