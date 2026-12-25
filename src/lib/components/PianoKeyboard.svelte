<script lang="ts">
  import { buildKeyboard, type Clef, type PianoKey } from '$lib/music';
  import { keyHint } from '$lib/key-hint';
  import StaffHint from './StaffHint.svelte';
  import ChevronLeft from '@lucide/svelte/icons/chevron-left';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';

  interface Props {
    onKeyPress: (midi: number, event: PointerEvent) => void;
    /** MIDI numbers to mark (e.g. the selected note, held MIDI keys). */
    marked?: number[];
    compact?: boolean;
    /** Draw a little staff on each key showing where its pitch is written in this clef. */
    hintClef?: Clef | null;
    keySignature?: number;
  }

  let { onKeyPress, marked = [], compact = false, hintClef = null, keySignature = 0 }: Props = $props();

  const HINT_H = 46;
  const LABEL_H = 15;

  let containerWidth = $state(0);
  let scrollEl = $state<HTMLDivElement | null>(null);
  /** First octave shown when the keyboard is paged (narrow screens). */
  let pageOctave = $state(3);
  let pressed = $state<number | null>(null);

  const coarse = typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)').matches ?? false);
  const MIN_WHITE = coarse ? 30 : 21;
  const fullKeys = buildKeyboard(2, 6);
  const fullWhiteCount = fullKeys.filter(k => !k.isBlack).length;
  const paged = $derived(containerWidth > 0 && containerWidth / fullWhiteCount < MIN_WHITE);
  const pageOctaves = $derived(Math.max(1, Math.min(3, Math.floor(containerWidth / (MIN_WHITE * 7 + 4)))));
  const keys = $derived(paged ? buildKeyboard(pageOctave, pageOctave + pageOctaves - 1) : fullKeys);
  const whiteKeys = $derived(keys.filter(k => !k.isBlack));
  const blackKeys = $derived(keys.filter(k => k.isBlack));
  const keyW = $derived(containerWidth > 0 ? Math.max(paged ? 24 : 18, Math.floor(containerWidth / whiteKeys.length)) : 32);
  const blackW = $derived(Math.round(keyW * 0.6));
  const baseKeyH = $derived(compact ? Math.min(118, Math.round(keyW * 3.2)) : Math.min(118, Math.round(keyW * 3.6)));
  const blackH = $derived(Math.round(baseKeyH * 0.62));
  // With hints, white keys grow so the hint fits below the black keys and above the C label.
  const keyH = $derived(hintClef ? Math.max(baseKeyH, blackH + HINT_H + LABEL_H + 4) : baseKeyH);
  const markedSet = $derived(new Set(marked));

  $effect(() => {
    if (!scrollEl) return;
    const observer = new ResizeObserver(entries => {
      containerWidth = Math.floor(entries[0]?.contentRect.width ?? 0);
    });
    observer.observe(scrollEl);
    containerWidth = scrollEl.clientWidth;
    return () => observer.disconnect();
  });

  // Follow the selected note when the keyboard is paged.
  $effect(() => {
    if (!paged || !marked.length) return;
    const octave = Math.floor(marked[0] / 12) - 1;
    if (octave < pageOctave || octave > pageOctave + pageOctaves - 1) {
      pageOctave = Math.max(1, Math.min(7 - pageOctaves, octave - (pageOctaves > 1 ? 1 : 0)));
    }
  });

  function whiteX(index: number): number { return index * keyW; }
  function blackX(key: PianoKey): number { return whiteX(key.whiteIndex) + keyW - blackW / 2; }

  function down(event: PointerEvent, key: PianoKey): void {
    event.preventDefault();
    pressed = key.midi;
    onKeyPress(key.midi, event);
  }

  function shift(direction: -1 | 1): void {
    pageOctave = Math.max(1, Math.min(7 - pageOctaves, pageOctave + direction));
  }
</script>

<svelte:window onpointerup={() => { pressed = null; }} />

<div class={['piano', { paged }]}>
  {#if paged}
    <button class="octave-btn" onclick={() => shift(-1)} disabled={pageOctave <= 1} aria-label="Lower octaves">
      <ChevronLeft size={16} />
    </button>
  {/if}
  <div class="keys-scroll" bind:this={scrollEl}>
    <div class="keys" style={`width:${whiteKeys.length * keyW}px;height:${keyH}px;`}>
      {#each whiteKeys as key (key.midi)}
        {const marked = $derived(markedSet.has(key.midi))}
        <button
          class={['key-white', { pressed: pressed === key.midi, marked }]}
          style={`left:${whiteX(key.whiteIndex)}px;width:${keyW - 1}px;height:${keyH}px;`}
          aria-label={`${key.name}${key.octave}`}
          tabindex="-1"
          onpointerdown={(event) => down(event, key)}
        >
          {#if hintClef}
            {const hint = $derived(keyHint(key.midi, hintClef, keySignature))}
            {#if hint}
              <span class="hint" style={`top:${blackH + 3}px;`}><StaffHint {hint} width={keyW - 5} height={HINT_H} /></span>
            {/if}
          {/if}
          {#if key.name === 'C' && keyW >= 22}<span class="label">C{key.octave}</span>{/if}
        </button>
      {/each}
      {#each blackKeys as key (key.midi)}
        {const marked = $derived(markedSet.has(key.midi))}
        <button
          class={['key-black', { pressed: pressed === key.midi, marked }]}
          style={`left:${blackX(key)}px;width:${blackW}px;height:${blackH}px;`}
          aria-label={`${key.name} sharp ${key.octave}`}
          tabindex="-1"
          onpointerdown={(event) => down(event, key)}
        >
          {#if hintClef}
            {const hint = $derived(keyHint(key.midi, hintClef, keySignature))}
            {#if hint}
              <span class="hint" style={`top:${blackH - HINT_H - 5}px;`}><StaffHint {hint} width={blackW - 2} height={HINT_H} inverted /></span>
            {/if}
          {/if}
        </button>
      {/each}
    </div>
  </div>
  {#if paged}
    <button class="octave-btn" onclick={() => shift(1)} disabled={pageOctave >= 7 - pageOctaves} aria-label="Higher octaves">
      <ChevronRight size={16} />
    </button>
  {/if}
</div>

<style>
  .piano {
    display: flex;
    align-items: stretch;
    gap: 4px;
    width: 100%;
  }

  .keys-scroll {
    flex: 1;
    min-width: 0;
    overflow: hidden;
  }

  .keys {
    position: relative;
    margin: 0 auto;
    touch-action: none;
    user-select: none;
  }

  .key-white,
  .key-black {
    position: absolute;
    top: 0;
    padding: 0;
  }

  .hint {
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
    pointer-events: none;
  }

  .key-white .label {
    position: absolute;
    right: 0;
    bottom: 5px;
    left: 0;
    color: oklch(60% 0.018 83);
    font: 500 10px 'JetBrains Mono', monospace;
    text-align: center;
    pointer-events: none;
  }

  .key-white.marked {
    background: color-mix(in oklch, var(--accent) 26%, white);
  }

  .key-black.marked {
    background: color-mix(in oklch, var(--accent) 70%, black);
  }

  .octave-btn {
    display: grid;
    width: 28px;
    place-items: center;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    color: var(--ink-2);
  }

  .octave-btn:disabled {
    opacity: 0.35;
  }
</style>
