<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { locateNote } from '$lib/editor';
  import { notePitchLabel } from '$lib/music';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import Check from '@lucide/svelte/icons/check';

  let inputEl = $state<HTMLInputElement | null>(null);
  let text = $state('');
  let loadedFor: string | null = null;

  const target = $derived(app.selectedNoteId);
  const location = $derived(locateNote(app.currentSheet, target));

  // Load the syllable of the newly selected note (selected, so typing replaces it).
  $effect(() => {
    const id = target;
    if (id === loadedFor) return;
    load(id);
  });

  function load(id: string | null): void {
    loadedFor = id;
    text = '';
    if (inputEl) inputEl.value = '';
    queueMicrotask(() => inputEl?.focus());
  }

  const existing = $derived(location?.note.lyric ?? '');

  /** Save typed text; an empty box keeps the syllable that is already there. */
  function commit(): void {
    if (!target || !text.trim()) return;
    const current = locateNote(app.currentSheet, target)?.note.lyric ?? '';
    if (current !== text.trim()) app.setLyricFor(target, text.trim());
  }

  /** Store `word` on the current note and move to the next/previous one. */
  function advance(direction: 1 | -1, hyphen = false, word = text): boolean {
    const current = app.selectedNoteId;
    if (!current) return false;
    const stored = locateNote(app.currentSheet, current)?.note.lyric ?? '';
    let value = word.trim() || stored.replace(/-$/, '');
    if (hyphen && value && !value.endsWith('-')) value = `${value}-`;
    if (stored !== value) app.setLyricFor(current, value);
    const next = app.nextLyricTarget(current, direction);
    if (!next) {
      if (direction === 1) finish(false);
      return false;
    }
    app.run({ kind: 'select', noteId: next }, { silent: true });
    load(next);
    return true;
  }

  function go(direction: 1 | -1, hyphen = false): void {
    advance(direction, hyphen);
  }

  function finish(save = true): void {
    if (save) commit();
    app.lyricEditing = false;
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.isComposing) return;
    if (event.key === ' ' && !event.shiftKey) {
      event.preventDefault();
      go(1);
    } else if (event.key === '-' && !event.shiftKey) {
      event.preventDefault();
      go(1, true);
    } else if (event.key === 'Enter' || event.key === 'Escape') {
      event.preventDefault();
      finish();
    } else if (event.key === 'Tab') {
      event.preventDefault();
      go(event.shiftKey ? -1 : 1);
    } else if (event.key === 'Backspace' && !text && event.target === inputEl) {
      event.preventDefault();
      go(-1);
    } else if (event.key === 'Delete' && !text && app.selectedNoteId) {
      event.preventDefault();
      app.setLyricFor(app.selectedNoteId, '');
    }
  }

  /**
   * Phones (and paste) deliver text without key events: split whatever arrived
   * on spaces (next word) and hyphens (next syllable).
   */
  function onInput(event: Event): void {
    let rest = (event.currentTarget as HTMLInputElement).value;
    for (let guard = 0; guard < 200; guard++) {
      const match = /^([^ -]*)([ -]+)/.exec(rest);
      if (!match) break;
      rest = rest.slice(match[0].length);
      if (!match[1]) continue;
      if (!advance(1, match[2].includes('-'), match[1])) {
        rest = '';
        break;
      }
    }
    text = rest;
    if (inputEl && inputEl.value !== rest) inputEl.value = rest;
  }
</script>

<div class="lyrics-bar">
  <span class="hint">
    {#if location && !location.note.isRest}Lyric for {notePitchLabel(location.note)} · m.{location.measureIndex + 1}{:else}Select a note{/if}
  </span>
  <div class="row">
    <button class="nav" onclick={() => go(-1)} aria-label="Previous syllable"><ArrowLeft size={17} /></button>
    <input
      bind:this={inputEl}
      value={text}
      oninput={onInput}
      onkeydown={onKeydown}
      onblur={commit}
      placeholder={existing ? `${existing}  (type to replace)` : 'Type a syllable'}
      autocomplete="off"
      autocapitalize="off"
      spellcheck="false"
      enterkeyhint="done"
      aria-label="Lyric syllable"
    />
    <button class="nav" onclick={() => go(1, true)} title="Next, joined with a hyphen (-)" aria-label="Next syllable with hyphen">-</button>
    <button class="nav" onclick={() => go(1)} title="Next word (Space)" aria-label="Next syllable"><ArrowRight size={17} /></button>
    <button class="done" onclick={() => finish()}><Check size={16} /> Done</button>
  </div>
  <span class="keys">Space = next word · - = next syllable · Enter = done</span>
</div>

<style>
  .lyrics-bar {
    display: grid;
    gap: 5px;
    padding: 8px 10px 10px;
  }

  .hint,
  .keys {
    color: var(--ink-3);
    font: 500 11px Inter, sans-serif;
  }

  .row {
    display: flex;
    gap: 6px;
  }

  input {
    flex: 1;
    min-width: 0;
    height: 42px;
    padding: 0 12px;
    border: 1.5px solid var(--accent);
    border-radius: 10px;
    background: white;
    color: var(--ink);
    font: 500 17px 'Crimson Pro', Georgia, serif;
    outline: none;
  }

  .nav,
  .done {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-width: 42px;
    height: 42px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--surface);
    color: var(--ink-2);
    font: 700 16px Inter, sans-serif;
  }

  .done {
    padding: 0 12px;
    border-color: var(--accent);
    background: var(--accent);
    color: white;
    font-size: 13px;
  }

  @media (max-width: 520px) {
    .keys {
      display: none;
    }
  }
</style>
