<script lang="ts">
  /**
   * Above the score, for a score read from photos: the bar the cursor is in, cut out of
   * the photo, with what the reader was unsure about there (reading-check.svelte.ts).
   */
  import { barsLabel } from '$lib/music';
  import { app } from '$lib/state.svelte';
  import { readingCheck } from '$lib/reading-check.svelte';
  import { VOICE_LETTERS } from '$lib/score-text';
  import ChevronLeft from '@lucide/svelte/icons/chevron-left';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import Check from '@lucide/svelte/icons/check';
  import Undo2 from '@lucide/svelte/icons/undo-2';
  import X from '@lucide/svelte/icons/x';

  let canvas = $state<HTMLCanvasElement | null>(null);
  let frame = $state<HTMLDivElement | null>(null);
  let frameWidth = $state(0);
  let large = $state(false);

  const measures = $derived(app.currentSheet.staves[0]?.measures ?? []);
  const index = $derived(Math.min(app.cursorMeasureIndex, Math.max(0, measures.length - 1)));
  const measureId = $derived(measures[index]?.id);
  const place = $derived(readingCheck.placeOf(measureId));
  const checks = $derived(readingCheck.checksOf(measureId));
  const open = $derived(checks.some(check => !check.done));
  const remaining = $derived(readingCheck.remaining);
  /** Bars still to compare, as indexes into the score. */
  const pending = $derived.by(() => {
    const ids = new Set((readingCheck.current?.checks ?? []).filter(check => !check.done).map(check => check.measureId));
    return measures.map((measure, at) => ids.has(measure.id) ? at : -1).filter(at => at >= 0);
  });
  const before = $derived(pending.filter(at => at < index).at(-1));
  const after = $derived(pending.find(at => at > index));

  $effect(() => {
    if (!frame) return;
    const observer = new ResizeObserver(() => { frameWidth = frame?.clientWidth ?? 0; });
    observer.observe(frame);
    frameWidth = frame.clientWidth;
    return () => observer.disconnect();
  });

  // Draw the bar: a little of its neighbours on both sides, so it is easy to find your place.
  $effect(() => {
    const target = canvas;
    const box = place;
    const width = frameWidth;
    const tall = large;
    if (!target || !width) return;
    if (!box) { target.width = 0; target.height = 0; return; }
    let stale = false;
    void readingCheck.picture(box.assetId).then(picture => {
      if (stale || !picture) return;
      const top = box.top * picture.height;
      const bottom = box.bottom * picture.height;
      const maxHeight = tall ? Math.min(window.innerHeight * 0.5, 460) : (width < 640 ? 132 : 190);
      // As much of the line around the bar as the strip has room for, the bar in the middle.
      const pad = Math.max(0.03 * picture.width, (box.right - box.left) * picture.width * 0.25);
      const room = Math.max(0, ((bottom - top) * width / maxHeight - (box.right - box.left) * picture.width) / 2);
      const middle = (box.left + box.right) / 2 * picture.width;
      const half = (box.right - box.left) / 2 * picture.width + Math.max(pad, room);
      const left = Math.max(0, Math.min(middle - half, picture.width - half * 2));
      const right = Math.min(picture.width, Math.max(middle + half, half * 2));
      const scale = Math.min(width / (right - left), maxHeight / (bottom - top));
      const cssWidth = Math.round((right - left) * scale);
      const cssHeight = Math.round((bottom - top) * scale);
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      target.width = cssWidth * ratio;
      target.height = cssHeight * ratio;
      target.style.width = `${cssWidth}px`;
      target.style.height = `${cssHeight}px`;
      const context = target.getContext('2d');
      if (!context) return;
      context.imageSmoothingQuality = 'high';
      context.drawImage(picture, left, top, right - left, bottom - top, 0, 0, target.width, target.height);
      // The bar itself, marked on the cut-out.
      const x0 = (box.left * picture.width - left) * scale * ratio;
      const x1 = (box.right * picture.width - left) * scale * ratio;
      context.fillStyle = 'rgb(20 24 28 / 0.22)';
      context.fillRect(0, 0, x0, target.height);
      context.fillRect(x1, 0, target.width - x1, target.height);
    });
    return () => { stale = true; };
  });

  function markChecked(): void {
    if (!measureId) return;
    readingCheck.setDone(measureId, true);
    const next = pending.find(at => at > index) ?? pending.find(at => at !== index);
    if (next !== undefined) app.goToMeasure(next);
  }
</script>

<section class="ck-strip" aria-label="Compare with the photo">
  <div class="ck-picture" bind:this={frame}>
    {#if place}
      <button class="ck-zoom" onclick={() => { large = !large; }} aria-label={large ? 'Smaller photo' : 'Larger photo'} title={large ? 'Smaller' : 'Larger'}>
        <canvas bind:this={canvas}></canvas>
      </button>
    {:else}
      <p class="ck-none">This bar is not on the photo (it was added later, or the reader did not see it).</p>
    {/if}
  </div>
  <div class="ck-row">
    <div class="ck-text">
      <strong class="bar-name">{barsLabel(app.currentSheet, index)}</strong>
      {#if checks.length && remaining}
        <ul class={{ 'ck-done': !open }}>
          {#each checks as check, at (at)}
            <li>{check.voice ? `${VOICE_LETTERS[check.voice]}: ` : ''}{check.message}</li>
          {/each}
        </ul>
      {:else}
        <span>{remaining ? `${remaining} ${remaining === 1 ? 'bar' : 'bars'} left to compare` : 'Every flagged bar has been compared.'}</span>
      {/if}
    </div>
    <div class="ck-actions">
      <button class="ck-btn" onclick={() => before !== undefined && app.goToMeasure(before)} disabled={before === undefined} aria-label="Previous bar to compare" title="Previous bar to compare"><ChevronLeft size={18} /></button>
      {#if checks.length}
        {#if open}
          <button class="ck-btn ck-ok" onclick={markChecked}><Check size={16} /> Compared</button>
        {:else}
          <button class="ck-btn" onclick={() => measureId && readingCheck.setDone(measureId, false)} title="Mark as not compared yet"><Undo2 size={16} /> Undo</button>
        {/if}
      {/if}
      {#if !remaining}
        <button class="ck-btn ck-ok" onclick={() => { readingCheck.open = false; }}><Check size={16} /> Done</button>
      {/if}
      <button class="ck-btn" onclick={() => after !== undefined && app.goToMeasure(after)} disabled={after === undefined} aria-label="Next bar to compare" title="Next bar to compare">
        {#if !checks.length && after !== undefined}<span class="ck-next">Next</span>{/if}<ChevronRight size={18} />
      </button>
      <button class="ck-btn ck-close" onclick={() => { readingCheck.open = false; }} aria-label="Hide the photo" title="Hide the photo"><X size={17} /></button>
    </div>
  </div>
</section>

<style>
  .ck-strip {
    display: grid;
    gap: 6px;
    padding: 8px 10px;
    border-bottom: 1px solid var(--line);
    background: var(--surface);
  }

  .ck-picture {
    display: grid;
    place-items: center;
    min-height: 60px;
    border-radius: 8px;
    background: var(--surface-2);
    overflow: hidden;
  }

  .ck-zoom {
    display: block;
    padding: 0;
    border: 0;
    background: none;
    cursor: zoom-in;
  }

  .ck-zoom canvas { display: block; }

  .ck-none {
    margin: 0;
    padding: 14px;
    color: var(--ink-3);
    font-size: 12px;
    text-align: center;
  }

  .ck-row {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .ck-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px 8px;
    font-size: 13px;
    line-height: 1.35;
  }

  .ck-text strong { flex: none; }
  .bar-name::first-letter { text-transform: uppercase; }
  .ck-text span { color: var(--ink-3); }

  .ck-text ul {
    flex: 1 1 200px;
    display: grid;
    gap: 2px;
    margin: 0;
    padding: 0;
    list-style: none;
    color: var(--ink-2);
    max-height: 4.2em;
    overflow-y: auto;
  }

  .ck-text ul.ck-done { color: var(--ink-3); text-decoration: line-through; }

  .ck-actions {
    display: flex;
    flex: none;
    gap: 4px;
  }

  .ck-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    min-width: 40px;
    height: 40px;
    padding: 0 8px;
    border: 1px solid var(--line);
    border-radius: 9px;
    background: var(--surface);
    color: var(--ink);
    font-size: 13px;
    font-weight: 600;
  }

  .ck-btn:disabled { opacity: 0.35; }
  .ck-ok { border-color: transparent; background: var(--accent); color: white; padding: 0 12px; }
  .ck-close { border-color: transparent; color: var(--ink-3); }
  .ck-next { padding-left: 4px; }

  @media (max-width: 640px) {
    .ck-row { flex-direction: column; align-items: stretch; gap: 6px; }
    .ck-actions { justify-content: space-between; }
    .ck-ok { flex: 1; }
  }
</style>
