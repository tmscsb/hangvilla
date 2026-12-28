<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import { app } from '$lib/state.svelte';
  import { lyricsShown, verseOnNotes, verseText, verseTokens } from '$lib/lyrics';
  import { notePitchLabel, verseCount } from '$lib/music';
  import { scoreParts, type Part } from '$lib/parts';
  import Check from '@lucide/svelte/icons/check';
  import Copy from '@lucide/svelte/icons/copy';

  interface Props {
    phone?: boolean;
  }

  let { phone = false }: Props = $props();

  const parts = $derived(scoreParts(app.currentSheet));

  // The part being written: the one the cursor was in when the panel opened.
  let partKey = $state(`${app.cursor.staffId}:${app.cursor.voice}`);
  const part = $derived<Part | undefined>(parts.find(candidate => `${candidate.staffId}:${candidate.voice}` === partKey) ?? parts[0]);
  const staff = $derived(part ? app.currentSheet.staves.find(candidate => candidate.id === part.staffId) : undefined);
  const verses = $derived(Math.max(verseCount(app.currentSheet), app.lyricVerse));

  let box = $state<HTMLTextAreaElement | null>(null);
  let text = $state('');
  let caretSyllable = $state(-1);
  let editing = false;

  // Load the words when the part or verse changes (not while typing: the text stays as typed).
  let loaded = '';
  $effect(() => {
    const key = `${app.currentSheetId}|${part?.staffId}:${part?.voice}|${app.lyricVerse}`;
    if (key === loaded || !staff || !part) return;
    loaded = key;
    text = verseText(staff, part.voice, app.lyricVerse);
    // Start at the selected note's syllable (or the first), not at the end.
    const selected = verseOnNotes(staff, part.voice, app.lyricVerse).findIndex(entry => entry.note.id === app.selectedNoteId);
    const caret = syllableStart(text, Math.max(0, selected));
    void tick().then(() => {
      if (!box) return;
      box.setSelectionRange(caret, caret);
      // Focusing after placing the caret scrolls the box to it (not to the end).
      box.scrollTop = 0;
      box.blur();
      box.focus();
      followCaret();
    });
  });

  /** Where the `index`-th syllable starts in the text (the end if there is none). */
  function syllableStart(value: string, index: number): number {
    return verseTokens(value)[index]?.start ?? value.length;
  }

  const tokens = $derived(verseTokens(text));
  const syllables = $derived(tokens.map(token => token.syllable));
  // The syllable at the caret, marked in the box behind the text.
  const marked = $derived(tokens[caretSyllable]);

  // Tell the score which part is being written, so it can show it.
  $effect(() => {
    app.lyricPart = part ? { staffId: part.staffId, voice: part.voice } : null;
  });
  onDestroy(() => { app.lyricPart = null; });

  let mirror = $state<HTMLDivElement | null>(null);
  function syncScroll(): void {
    if (mirror && box) mirror.scrollTop = box.scrollTop;
  }
  const notes = $derived(staff && part ? verseOnNotes(staff, part.voice, app.lyricVerse).map(entry => entry.note) : []);
  const extra = $derived(Math.max(0, syllables.length - notes.length));
  const printed = $derived(part ? lyricsShown(app.currentSheet, part.staffIndex, part.voice) : true);

  function choosePart(next: Part): void {
    stopEditing();
    partKey = `${next.staffId}:${next.voice}`;
  }

  function chooseVerse(verse: number): void {
    stopEditing();
    app.lyricVerse = verse;
  }

  /** One undo step for everything typed while the box has focus. */
  function startEditing(): void {
    if (editing) return;
    editing = true;
    app.beginGesture();
  }

  function stopEditing(): void {
    if (!editing) return;
    editing = false;
    app.endGesture();
  }

  function onInput(): void {
    if (!part) return;
    startEditing();
    app.setVerseText(part.staffId, part.voice, text);
    followCaret();
  }

  /** Show the note under the syllable the caret is in. */
  function followCaret(): void {
    if (!box) return;
    const caret = box.selectionStart ?? text.length;
    // The syllable the caret is in or right after; in the space between two, the next one.
    const all = verseTokens(text);
    const found = all.findIndex(token => caret <= token.end);
    const index = found < 0 ? all.length : found;
    caretSyllable = index;
    syncScroll();
    const note = notes[index];
    if (note && note.id !== app.selectedNoteId) app.run({ kind: 'select', noteId: note.id }, { silent: true });
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' || (event.key === 'Enter' && !event.shiftKey)) {
      event.preventDefault();
      finish();
    }
  }

  function showNote(index: number): void {
    const note = notes[index];
    if (note) app.run({ kind: 'select', noteId: note.id }, { silent: true });
    caretSyllable = index;
  }

  function copyToAll(): void {
    if (!part) return;
    stopEditing();
    app.copyVerseToAllParts(part.staffId, part.voice, text);
  }

  function finish(): void {
    stopEditing();
    app.lyricEditing = false;
  }

  onDestroy(stopEditing);

  // Keep the syllable being typed in view in the strip.
  let strip = $state<HTMLDivElement | null>(null);
  $effect(() => {
    const index = caretSyllable;
    strip?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
</script>

<div class="lyrics-panel">
  <div class="top">
    {#if parts.length > 1}
      <div class="chips" role="group" aria-label="Part">
        {#each parts as candidate (`${candidate.staffId}:${candidate.voice}`)}
          <button
            class={['chip', { on: candidate === part }]}
            aria-pressed={candidate === part}
            title={candidate.label}
            onclick={() => choosePart(candidate)}
          >{phone ? candidate.shortLabel : candidate.label}</button>
        {/each}
      </div>
    {/if}
    <div class="chips" role="group" aria-label="Verse">
      {#each Array.from({ length: verses }, (_, index) => index + 1) as verse (verse)}
        <button class={['chip', { on: app.lyricVerse === verse }]} aria-pressed={app.lyricVerse === verse} onclick={() => chooseVerse(verse)}>
          {phone ? verse : `Verse ${verse}`}
        </button>
      {/each}
      <button class="chip add" onclick={() => chooseVerse(verses + 1)} title="Start another verse">+ Verse</button>
    </div>
    <button class="done" onclick={finish}><Check size={16} /> Done</button>
  </div>

  <div class="writing">
    Words for <b>{part?.label ?? 'this part'}</b>, verse {app.lyricVerse}<span class="shown">{' · marked on the score'}</span>
  </div>

  <div class="field">
    <div class="mirror" bind:this={mirror} aria-hidden="true">{#if marked}{text.slice(0, marked.start)}<mark>{text.slice(marked.start, marked.end)}</mark>{text.slice(marked.end)}{:else}{text}{/if}{' '}</div>
  <textarea
    bind:this={box}
    onscroll={syncScroll}
    bind:value={text}
    oninput={onInput}
    onkeydown={onKeydown}
    onkeyup={followCaret}
    onclick={followCaret}
    onfocus={followCaret}
    onblur={stopEditing}
    rows="2"
    placeholder="Type the words as they are sung, e.g. Csen_-des éj, szent-sé-ges éj!"
    autocomplete="off"
    autocapitalize="off"
    spellcheck="false"
    enterkeyhint="done"
    aria-label={`Words of ${part?.label ?? 'the part'}, verse ${app.lyricVerse}`}
  ></textarea>
  </div>

  <div class="strip" bind:this={strip} aria-label="Which note gets which syllable">
    {#each notes as note, index (note.id)}
      {const syllable = $derived(syllables[index])}
      <button class={['pair', { here: index === caretSyllable, empty: !syllable, held: syllable === '_' }]} data-index={index} onclick={() => showNote(index)}>
        <span class="pitch">{notePitchLabel(note)}</span>
        <span class="word">{syllable === '_' ? '—' : syllable ?? ' '}</span>
      </button>
    {/each}
    {#each syllables.slice(notes.length) as syllable, index (index)}
      <span class="pair over" data-index={notes.length + index}><span class="pitch">no note</span><span class="word">{syllable}</span></span>
    {/each}
  </div>

  <div class="foot">
    <span class="hint">
      {#if extra}
        <strong>{extra} syllable{extra === 1 ? '' : 's'} more than notes</strong> ·
      {/if}
      {#if !printed}<strong>Not printed: this part shares the words shown between the staves</strong> · {/if}
      <b>Csen-des</b> hyphen between syllables · <b>Csen_-des</b> each _ holds a syllable over one more note · <b>Úr+s</b> two words on one note
    </span>
    {#if parts.length > 1 && text.trim()}
      <button class="copy" onclick={copyToAll} title="Put these words under every part (verse {app.lyricVerse})"><Copy size={14} /> Same words for all parts</button>
    {/if}
  </div>
</div>

<style>
  .lyrics-panel {
    display: grid;
    gap: 6px;
    padding: 8px 10px 10px;
  }

  .top {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
  }

  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }

  .chip {
    border: 1px solid var(--line);
    border-radius: 999px;
    padding: 3px 10px;
    background: var(--surface);
    color: var(--ink-2);
    font: 600 12px Inter, sans-serif;
  }

  .chip.on {
    border-color: var(--accent);
    background: var(--accent);
    color: white;
  }

  .chip.add {
    border-style: dashed;
  }

  .done {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    margin-left: auto;
    height: 34px;
    padding: 0 12px;
    border: 1px solid var(--accent);
    border-radius: 10px;
    background: var(--accent);
    color: white;
    font: 700 13px Inter, sans-serif;
  }

  .writing {
    color: var(--ink-3);
    font: 500 12px Inter, sans-serif;
  }

  .writing b {
    color: var(--accent);
  }

  /* The box and, behind it, the same text with the syllable at the caret marked. */
  .field {
    position: relative;
    border-radius: 10px;
    background: white;
  }

  textarea,
  .mirror {
    box-sizing: border-box;
    width: 100%;
    padding: 8px 12px;
    border: 1.5px solid var(--accent);
    border-radius: 10px;
    font: 500 18px/1.35 'Crimson Pro', Georgia, serif;
    letter-spacing: normal;
    white-space: pre-wrap;
    overflow-wrap: break-word;
    scrollbar-gutter: stable;
  }

  textarea {
    position: relative;
    display: block;
    min-height: 52px;
    background: transparent;
    color: var(--ink);
    resize: vertical;
    outline: none;
  }

  .mirror {
    position: absolute;
    inset: 0;
    overflow: hidden;
    border-color: transparent;
    color: transparent;
    pointer-events: none;
  }

  .mirror mark {
    border-radius: 3px;
    background: color-mix(in oklch, var(--accent) 22%, transparent);
    color: transparent;
  }

  .strip {
    display: flex;
    gap: 3px;
    overflow-x: auto;
    padding-bottom: 2px;
    scrollbar-width: thin;
  }

  .pair {
    display: grid;
    flex: none;
    justify-items: center;
    min-width: 38px;
    padding: 2px 6px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    color: var(--ink);
  }

  .pair .pitch {
    color: var(--ink-3);
    font: 600 10px Inter, sans-serif;
  }

  .pair .word {
    min-height: 1.2em;
    font: 500 15px 'Crimson Pro', Georgia, serif;
    white-space: pre;
  }

  .pair.here {
    border-color: var(--accent);
    box-shadow: 0 0 0 1px var(--accent);
  }

  .pair.empty .word,
  .pair.held .word {
    color: var(--ink-3);
  }

  .pair.over {
    border-color: #c0392b;
    background: #fdecea;
  }

  .pair.over .pitch {
    color: #c0392b;
  }

  .foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }

  .hint {
    color: var(--ink-3);
    font: 500 11px/1.4 Inter, sans-serif;
  }

  .hint b {
    color: var(--ink-2);
    font: 600 12px 'Crimson Pro', Georgia, serif;
  }

  .hint strong {
    color: #c0392b;
  }

  .copy {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 30px;
    padding: 0 10px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    color: var(--ink-2);
    font: 600 12px Inter, sans-serif;
  }

  /* A finger needs bigger part and verse chips than a mouse does. */
  @media (pointer: coarse) {
    .chip {
      display: inline-grid;
      min-width: 36px;
      min-height: 36px;
      place-items: center;
      padding: 0 12px;
      font-size: 14px;
    }

    .done,
    .copy {
      height: 38px;
      font-size: 13px;
    }

    .hint {
      font-size: 12px;
    }

    .hint b {
      font-size: 13px;
    }

    /* Done goes up beside the parts, so the bigger chips take no extra row. */
    .top {
      gap: 6px;
    }

    .done {
      order: 1;
    }

    .chips[aria-label='Verse'] {
      order: 2;
    }
  }

  /* The phone's keyboard is up: keep the panel short. */
  @media (pointer: coarse) and (max-height: 499px) {
    .chip,
    .done,
    .copy {
      min-height: 30px;
      height: auto;
    }
  }
</style>
