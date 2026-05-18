<script lang="ts">
  import { buildKeyboard, type PianoKey } from '$lib/music';
  import { playMidi } from '$lib/audio';
  import { app } from '$lib/state.svelte';
  import { midi } from '$lib/midi.svelte';
  import { onMount } from 'svelte';

  type RangeMode = 'low' | 'mid' | 'full';

  interface Props {
    onKeyPress?: (midi: number) => void;
    range?: RangeMode;
    height?: number | null;
  }

  let { onKeyPress, range = 'full', height = null }: Props = $props();

  // --- Range definitions ---
  const RANGE_MAP: Record<RangeMode, [number, number]> = {
    low:  [2, 4],
    mid:  [3, 5],
    full: [2, 6],
  };

  // Container width tracked via ResizeObserver
  let containerWidth = $state(0);
  let scrollEl: HTMLDivElement | null = $state(null);

  // Effective octave range — narrow on small screens in full mode
  const effectiveRange = $derived.by<[number, number]>(() => {
    const [start, end] = RANGE_MAP[range];
    if (range === 'full' && containerWidth > 0 && containerWidth < 640) {
      return [3, 5];
    }
    return [start, end];
  });

  // All keys for audio/MIDI lookup (always the full declared range)
  const allKeys = $derived(buildKeyboard(RANGE_MAP[range][0], RANGE_MAP[range][1]));

  // Visible keys (may be narrowed on mobile)
  const keys = $derived(buildKeyboard(effectiveRange[0], effectiveRange[1]));
  const whiteKeys = $derived(keys.filter(k => !k.isBlack));
  const blackKeys = $derived(keys.filter(k => k.isBlack));

  // Key sizing — fit white keys into container, respecting min floor
  const MIN_KEY_W = $derived(containerWidth > 0 && containerWidth < 640 ? 25 : 22);
  const KEY_W = $derived.by<number>(() => {
    const wCount = whiteKeys.length;
    if (wCount === 0) return MIN_KEY_W;
    if (containerWidth <= 0) return 32;
    const fitted = Math.floor(containerWidth / wCount);
    return Math.max(MIN_KEY_W, fitted);
  });

  const BLACK_W  = $derived(Math.round(KEY_W * 0.6));
  const KEY_H    = $derived(height === null ? Math.round(KEY_W * 3.75) : Math.round(height));
  const BLACK_H  = $derived(Math.round(KEY_H * 0.63));

  const totalW   = $derived(whiteKeys.length * KEY_W);
  // Show label only when keys are wide enough
  const showLabel = $derived(KEY_W >= 26);
  const labelSize = $derived(Math.max(9, Math.min(11, KEY_W * 0.28)));

  let pressed    = $state<number | null>(null);
  let midiHeld   = $state<Set<number>>(new Set());
  let flashSet   = $state<Set<number>>(new Set());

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

    flashSet = new Set([...flashSet, k.midi]);
    setTimeout(() => {
      flashSet = new Set([...flashSet].filter(m => m !== k.midi));
    }, 180);

    onKeyPress?.(k.midi);
  }

  function release() { pressed = null; }

  function keyForMidi(midiNote: number): PianoKey | undefined {
    // search visible keys first, then all keys
    return keys.find(k => k.midi === midiNote) ?? allKeys.find(k => k.midi === midiNote);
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
    const midiNote = keyboardMap[e.key.toLowerCase()];
    if (midiNote === undefined) return;
    const key = keyForMidi(midiNote);
    if (!key) return;
    e.preventDefault();
    press(key);
  }

  function handleGlobalKeyUp(e: KeyboardEvent) {
    if (keyboardMap[e.key.toLowerCase()] === undefined) return;
    release();
  }

  function handleGlobalPointerUp() { release(); }

  // Scroll to center on C4
  function centerOnC4() {
    if (!scrollEl) return;
    const c4 = whiteKeys.find(k => k.midi === 60);
    if (c4) {
      const keyCenter = whiteX(c4.whiteIndex) + KEY_W / 2;
      scrollEl.scrollLeft = Math.max(0, keyCenter - scrollEl.clientWidth / 2);
    } else {
      // C4 not in visible range — scroll to start
      scrollEl.scrollLeft = 0;
    }
  }

  // Re-center when sizing changes
  $effect(() => {
    // depend on KEY_W and range to re-center after resize or range change
    void KEY_W;
    void range;
    // micro-defer so DOM has updated dimensions
    setTimeout(centerOnC4, 0);
  });

  // Set up ResizeObserver on the scroll container
  $effect(() => {
    if (!scrollEl) return;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) {
        containerWidth = entry.contentRect.width;
      }
    });
    ro.observe(scrollEl);
    // read immediately in case observer fires late
    containerWidth = scrollEl.clientWidth;
    return () => ro.disconnect();
  });

  onMount(() => {
    midi.init();

    const offNoteOn = midi.onNoteOn((midiNote) => {
      const key = keyForMidi(midiNote);
      if (!key) return;
      midiHeld = new Set([...midiHeld, midiNote]);
      playMidi(midiNote, 0.65);
      flashSet = new Set([...flashSet, midiNote]);
      setTimeout(() => { flashSet = new Set([...flashSet].filter(m => m !== midiNote)); }, 180);
      app.hoveredMidi = midiNote;
      onKeyPress?.(midiNote);
    });

    const offNoteOff = midi.onNoteOff((midiNote) => {
      midiHeld = new Set([...midiHeld].filter(m => m !== midiNote));
      if (pressed === midiNote) release();
    });

    return () => {
      offNoteOn();
      offNoteOff();
    };
  });
</script>

<svelte:window
  onkeydown={handleGlobalKeyDown}
  onkeyup={handleGlobalKeyUp}
  onpointerup={handleGlobalPointerUp}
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
  <div
    style="
      position: relative;
      width: {totalW}px;
      height: {KEY_H}px;
      margin: 0 auto;
      touch-action: none;
    "
  >
    <!-- White keys -->
    {#each whiteKeys as k}
      {@const isFlash = flashSet.has(k.midi)}
      {@const isPress = pressed === k.midi || midiHeld.has(k.midi)}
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
        onpointerdown={(e) => { e.preventDefault(); press(k); }}
        onpointerup={release}
        onpointercancel={release}
        onmouseleave={() => { app.hoveredMidi = null; }}
        onmouseenter={() => { app.hoveredMidi = k.midi; }}
      >
        {#if k.name === 'C' && showLabel}
          <span style="
            position: absolute; bottom: 6px; left: 0; right: 0;
            text-align: center; font-size: {labelSize}px; color: oklch(60% 0.018 83);
            font-family: 'JetBrains Mono', monospace; pointer-events: none; letter-spacing: -0.02em;
          ">C{k.octave}</span>
        {/if}
      </div>
    {/each}

    <!-- Black keys -->
    {#each blackKeys as k}
      {@const isPress = pressed === k.midi || midiHeld.has(k.midi)}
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
        onpointerdown={(e) => { e.preventDefault(); press(k); }}
        onpointerup={release}
        onpointercancel={release}
        onmouseleave={() => { app.hoveredMidi = null; }}
        onmouseenter={() => { app.hoveredMidi = k.midi; }}
      ></div>
    {/each}
  </div>
</div>

<style>
  div::-webkit-scrollbar { height: 4px; }
  div::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.15); border-radius: 2px; }
</style>
