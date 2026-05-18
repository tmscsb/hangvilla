<script lang="ts">
  import { buildKeyboard, type PianoKey } from '$lib/music';
  import { playMidi } from '$lib/audio';
  import { app } from '$lib/state.svelte';
  import { onMount } from 'svelte';

  interface Props {
    onKeyPress?: (midi: number) => void;
  }

  let { onKeyPress }: Props = $props();

  // Human singing range: C2 (deep bass) — C6 (soprano high)
  const KEY_W = 32;
  const KEY_H = 120;
  const BLACK_W = 19;
  const BLACK_H = 76;

  const keys = buildKeyboard(2, 6);
  const whiteKeys = keys.filter(k => !k.isBlack);
  const blackKeys = keys.filter(k => k.isBlack);

  let pressed = $state<number | null>(null);
  let flashSet = $state<Set<number>>(new Set());
  let scrollEl: HTMLDivElement | null = $state(null);

  const totalW = whiteKeys.length * KEY_W;
  const keyboardMap: Record<string, number> = {
    a: 60, w: 61, s: 62, e: 63, d: 64, f: 65, t: 66,
    g: 67, y: 68, h: 69, u: 70, j: 71, k: 72,
  };

  function whiteX(wi: number) { return wi * KEY_W; }
  function blackX(k: PianoKey) { return whiteX(k.whiteIndex) + KEY_W - BLACK_W / 2; }

  function press(k: PianoKey) {
    pressed = k.midi;
    app.hoveredMidi = k.midi;
    playMidi(k.midi, 0.65);

    // Brief flash then clear
    flashSet = new Set([...flashSet, k.midi]);
    setTimeout(() => {
      flashSet = new Set([...flashSet].filter(m => m !== k.midi));
    }, 180);

    onKeyPress?.(k.midi);
  }

  function release() { pressed = null; }

  function keyForMidi(midi: number): PianoKey | undefined {
    return keys.find(k => k.midi === midi);
  }

  function isTypingTarget(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    return !!el && (
      el.tagName === 'INPUT' ||
      el.tagName === 'TEXTAREA' ||
      el.tagName === 'SELECT' ||
      el.isContentEditable
    );
  }

  function handleGlobalKeyDown(e: KeyboardEvent) {
    if (e.repeat || isTypingTarget(e.target)) return;
    const midi = keyboardMap[e.key.toLowerCase()];
    if (midi === undefined) return;
    const key = keyForMidi(midi);
    if (!key) return;
    e.preventDefault();
    press(key);
  }

  function handleGlobalKeyUp(e: KeyboardEvent) {
    if (keyboardMap[e.key.toLowerCase()] === undefined) return;
    release();
  }

  // Center on C4 after layout settles
  onMount(() => {
    setTimeout(() => {
      if (!scrollEl) return;
      const c4 = whiteKeys.find(k => k.midi === 60);
      if (c4) {
        const keyCenter = whiteX(c4.whiteIndex) + KEY_W / 2;
        scrollEl.scrollLeft = Math.max(0, keyCenter - scrollEl.clientWidth / 2);
      }
    }, 80);
  });

  // Release pressed on global mouseup (handles drag-off-key)
  function handleGlobalMouseUp() { release(); }
</script>

<svelte:window
  onkeydown={handleGlobalKeyDown}
  onkeyup={handleGlobalKeyUp}
  onmouseup={handleGlobalMouseUp}
/>

<div
  bind:this={scrollEl}
  style="
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: thin;
    scrollbar-color: rgba(255,255,255,0.15) transparent;
    width: 100%;
  "
>
  <div style="position: relative; width: {totalW}px; height: {KEY_H}px; margin: 0 auto;">
    <!-- White keys -->
    {#each whiteKeys as k}
      {@const isFlash = flashSet.has(k.midi)}
      {@const isPress = pressed === k.midi}
      <div
        class="key-white {isPress ? 'pressed' : ''}"
        style="
          position: absolute; top: 0;
          left: {whiteX(k.whiteIndex)}px;
          width: {KEY_W - 1}px; height: {KEY_H}px;
          {isFlash ? 'background: oklch(78% 0.10 72) !important; box-shadow: 0 0 8px rgba(180,110,50,0.4);' : ''}
        "
        role="button"
        tabindex="0"
        aria-label="{k.name}{k.octave}"
        onmousedown={() => press(k)}
        onmouseup={release}
        onmouseleave={() => { app.hoveredMidi = null; }}
        onmouseenter={() => { app.hoveredMidi = k.midi; }}
        ontouchstart={(e) => { e.preventDefault(); press(k); }}
        ontouchend={release}
        ontouchcancel={release}
      >
        {#if k.name === 'C'}
          <span style="
            position: absolute; bottom: 6px; left: 0; right: 0;
            text-align: center; font-size: 9px; color: oklch(60% 0.018 83);
            font-family: 'JetBrains Mono', monospace; pointer-events: none; letter-spacing: -0.02em;
          ">C{k.octave}</span>
        {/if}
      </div>
    {/each}

    <!-- Black keys -->
    {#each blackKeys as k}
      {@const isPress = pressed === k.midi}
      <div
        class="key-black {isPress ? 'pressed' : ''}"
        style="
          position: absolute; top: 0;
          left: {blackX(k)}px;
          width: {BLACK_W}px; height: {BLACK_H}px;
        "
        role="button"
        tabindex="0"
        aria-label="{k.name}#{k.octave}"
        onmousedown={() => press(k)}
        onmouseup={release}
        onmouseleave={() => { app.hoveredMidi = null; }}
        onmouseenter={() => { app.hoveredMidi = k.midi; }}
        ontouchstart={(e) => { e.preventDefault(); press(k); }}
        ontouchend={release}
        ontouchcancel={release}
      ></div>
    {/each}
  </div>
</div>

<style>
  div::-webkit-scrollbar { height: 4px; }
  div::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.15); border-radius: 2px; }
</style>
