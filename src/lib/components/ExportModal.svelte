<script lang="ts">
  import { app } from '$lib/state.svelte';
  import type { ExportFormat, PaperSize } from '$lib/export';
  import X from '@lucide/svelte/icons/x';
  import FileDown from '@lucide/svelte/icons/file-down';
  import FileImage from '@lucide/svelte/icons/file-image';
  import FileCode from '@lucide/svelte/icons/file-code';
  import Music from '@lucide/svelte/icons/music';

  interface Props {
    open: boolean;
    onClose: () => void;
  }

  let { open, onClose }: Props = $props();

  const sheet = $derived(app.currentSheet);
  let format = $state<ExportFormat>('pdf');
  let paper = $state<PaperSize>('a4');
  let title = $state('');
  let composer = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);

  $effect(() => {
    if (open && sheet) {
      title = sheet.title;
      error = null;
    }
  });

  $effect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') onClose(); }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  async function handleExport() {
    if (!sheet) return;
    busy = true;
    error = null;
    try {
      const { exportSheet } = await import('$lib/export');
      await exportSheet(sheet, { format, paper, title: title.trim() || sheet.title, composer: composer.trim() || undefined });
      onClose();
    } catch (e) {
      error = (e as Error).message ?? 'Export failed';
    } finally {
      busy = false;
    }
  }
</script>

{#if open}
  <button
    class="fixed inset-0 z-[60] bg-black/35 [backdrop-filter:blur(2px)]"
    aria-label="Close export dialog"
    onclick={onClose}
  ></button>

  <div
    class="fixed left-1/2 top-1/2 z-[61] w-[min(92vw,460px)] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-5 shadow-[0_24px_60px_rgb(18_24_29/0.18)]"
    role="dialog"
    aria-labelledby="export-title"
    aria-modal="true"
  >
    <div class="flex items-center justify-between gap-3 mb-4">
      <h2 id="export-title" class="font-serif text-[18px] font-semibold text-[var(--ink)]">Export sheet</h2>
      <button
        class="grid h-8 w-8 place-items-center rounded-md text-[var(--ink-3)] hover:bg-[var(--surface-2)] hover:text-[var(--ink-2)] focus-visible:outline-2 focus-visible:outline-[color:color-mix(in_oklch,_var(--accent)_60%,_transparent)]"
        onclick={onClose}
        aria-label="Close"
      >
        <X size={16} strokeWidth={1.8} />
      </button>
    </div>

    <div class="flex flex-col gap-4">
      <!-- Title -->
      <label class="flex flex-col gap-1.5">
        <span class="font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--ink-3)]">Title</span>
        <input
          class="h-9 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 text-[13px] text-[var(--ink-2)] outline-none transition-colors focus:border-[color:color-mix(in_oklch,_var(--accent)_70%,_var(--line))] focus:shadow-[0_0_0_2px_color-mix(in_oklch,_var(--accent)_16%,_transparent)]"
          bind:value={title}
          placeholder="Sheet title"
        />
      </label>

      <!-- Composer -->
      <label class="flex flex-col gap-1.5">
        <span class="font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--ink-3)]">Composer (optional)</span>
        <input
          class="h-9 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 text-[13px] text-[var(--ink-2)] outline-none transition-colors focus:border-[color:color-mix(in_oklch,_var(--accent)_70%,_var(--line))] focus:shadow-[0_0_0_2px_color-mix(in_oklch,_var(--accent)_16%,_transparent)]"
          bind:value={composer}
          placeholder="e.g. arr. by ..."
        />
      </label>

      <!-- Format -->
      <div class="flex flex-col gap-1.5">
        <span class="font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--ink-3)]">Format</span>
        <div class="grid grid-cols-5 gap-2">
          {#each [
            { v: 'pdf' as const, label: 'PDF', Icon: FileDown },
            { v: 'png' as const, label: 'PNG', Icon: FileImage },
            { v: 'svg' as const, label: 'SVG', Icon: FileCode },
            { v: 'midi' as const, label: 'MIDI', Icon: Music },
            { v: 'musicxml' as const, label: 'XML', Icon: FileCode },
          ] as opt}
            {@const active = format === opt.v}
            <button
              class="flex flex-col items-center justify-center gap-1.5 rounded-lg border px-2 py-3 transition-all
                {active
                  ? 'border-[color:color-mix(in_oklch,_var(--accent)_70%,_black)] bg-[var(--accent)] text-[var(--key-white)] shadow-[0_3px_12px_color-mix(in_oklch,_var(--accent)_28%,_transparent)]'
                  : 'border-[var(--line)] bg-[var(--surface)] text-[var(--ink-2)] hover:border-[color:color-mix(in_oklch,_var(--muted)_55%,_var(--line))] hover:bg-[color:color-mix(in_oklch,_var(--surface-2)_54%,_white)]'}"
              onclick={() => { format = opt.v; }}
              aria-pressed={active}
            >
              <opt.Icon size={18} strokeWidth={1.8} />
              <span class="text-[12px] font-semibold">{opt.label}</span>
            </button>
          {/each}
        </div>
      </div>

      <!-- Paper size (only for PDF) -->
      {#if format === 'pdf'}
        <div class="flex flex-col gap-1.5">
          <span class="font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--ink-3)]">Paper</span>
          <div class="inline-flex h-9 items-center gap-0.5 rounded-lg border border-[var(--line)] bg-[color:color-mix(in_oklch,_var(--surface-2)_60%,_transparent)] p-[3px]">
            <button
              class="h-full flex-1 rounded-md text-[12px] font-semibold transition-colors {paper === 'a4' ? 'bg-[var(--surface)] text-[var(--ink-2)] shadow-[0_1px_4px_rgb(18_24_29/0.10)]' : 'text-[var(--ink-3)] hover:text-[var(--ink-2)]'}"
              onclick={() => { paper = 'a4'; }}
            >A4</button>
            <button
              class="h-full flex-1 rounded-md text-[12px] font-semibold transition-colors {paper === 'letter' ? 'bg-[var(--surface)] text-[var(--ink-2)] shadow-[0_1px_4px_rgb(18_24_29/0.10)]' : 'text-[var(--ink-3)] hover:text-[var(--ink-2)]'}"
              onclick={() => { paper = 'letter'; }}
            >Letter</button>
          </div>
        </div>
      {/if}

      {#if error}
        <p class="text-[12px] text-[var(--accent)]">{error}</p>
      {/if}

      <div class="flex items-center justify-end gap-2 pt-2">
        <button class="btn btn-ghost" onclick={onClose} disabled={busy}>Cancel</button>
        <button
          class="inline-flex items-center justify-center gap-2 h-9 px-4 rounded-lg border border-[color:color-mix(in_oklch,_var(--accent)_70%,_black)] bg-[var(--accent)] text-[var(--key-white)] text-[13px] font-semibold transition-opacity hover:opacity-92 disabled:opacity-50"
          onclick={handleExport}
          disabled={busy}
        >
          {busy ? 'Exporting…' : 'Download'}
        </button>
      </div>
    </div>
  </div>
{/if}
