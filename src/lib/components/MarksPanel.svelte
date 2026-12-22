<script lang="ts">
  /**
   * Dynamics, marks, slurs, words and bar signs for what is selected. Takes the place of the
   * note keys in the dock, so on a phone the score stays in view above it.
   */
  import { app } from '$lib/state.svelte';
  import { hasMark, hasSpan, selectedDynamic, selectedText } from '$lib/expression';
  import type { Dynamic, Mark } from '$lib/music';
  import NoteIcon from './NoteIcon.svelte';
  import X from '@lucide/svelte/icons/x';

  const DYNAMIC_KEYS: Array<{ value: Dynamic; label: string }> = [
    { value: 'pp', label: 'Pianissimo: very soft' },
    { value: 'p', label: 'Piano: soft' },
    { value: 'mp', label: 'Mezzo piano: rather soft' },
    { value: 'mf', label: 'Mezzo forte: rather loud' },
    { value: 'f', label: 'Forte: loud' },
    { value: 'ff', label: 'Fortissimo: very loud' },
  ];
  const MARK_KEYS: Array<{ value: Mark; label: string; key?: string }> = [
    { value: 'fermata', label: 'Fermata: hold (on the last note selected)', key: 'H' },
    { value: 'breath', label: 'Breath (after the last note selected)', key: ',' },
    { value: 'staccato', label: 'Staccato: short', key: 'Shift+S' },
    { value: 'tenuto', label: 'Tenuto: held full', key: 'Shift+N' },
    { value: 'accent', label: 'Accent', key: 'Shift+V' },
  ];
  const WORDS = ['rit.', 'a tempo', 'Solo', 'Tutti', 'Refrain', 'Fine', 'D.C. al Fine'];

  const parts = $derived(app.selectedParts);
  const ready = $derived(parts.length > 0);
  const dynamic = $derived(selectedDynamic(parts));
  const words = $derived(selectedText(parts));
  const bars = $derived(app.barsInHand);
  const barList = $derived(app.currentSheet.staves[0]?.measures.slice(bars.from, bars.to + 1) ?? []);
  const barLabel = $derived(bars.from === bars.to ? `Bar ${bars.from + 1}` : `Bars ${bars.from + 1}–${bars.to + 1}`);
  const endingOn = (ending: number) => barList.length > 0 && barList.every(bar => bar.ending === ending);

  function write(text: string): void {
    app.run({ kind: 'text', text });
  }
</script>

<div class="marks" role="group" aria-label="Marks and dynamics">
  {#if !ready}
    <p class="marks-hint">Tap a note or a bar with notes, then choose what to put on it. “Select more” takes several.</p>
  {/if}

  <div class="marks-set" role="group" aria-label="Dynamics">
    <span class="marks-title">Dynamics</span>
    {#each DYNAMIC_KEYS as { value, label } (value)}
      <button class="mark-key" class:on={dynamic === value} aria-pressed={dynamic === value} disabled={!ready} onclick={() => app.run({ kind: 'dynamic', dynamic: value })} title={label} aria-label={label}><NoteIcon kind={value} size={24} /></button>
    {/each}
    <button class="mark-key" class:on={hasSpan(app.currentSheet, parts, 'hairpin', 'cresc')} disabled={!ready} onclick={() => app.run({ kind: 'hairpin', hairpin: 'cresc' })} title="Getting louder, over the selected notes (<)" aria-label="Crescendo"><NoteIcon kind="cresc" size={24} /></button>
    <button class="mark-key" class:on={hasSpan(app.currentSheet, parts, 'hairpin', 'dim')} disabled={!ready} onclick={() => app.run({ kind: 'hairpin', hairpin: 'dim' })} title="Getting softer, over the selected notes (>)" aria-label="Diminuendo"><NoteIcon kind="dim" size={24} /></button>
  </div>

  <div class="marks-set" role="group" aria-label="On the notes">
    <span class="marks-title">Notes</span>
    <button class="mark-key" class:on={hasSpan(app.currentSheet, parts, 'slur')} disabled={!ready} onclick={() => app.run({ kind: 'slur' })} title="Slur over the selected notes, or to the next note (S)" aria-label="Slur"><NoteIcon kind="slur" size={24} /></button>
    {#each MARK_KEYS as { value, label, key } (value)}
      <button class="mark-key" class:on={hasMark(parts, value)} aria-pressed={hasMark(parts, value)} disabled={!ready} onclick={() => app.run({ kind: 'mark', mark: value })} title={key ? `${label} (${key})` : label} aria-label={label}><NoteIcon kind={value} size={24} /></button>
    {/each}
    <button class="mark-key wide" disabled={!ready} onclick={() => app.run({ kind: 'respell' })} title="The same sound with the other letter (J)" aria-label="Respell: F sharp as G flat">♯ ⇄ ♭</button>
  </div>

  <div class="marks-set" role="group" aria-label="Bar signs">
    <span class="marks-title">{barLabel}</span>
    <button class="mark-key" class:on={!!barList[0]?.repeatStart} aria-pressed={!!barList[0]?.repeatStart} onclick={() => app.toggleRepeat('start')} title="Repeat from here" aria-label="Repeat starts here"><NoteIcon kind="repeatStart" size={24} /></button>
    <button class="mark-key" class:on={!!barList.at(-1)?.repeatEnd} aria-pressed={!!barList.at(-1)?.repeatEnd} onclick={() => app.toggleRepeat('end')} title="Repeat back" aria-label="Repeat ends here"><NoteIcon kind="repeatEnd" size={24} /></button>
    <button class="mark-key ending" class:on={endingOn(1)} aria-pressed={endingOn(1)} onclick={() => app.toggleEnding(1)} title="First ending: played the first time only" aria-label="First ending"><span>1.</span></button>
    <button class="mark-key ending" class:on={endingOn(2)} aria-pressed={endingOn(2)} onclick={() => app.toggleEnding(2)} title="Second ending: played the second time" aria-label="Second ending"><span>2.</span></button>
    <button class="mark-key" class:on={!!barList.at(-1)?.doubleBar} aria-pressed={!!barList.at(-1)?.doubleBar} onclick={() => app.toggleDoubleBar()} title="Double bar line: a new section follows" aria-label="Double bar line"><NoteIcon kind="doubleBar" size={24} /></button>
  </div>

  <div class="marks-set words" role="group" aria-label="Words above the staff">
    <span class="marks-title">Words</span>
    <span class="words-field">
      <input
        type="text"
        maxlength="60"
        value={words}
        disabled={!ready}
        placeholder="Above the staff…"
        aria-label="Words above the staff"
        enterkeyhint="done"
        onchange={event => write(event.currentTarget.value)}
        onkeydown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}
      />
      {#if words}<button class="words-clear" onclick={() => write('')} aria-label="Remove the words"><X size={16} /></button>{/if}
    </span>
    {#each WORDS as word (word)}
      <button class="mark-key wide" class:on={words === word} aria-pressed={words === word} disabled={!ready} onclick={() => write(words === word ? '' : word)}>{word}</button>
    {/each}
  </div>
</div>

<style>
  .marks {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 18px;
    max-height: min(42dvh, 320px);
    padding: 8px 10px 10px;
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  .marks-hint {
    flex-basis: 100%;
    margin: 0;
    color: var(--ink-3);
    font: 500 12px/1.4 Inter, sans-serif;
  }

  .marks-set {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
  }

  .marks-title {
    min-width: 58px;
    color: var(--ink-3);
    font: 600 11px Inter, sans-serif;
  }

  .mark-key {
    display: inline-grid;
    min-width: 38px;
    height: 38px;
    padding: 0 5px;
    place-items: center;
    border: 1px solid var(--line);
    border-radius: 9px;
    background: var(--surface);
    color: var(--ink);
    font: 600 12px Inter, sans-serif;
    white-space: nowrap;
    cursor: pointer;
    touch-action: manipulation;
  }

  .mark-key:hover:not(:disabled, .on) {
    background: var(--surface-2);
  }

  .mark-key.wide {
    padding: 0 10px;
  }

  .mark-key.on {
    border-color: var(--accent);
    background: var(--accent);
    color: white;
  }

  .mark-key:disabled {
    opacity: 0.35;
    cursor: default;
  }

  .ending span {
    padding: 2px 8px 6px 4px;
    border-top: 1.5px solid currentColor;
    border-left: 1.5px solid currentColor;
    font: 600 12px 'Crimson Pro', Georgia, serif;
  }

  .words-field {
    position: relative;
    flex: 0 1 200px;
    min-width: 150px;
  }

  .words-field input {
    width: 100%;
    height: 38px;
    padding: 0 34px 0 10px;
    border: 1px solid var(--line);
    border-radius: 9px;
    background: white;
    color: var(--ink);
    font: 500 16px 'Crimson Pro', Georgia, serif; /* 16px: phones do not zoom into the field */
  }

  .words-field input:focus-visible {
    outline-offset: -2px; /* the row cuts off what is outside it */
  }

  .words-field input:disabled {
    opacity: 0.5;
  }

  .words-clear {
    position: absolute;
    top: 0;
    right: 0;
    display: grid;
    width: 34px;
    height: 38px;
    place-items: center;
    border: 0;
    background: transparent;
    color: var(--ink-3);
  }

  /* A phone: one set under the other, each set one row that scrolls sideways when it is long. */
  @media (max-width: 699px) {
    .marks {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 6px;
      padding: 8px 8px 10px;
    }

    .marks-set {
      flex-wrap: nowrap;
      overflow-x: auto;
      scrollbar-width: none;
    }

    .marks-set::-webkit-scrollbar {
      display: none;
    }

    .marks-title {
      display: none;
    }

    .mark-key {
      flex: 1 0 36px;
      min-width: 36px;
      height: 42px;
    }

    .mark-key.wide {
      flex: none;
    }

    .words-field {
      flex: 1 0 170px;
    }

    .words-field input,
    .words-clear {
      height: 42px;
    }
  }

  /* A phone on its side: one strip, so that there is still a score above it. */
  @media (max-height: 499px) {
    .marks {
      display: flex;
      flex-wrap: nowrap;
      gap: 14px;
      padding: 6px 8px;
      overflow: auto hidden;
      scrollbar-width: none;
    }

    .marks::-webkit-scrollbar {
      display: none;
    }

    .marks-hint {
      flex: none;
      align-self: center;
      max-width: 240px;
    }

    .marks-set {
      flex: none;
      flex-wrap: nowrap;
      overflow: visible;
    }

    .marks-title {
      display: none;
    }

    .mark-key {
      flex: none;
      min-width: 42px;
    }

    .words-field {
      flex: none;
      width: 190px;
    }
  }
</style>
