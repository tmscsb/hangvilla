<script lang="ts">
  import { onMount } from 'svelte';
  import { SupersededDraw, createScoreDisplay, type ScoreDisplay } from '$lib/engraving';
  import type { Sheet, Staff } from '$lib/music';

  /** Read-only preview of a single staff (used by the picture tracer and for a melody just heard). */
  interface Props {
    staff: Staff;
    sheet: Sheet;
  }

  let { staff, sheet }: Props = $props();

  let hostEl = $state<HTMLDivElement | null>(null);
  let width = $state(0);
  let error = $state<string | null>(null);
  let display: ScoreDisplay | null = null;

  const signature = $derived(JSON.stringify({ staff, k: sheet.keySignature, t: sheet.timeSignature }));

  $effect(() => {
    signature;
    width;
    if (!hostEl || width <= 0) return;
    void render();
  });

  onMount(() => {
    const observer = new ResizeObserver(entries => {
      const next = Math.round(entries[0]?.contentRect.width ?? 0);
      if (Math.abs(next - width) > 4) width = next;
    });
    if (hostEl) observer.observe(hostEl);
    return () => observer.disconnect();
  });

  async function render(): Promise<void> {
    if (!hostEl) return;
    try {
      display ??= await createScoreDisplay(hostEl, 'preview');
      await display.draw({ ...sheet, staves: [staff] }, { includeTempoMarking: false, shortNames: true, zoom: width < 500 ? 0.62 : 0.78 });
      error = null;
    } catch (err) {
      if (err instanceof SupersededDraw) return;
      error = err instanceof Error ? err.message : 'Preview failed';
    }
  }
</script>

<div class="preview" bind:this={hostEl} aria-label="Preview of the staff"></div>
{#if error}<p class="preview-error">{error}</p>{/if}

<style>
  .preview {
    width: 100%;
    min-height: 60px;
    overflow: hidden;
  }

  .preview :global(svg) {
    display: block;
    max-width: none;
  }

  .preview-error {
    margin: 4px 0 0;
    color: #b91c1c;
    font-size: 12px;
  }
</style>
