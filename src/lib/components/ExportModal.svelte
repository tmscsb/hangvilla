<script lang="ts">
  import { readNumber, writePref } from '$lib/prefs';
  import { untrack } from 'svelte';
  import { app } from '$lib/state.svelte';
  import { PRINT_SCALE_DEFAULT, PRINT_SCALE_MAX, PRINT_SCALE_MIN, clearPrintPages, downloadBlob, exportSheet, sanitizeFilename, printSheet, renderPrintPages, svgObjectUrl, type ExportFormat, type PaperSize } from '$lib/export';
  import { renderPiano } from '$lib/audio';
  import Printer from '@lucide/svelte/icons/printer';
  import Minus from '@lucide/svelte/icons/minus';
  import Plus from '@lucide/svelte/icons/plus';
  import X from '@lucide/svelte/icons/x';
  import FileDown from '@lucide/svelte/icons/file-down';
  import FileImage from '@lucide/svelte/icons/file-image';
  import FileCode from '@lucide/svelte/icons/file-code';
  import Music from '@lucide/svelte/icons/music';
  import Headphones from '@lucide/svelte/icons/headphones';
  import Share2 from '@lucide/svelte/icons/share-2';
  import Download from '@lucide/svelte/icons/download';
  import { audioMixes, exportAudio, type AudioFile } from '$lib/audio-export';
  import { partKey, scoreParts, type OthersLevel } from '$lib/parts';

  interface Props {
    open: boolean;
    onClose: () => void;
  }

  let { open, onClose }: Props = $props();

  const sheet = $derived(app.currentSheet);
  let format = $state<ExportFormat | 'audio'>('pdf');
  let paper = $state<PaperSize>('a4');
  let title = $state('');
  let composer = $state('');
  let busy = $state(false);
  // Print size: remembered between visits.
  let scale = $state(readScale());
  let previews = $state<string[]>([]);
  let previewing = $state(false);
  // Parts left out of the printout (all printed when the dialog opens).
  let hiddenParts = $state<string[]>([]);
  const parts = $derived(sheet ? scoreParts(sheet) : []);

  function togglePart(key: string): void {
    if (hiddenParts.includes(key)) hiddenParts = hiddenParts.filter(other => other !== key);
    else if (hiddenParts.length < parts.length - 1) hiddenParts = [...hiddenParts, key];
  }

  function readScale(): number {
    return readNumber('printSize', PRINT_SCALE_MIN, PRINT_SCALE_MAX, PRINT_SCALE_DEFAULT);
  }

  function setScale(value: number) {
    scale = Math.max(PRINT_SCALE_MIN, Math.min(PRINT_SCALE_MAX, Math.round(value * 20) / 20));
    writePref('printSize', scale);
  }

  // Live preview of the printed pages: redrawn (shortly after the last change) when the size, paper or title change.
  let previewVersion = 0;
  $effect(() => {
    if (!open || !sheet || format !== 'pdf') return;
    const options = { paper, scale, title: title.trim() || sheet.title, composer: composer.trim() || undefined, partNames: app.partNames, hiddenParts: [...hiddenParts] };
    const version = ++previewVersion;
    previewing = true;
    const timer = setTimeout(async () => {
      try {
        const pages = await renderPrintPages(sheet, options);
        if (version !== previewVersion) return;
        previews.forEach(url => URL.revokeObjectURL(url));
        previews = pages.map(svgObjectUrl);
      } catch {
        // The preview is a convenience; the export itself reports errors.
      } finally {
        if (version === previewVersion) previewing = false;
      }
    }, 250);
    return () => clearTimeout(timer);
  });

  $effect(() => {
    if (open) return;
    clearPrintPages();
    untrack(() => {
      previews.forEach(url => URL.revokeObjectURL(url));
      previews = [];
    });
  });

  async function handlePrint() {
    if (!sheet) return;
    busy = true;
    error = null;
    try {
      await printSheet(sheet, { paper, scale, title: title.trim() || sheet.title, composer: composer.trim() || undefined, partNames: app.partNames, hiddenParts });
    } catch (e) {
      error = (e as Error).message ?? 'Printing failed';
    } finally {
      busy = false;
    }
  }
  let error = $state<string | null>(null);
  // Audio: which files, how loud the other voices are, what was made.
  const mixes = $derived(sheet ? audioMixes(sheet) : []);
  let chosenMixes = $state<string[]>([]);
  let others = $state<Extract<OthersLevel, 'soft' | 'mute'>>('soft');
  let progress = $state('');
  let audioFiles = $state<AudioFile[]>([]);
  const canShare = $derived(typeof navigator !== 'undefined' && typeof navigator.canShare === 'function');

  $effect(() => {
    if (open && sheet) {
      title = sheet.title;
      hiddenParts = [];
      error = null;
      audioFiles = [];
      chosenMixes = audioMixes(sheet).map(mix => mix.key);
    }
  });

  function toggleMix(key: string) {
    chosenMixes = chosenMixes.includes(key) ? chosenMixes.filter(other => other !== key) : [...chosenMixes, key];
    audioFiles = [];
  }

  async function makeAudio() {
    if (!sheet || !chosenMixes.length) return;
    busy = true;
    error = null;
    audioFiles = [];
    try {
      audioFiles = await exportAudio(sheet, {
        mixes: chosenMixes,
        others,
        tempoFactor: app.tempoFactor, // the speed set in the playback bar
        baseName: sanitizeFilename(title.trim() || sheet.title),
        render: (events, seconds) => renderPiano(events, seconds),
        onProgress: text => { progress = text; },
      });
    } catch (e) {
      error = (e as Error).message || 'Could not make the audio (are the piano sounds loaded?)';
    } finally {
      busy = false;
      progress = '';
    }
  }

  function asFiles(list: AudioFile[]): File[] {
    return list.map(file => new File([file.blob], file.name, { type: 'audio/mpeg' }));
  }

  async function shareAudio() {
    const files = asFiles(audioFiles);
    if (!navigator.canShare?.({ files })) {
      error = 'This browser cannot share files; use Download.';
      return;
    }
    try {
      await navigator.share({ files, title: title.trim() || sheet?.title });
    } catch (e) {
      if ((e as Error).name !== 'AbortError') error = (e as Error).message;
    }
  }

  function downloadAudio(file: AudioFile) {
    downloadBlob(file.blob, file.name);
  }

  function sizeText(bytes: number): string {
    return bytes > 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.round(bytes / 1e3)} kB`;
  }

  $effect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') onClose(); }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  async function handleExport() {
    if (!sheet) return;
    if (format === 'audio') return makeAudio();
    busy = true;
    error = null;
    try {
      await exportSheet(sheet, { format, paper, scale, title: title.trim() || sheet.title, composer: composer.trim() || undefined, partNames: app.partNames, hiddenParts });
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
      {#if format !== 'audio'}
      <label class="flex flex-col gap-1.5">
        <span class="font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--ink-3)]">Composer (optional)</span>
        <input
          class="h-9 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 text-[13px] text-[var(--ink-2)] outline-none transition-colors focus:border-[color:color-mix(in_oklch,_var(--accent)_70%,_var(--line))] focus:shadow-[0_0_0_2px_color-mix(in_oklch,_var(--accent)_16%,_transparent)]"
          bind:value={composer}
          placeholder="e.g. arr. by ..."
        />
      </label>
      {/if}

      <!-- Format -->
      <div class="flex flex-col gap-1.5">
        <span class="font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--ink-3)]">Format</span>
        <div class="grid grid-cols-3 gap-2">
          {#each [
            { v: 'pdf' as const, label: 'PDF', Icon: FileDown },
            { v: 'png' as const, label: 'PNG', Icon: FileImage },
            { v: 'svg' as const, label: 'SVG', Icon: FileCode },
            { v: 'midi' as const, label: 'MIDI', Icon: Music },
            { v: 'musicxml' as const, label: 'XML', Icon: FileCode },
            { v: 'audio' as const, label: 'Audio', Icon: Headphones },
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

      {#if format !== 'audio' && parts.length > 1}
        <div class="flex flex-col gap-1.5">
          <span class="font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--ink-3)]">Parts</span>
          <div class="flex flex-wrap gap-1.5">
            {#each parts as part (partKey(part))}
              {@const on = !hiddenParts.includes(partKey(part))}
              <button
                class="h-8 rounded-full border px-3 text-[12px] font-semibold transition-colors {on ? 'border-[var(--accent)] bg-[color:color-mix(in_oklch,_var(--accent)_12%,_var(--surface))] text-[var(--ink)]' : 'border-[var(--line)] text-[var(--ink-3)] line-through'}"
                onclick={() => togglePart(partKey(part))}
                aria-pressed={on}
                title={on ? `Leave ${part.label} out` : `Print ${part.label}`}
              >{part.label}</button>
            {/each}
          </div>
          {#if hiddenParts.length}
            <span class="text-[11px] text-[var(--ink-3)]">Left out: {parts.filter(part => hiddenParts.includes(partKey(part))).map(part => part.label).join(', ')}. The score itself is not changed.</span>
          {/if}
        </div>
      {/if}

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

      {#if format === 'pdf' || format === 'png' || format === 'svg'}
        <div class="flex flex-col gap-1.5">
          <span class="font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--ink-3)]">Size of notes and lyrics</span>
          <div class="flex items-center gap-2">
            <button class="grid h-9 w-9 place-items-center rounded-lg border border-[var(--line)] text-[var(--ink-2)] hover:bg-[var(--surface-2)] disabled:opacity-40" onclick={() => setScale(scale - 0.05)} disabled={scale <= PRINT_SCALE_MIN} aria-label="Smaller"><Minus size={15} strokeWidth={1.8} /></button>
            <input class="flex-1 accent-[var(--accent)]" type="range" min={PRINT_SCALE_MIN} max={PRINT_SCALE_MAX} step="0.05" value={scale} oninput={event => setScale(Number(event.currentTarget.value))} aria-label="Size of notes and lyrics" />
            <button class="grid h-9 w-9 place-items-center rounded-lg border border-[var(--line)] text-[var(--ink-2)] hover:bg-[var(--surface-2)] disabled:opacity-40" onclick={() => setScale(scale + 0.05)} disabled={scale >= PRINT_SCALE_MAX} aria-label="Larger"><Plus size={15} strokeWidth={1.8} /></button>
            <span class="w-11 text-right text-[12px] font-semibold tabular-nums text-[var(--ink-2)]">{Math.round(scale * 100)}%</span>
          </div>
          {#if format === 'pdf'}
            <div class="flex items-start gap-2 overflow-x-auto rounded-lg bg-[var(--surface-2)] p-2" class:opacity-60={previewing}>
              {#each previews as url, index (url)}
                <img src={url} alt="Page {index + 1}" class="h-[150px] w-auto flex-none rounded-sm bg-white shadow-[0_1px_4px_rgb(18_24_29/0.18)]" />
              {:else}
                <span class="h-[150px] text-[12px] text-[var(--ink-3)]">Laying out pages…</span>
              {/each}
            </div>
            <span class="text-[11px] text-[var(--ink-3)]">{previews.length} {previews.length === 1 ? 'page' : 'pages'}. Bigger notes fit fewer bars on a line.</span>
          {/if}
        </div>
      {/if}

      {#if format === 'audio'}
        <div class="flex flex-col gap-1.5">
          <span class="font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--ink-3)]">Files (MP3)</span>
          <div class="flex flex-wrap gap-1.5">
            {#each mixes as mix (mix.key)}
              {@const on = chosenMixes.includes(mix.key)}
              <button
                class="h-8 rounded-full border px-3 text-[12px] font-semibold transition-colors {on ? 'border-[var(--accent)] bg-[color:color-mix(in_oklch,_var(--accent)_12%,_var(--surface))] text-[var(--ink)]' : 'border-[var(--line)] text-[var(--ink-3)]'}"
                onclick={() => toggleMix(mix.key)}
                aria-pressed={on}
              >{mix.label}</button>
            {/each}
          </div>
          <span class="text-[11px] text-[var(--ink-3)]">One file per choice: in a voice's file that voice is loud. At the speed set for playback: {Math.round((sheet?.tempo ?? 0) * app.tempoFactor)} bpm{app.tempoFactor !== 1 ? ` (${Math.round(app.tempoFactor * 100)}% of ${sheet?.tempo})` : ''}.</span>
        </div>
        <div class="flex flex-col gap-1.5">
          <span class="font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--ink-3)]">Other voices in a voice's file</span>
          <div class="inline-flex h-9 items-center gap-0.5 rounded-lg border border-[var(--line)] bg-[color:color-mix(in_oklch,_var(--surface-2)_60%,_transparent)] p-[3px]">
            <button class="h-full flex-1 rounded-md text-[12px] font-semibold transition-colors {others === 'soft' ? 'bg-[var(--surface)] text-[var(--ink-2)] shadow-[0_1px_4px_rgb(18_24_29/0.10)]' : 'text-[var(--ink-3)] hover:text-[var(--ink-2)]'}" onclick={() => { others = 'soft'; audioFiles = []; }}>Soft</button>
            <button class="h-full flex-1 rounded-md text-[12px] font-semibold transition-colors {others === 'mute' ? 'bg-[var(--surface)] text-[var(--ink-2)] shadow-[0_1px_4px_rgb(18_24_29/0.10)]' : 'text-[var(--ink-3)] hover:text-[var(--ink-2)]'}" onclick={() => { others = 'mute'; audioFiles = []; }}>Silent</button>
          </div>
        </div>
        {#if busy && progress}
          <p class="text-[12px] text-[var(--ink-3)]">{progress}</p>
        {/if}
        {#if audioFiles.length}
          <ul class="flex flex-col gap-1">
            {#each audioFiles as file (file.key)}
              <li class="flex items-center justify-between gap-2 rounded-lg border border-[var(--line)] px-3 py-1.5 text-[12px] text-[var(--ink-2)]">
                <span class="truncate">{file.name} <span class="text-[var(--ink-3)]">· {sizeText(file.blob.size)}</span></span>
                <button class="grid h-7 w-7 place-items-center rounded-md hover:bg-[var(--surface-2)]" onclick={() => downloadAudio(file)} aria-label="Download {file.name}"><Download size={15} strokeWidth={1.8} /></button>
              </li>
            {/each}
          </ul>
        {/if}
      {/if}

      {#if error}
        <p class="text-[12px] text-[var(--accent)]">{error}</p>
      {/if}

      <div class="flex items-center justify-end gap-2 pt-2">
        <button class="btn btn-ghost" onclick={onClose} disabled={busy}>Cancel</button>
        {#if format === 'pdf'}
          <button class="btn" onclick={handlePrint} disabled={busy}><Printer size={14} strokeWidth={1.8} />Print</button>
        {/if}
        {#if format === 'audio' && audioFiles.length}
          {#if canShare}
            <button class="btn" onclick={shareAudio}><Share2 size={14} strokeWidth={1.8} />Share</button>
          {/if}
          <button class="btn" onclick={() => audioFiles.forEach(downloadAudio)}><Download size={14} strokeWidth={1.8} />Download all</button>
        {:else}
        <button
          class="inline-flex items-center justify-center gap-2 h-9 px-4 rounded-lg border border-[color:color-mix(in_oklch,_var(--accent)_70%,_black)] bg-[var(--accent)] text-[var(--key-white)] text-[13px] font-semibold transition-opacity hover:opacity-92 disabled:opacity-50"
          onclick={handleExport}
          disabled={busy || (format === 'audio' && !chosenMixes.length)}
        >
          {busy ? 'Exporting…' : format === 'audio' ? 'Make audio' : format === 'pdf' ? 'Download PDF' : 'Download'}
        </button>
        {/if}
      </div>
    </div>
  </div>
{/if}
