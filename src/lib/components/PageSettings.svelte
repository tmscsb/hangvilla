<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { DEFAULT_PAGE_LAYOUT, PAGE_LIMITS, isDefaultPageLayout, type PageMeasure, type PaperSize } from '$lib/page-layout';
  import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
  import X from '@lucide/svelte/icons/x';

  /** Margins, sizes and gaps of the page. Not a dialog: the page stays in view and follows the sliders. */
  interface Props {
    phone: boolean;
  }

  let { phone }: Props = $props();

  const layout = $derived(app.pageLayout);
  const MEASURES: Array<{ key: PageMeasure; label: string; unit: string }> = [
    { key: 'size', label: 'Size of everything', unit: '%' },
    { key: 'text', label: 'Text (lyrics, title)', unit: '%' },
    { key: 'margin', label: 'Margin', unit: ' mm' },
    { key: 'titleGap', label: 'Gap under the title', unit: '%' },
    { key: 'lineGap', label: 'Gap between lines', unit: '%' },
    { key: 'staffGap', label: 'Gap between staves', unit: '%' },
  ];
  const PAPERS: Array<[PaperSize, string]> = [['a4', 'A4'], ['letter', 'Letter']];

  let dragging = false;

  // One slide is one undo step.
  function slide(key: PageMeasure, value: number): void {
    if (!dragging) {
      dragging = true;
      app.beginGesture();
    }
    app.setPageLayout({ [key]: value });
  }

  function release(): void {
    if (!dragging) return;
    dragging = false;
    app.endGesture();
  }
</script>

{#if app.pageSettingsOpen}
  <aside class={['page-panel', { phone }]} aria-label="Page layout">
    <header>
      <h2>Page layout</h2>
      {#if app.pageCount}<span class="count">{app.pageCount} {app.pageCount === 1 ? 'page' : 'pages'}</span>{/if}
      <button class="icon" onclick={() => app.setPageLayout(DEFAULT_PAGE_LAYOUT)} disabled={isDefaultPageLayout(layout)} aria-label="Back to the usual layout" title="Back to the usual layout"><RotateCcw size={15} /></button>
      <button class="icon" onclick={() => { app.pageSettingsOpen = false; }} aria-label="Close"><X size={17} /></button>
    </header>

    <div class="switches">
      <div class="choice" role="group" aria-label="How the score is shown">
        <button class={{ on: app.scoreView === 'page' }} aria-pressed={app.scoreView === 'page'} onclick={() => app.setScoreView('page')} title="Exactly as it is printed">Paper</button>
        <button class={{ on: app.scoreView === 'flow' }} aria-pressed={app.scoreView === 'flow'} onclick={() => app.setScoreView('flow')} title="Lines as wide as the screen; the print does not look like this">Fill screen</button>
      </div>
      <div class="choice" role="group" aria-label="Paper size">
        {#each PAPERS as [value, label] (value)}
          <button class={{ on: layout.paper === value }} aria-pressed={layout.paper === value} onclick={() => app.setPageLayout({ paper: value })}>{label}</button>
        {/each}
      </div>
    </div>

    <div class="measures">
      {#each MEASURES as { key, label, unit } (key)}
        <label>
          <span>{label}</span>
          <output>{layout[key]}{unit}</output>
          <input
            type="range"
            min={PAGE_LIMITS[key].min}
            max={PAGE_LIMITS[key].max}
            step={PAGE_LIMITS[key].step}
            value={layout[key]}
            oninput={(event) => slide(key, Number(event.currentTarget.value))}
            onchange={release}
          />
        </label>
      {/each}
    </div>
    <p>
      {app.scoreView === 'page' ? 'The PDF and the print look exactly like this page.' : 'Margins and pages show in the Paper view and in print.'}
      Kept with this score, and used for scores without a layout of their own.
    </p>
  </aside>
{/if}

<style>
  .page-panel {
    position: fixed;
    top: calc(env(safe-area-inset-top) + 58px);
    right: 14px;
    z-index: 35;
    display: grid;
    gap: 12px;
    width: 272px;
    max-height: calc(100dvh - 80px);
    padding: 12px 14px;
    overflow-y: auto;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--surface);
    color: var(--ink);
    box-shadow: 0 14px 40px rgb(0 0 0 / 0.18);
  }

  .page-panel.phone {
    top: auto;
    right: 0;
    bottom: 0;
    left: 0;
    gap: 8px;
    width: auto;
    padding-bottom: calc(10px + env(safe-area-inset-bottom));
    border-radius: 14px 14px 0 0;
  }

  header {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  h2 {
    margin: 0;
    font-size: 14px;
    font-weight: 700;
  }

  .count {
    margin-left: 6px;
    color: var(--ink-3);
    font: 500 11px 'JetBrains Mono', monospace;
  }

  .icon {
    display: grid;
    width: 32px;
    height: 32px;
    place-items: center;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--ink-2);
  }

  h2 ~ .icon:first-of-type {
    margin-left: auto;
  }

  .icon:disabled {
    opacity: 0.3;
  }

  .switches {
    display: grid;
    grid-template-columns: 3fr 2fr;
    gap: 6px;
  }

  .choice {
    display: flex;
    gap: 3px;
    padding: 3px;
    border: 1px solid var(--line);
    border-radius: 9px;
    background: var(--surface-2);
  }

  .choice button {
    flex: 1;
    min-height: 30px;
    padding: 0 4px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--ink-3);
    font: 600 12px Inter, sans-serif;
    white-space: nowrap;
  }

  .choice button.on {
    background: var(--surface);
    color: var(--ink);
    box-shadow: 0 1px 4px rgb(18 24 29 / 0.1);
  }

  .measures {
    display: grid;
    gap: 10px;
  }

  .phone .measures {
    grid-template-columns: 1fr 1fr;
    gap: 6px 16px;
  }

  label {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 2px 8px;
    color: var(--ink-2);
    font-size: 12px;
    font-weight: 600;
  }

  output {
    color: var(--ink-3);
    font: 500 11px 'JetBrains Mono', monospace;
  }

  input[type='range'] {
    grid-column: 1 / -1;
    width: 100%;
    accent-color: var(--accent);
  }

  p {
    margin: 0;
    color: var(--ink-3);
    font-size: 11px;
  }

  @media (pointer: coarse) {
    .icon {
      width: 40px;
      height: 40px;
    }

    .choice button {
      min-height: 38px;
    }
  }
</style>
