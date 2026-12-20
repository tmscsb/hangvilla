<script lang="ts">
  import { onMount } from 'svelte';
  import { buildScoreMusicXml } from '$lib/musicxml';
  import type { Sheet, Staff } from '$lib/music';

  /** Read-only preview of a single staff (used by the picture tracer). */
  interface Props {
    staff: Staff;
    sheet: Sheet;
  }

  let { staff, sheet }: Props = $props();

  let hostEl = $state<HTMLDivElement | null>(null);
  let width = $state(0);
  let error = $state<string | null>(null);
  let osmd: any = null;
  let version = 0;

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
    const current = ++version;
    try {
      const { OpenSheetMusicDisplay } = await import('opensheetmusicdisplay');
      const single: Sheet = { ...sheet, staves: [staff] };
      const { xml } = buildScoreMusicXml(single, { includeTempoMarking: false, shortNames: true });
      if (!osmd) {
        osmd = new OpenSheetMusicDisplay(hostEl, {
          autoResize: false,
          backend: 'svg',
          drawTitle: false,
          drawSubtitle: false,
          drawComposer: false,
          drawCredits: false,
          drawPartNames: false,
          drawPartAbbreviations: false,
          drawMeasureNumbers: true,
          autoBeam: true,
          pageFormat: 'Endless',
          pageBackgroundColor: 'transparent',
        });
        osmd.EngravingRules.RenderSingleHorizontalStaffline = false;
        osmd.EngravingRules.StretchLastSystemLine = false;
        osmd.EngravingRules.PageLeftMargin = 1;
        osmd.EngravingRules.PageRightMargin = 1;
        osmd.EngravingRules.PageTopMargin = 1;
      }
      osmd.zoom = width < 500 ? 0.62 : 0.78;
      await osmd.load(xml);
      if (current !== version) return;
      osmd.render();
      error = null;
    } catch (err) {
      if (current !== version) return;
      error = err instanceof Error ? err.message : 'Preview failed';
    }
  }
</script>

<div class="preview" bind:this={hostEl} aria-label="Preview of the traced staff"></div>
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
