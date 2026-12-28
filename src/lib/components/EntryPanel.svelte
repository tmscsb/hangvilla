<script lang="ts">
  import { readChoice, writePref } from '$lib/prefs';
  import { app } from '$lib/state.svelte';
  import { locateNote, midiOf } from '$lib/editor';
  import { entryKey, keyOfNote, referenceMidi } from '$lib/entry';
  import { keyHint } from '$lib/key-hint';
  import { nearestPitchForLetter } from '$lib/music';
  import { drawnClef } from '$lib/parts';
  import StaffHint from './StaffHint.svelte';
  import Music from '@lucide/svelte/icons/music';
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

  const stored = readChoice('entry', ['letters', 'piano', 'hidden', ''] as const, '');
  let mode = $state<Mode | null>(stored || null);

  const effectiveMode = $derived<Mode>(mode ?? (phone ? 'letters' : 'piano'));

  function setMode(next: Mode): void {
    mode = next;
    writePref('entry', next);
  }

  const LETTERS: NoteName[] = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];

  const marked = $derived.by(() => {
    const location = locateNote(app.currentSheet, app.focusNoteId);
    if (!location || location.note.isRest) return [] as number[];
    return [midiOf(location.note, keyOfNote(app.currentSheet, location.note.id))];
  });

  /** Clef of the staff being written in, when key hints are on. */
  const hintClef = $derived(app.keyHints && app.activeStaff ? drawnClef(app.activeStaff) : null);

  /** Where each letter key would put its note right now, in the current staff's clef. */
  const letterHints = $derived.by(() => {
    if (!hintClef) return null;
    const state = app.entryState;
    const key = entryKey(state);
    const reference = referenceMidi(state);
    return Object.fromEntries(LETTERS.map(name => [name, keyHint(nearestPitchForLetter(name, reference, key).midi, hintClef, key)]));
  });

  function letter(name: NoteName): void {
    app.run({ kind: 'letter', name });
  }

  function pianoKey(value: number, event: PointerEvent): void {
    app.run({ kind: 'midi', midi: value, chord: event.shiftKey });
  }

  $effect(() => {
    void midiInput.init();
    const offOn = midiInput.onNoteOn(value => {
      if (app.traceOpen || app.lyricEditing) return;
      app.run({ kind: 'midi', midi: value });
    });
    return () => { offOn(); };
  });
</script>

<div class={['entry', { phone }]}>
  {#if effectiveMode === 'letters'}
    <div class="letters" role="group" aria-label="Enter notes by name">
      {#each LETTERS as name (name)}
        {const hint = $derived(letterHints?.[name])}
        <button class={['letter', { hinted: !!letterHints }]} onclick={() => letter(name)} aria-label={`Enter ${name}`}>
          <span>{name}</span>
          {#if hint}<StaffHint {hint} width={24} height={34} />{/if}
        </button>
      {/each}
      <button class="letter side" onclick={() => app.run({ kind: 'rest' })} aria-label="Enter rest"><NoteIcon kind="rest" size={22} /></button>
      <div class="octave">
        <button onclick={() => app.run({ kind: 'transpose', semitones: 12 })} aria-label="Octave up"><ChevronsUp size={18} /></button>
        <button onclick={() => app.run({ kind: 'transpose', semitones: -12 })} aria-label="Octave down"><ChevronsDown size={18} /></button>
      </div>
    </div>
  {:else if effectiveMode === 'piano'}
    <PianoKeyboard onKeyPress={pianoKey} {marked} compact={phone} {hintClef} keySignature={entryKey(app.entryState)} />
  {/if}

  <div class="switcher" role="group" aria-label="Input method">
    {#if phone}
      {#if effectiveMode === 'letters'}
        <button onclick={() => setMode('piano')} title="Piano" aria-label="Show piano"><Piano size={16} /></button>
      {:else}
        <button onclick={() => setMode('letters')} title="Letter pad" aria-label="Show letter pad"><CaseUpper size={16} /></button>
      {/if}
      <!-- No hide button here: the Hide keys tab above does that on a phone. -->
    {:else}
      <button class={{ on: effectiveMode === 'letters' }} onclick={() => setMode('letters')} title="Letter pad" aria-label="Letter pad"><CaseUpper size={16} /></button>
      <button class={{ on: effectiveMode === 'piano' }} onclick={() => setMode('piano')} title="Piano" aria-label="Piano"><Piano size={16} /></button>
      <button class={{ on: effectiveMode === 'hidden' }} onclick={() => setMode('hidden')} title="Hide input" aria-label="Hide input"><ChevronDown size={16} /></button>
    {/if}
    {#if effectiveMode !== 'hidden'}
      <button class={{ on: app.keyHints }} onclick={() => app.setKeyHints(!app.keyHints)} title="Show where each key is written on the staff" aria-label="Staff hints on keys" aria-pressed={app.keyHints}><Music size={15} /></button>
    {/if}
    {#if midiInput.supported && !phone}
      <button
        class={['midi', { on: midiInput.enabled, live: midiInput.connected }]}
        onclick={() => midiInput.setEnabled(!midiInput.enabled)}
        title={midiInput.connected ? `MIDI keyboard: ${midiInput.deviceName}` : midiInput.enabled ? 'MIDI is on: no keyboard found' : 'Enter notes from a MIDI keyboard'}
        aria-label="MIDI keyboard"
        aria-pressed={midiInput.enabled}
      >MIDI</button>
    {/if}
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

  .letter.hinted {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0;
    height: 70px;
    line-height: 1;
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

  .switcher button.midi {
    padding: 0;
    font: 700 9px Inter, sans-serif;
  }

  .switcher button.midi.live {
    border-color: #15803d;
    color: #15803d;
  }

  /* Two buttons as big as the octave ones beside the keys (MIDI is in the ⋮ menu on a phone). */
  .phone .switcher {
    align-self: stretch;
    display: grid;
    grid-auto-rows: minmax(0, 1fr);
    gap: 4px;
  }

  .phone .switcher button {
    width: 40px;
    height: auto;
    min-height: 31px;
  }

  .phone:has(.switcher:first-child) .switcher {
    grid-auto-flow: column;
  }

  .phone .letter {
    height: 48px;
    font-size: 19px;
  }

  .phone .letter.hinted {
    height: 66px;
  }

  .phone .letters {
    grid-template-columns: repeat(7, minmax(0, 1fr)) minmax(0, 1fr) 40px;
    gap: 4px;
  }
</style>
