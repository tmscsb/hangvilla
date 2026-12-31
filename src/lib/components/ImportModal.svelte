<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { importScore } from '$lib/interchange';
  import { readBackup } from '$lib/backup';
  import X from '@lucide/svelte/icons/x';
  import FileUp from '@lucide/svelte/icons/file-up';
  import Upload from '@lucide/svelte/icons/upload';

  interface Props {
    open: boolean;
    onClose: () => void;
  }

  let { open, onClose }: Props = $props();

  let text = $state('');
  let error = $state<string | null>(null);
  let dragging = $state(false);
  let fileInput = $state<HTMLInputElement | null>(null);

  $effect(() => {
    if (!open) return;
    text = '';
    error = null;
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') onClose(); }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  function importText(payload: string): void {
    const backup = readBackup(payload);
    if (backup) {
      app.addBackup(backup);
      onClose();
      return;
    }
    const result = importScore(payload);
    if (!result.ok) {
      error = result.error;
      return;
    }
    app.addImportedSheet(result.sheet);
    onClose();
  }

  async function importFile(file: File | undefined): Promise<void> {
    if (!file) return;
    error = null;
    try {
      importText(await file.text());
    } catch {
      error = `Could not read ${file.name}`;
    }
  }

  function onDrop(event: DragEvent): void {
    event.preventDefault();
    dragging = false;
    void importFile(event.dataTransfer?.files?.[0]);
  }
</script>

{#if open}
  <button
    class="fixed inset-0 z-[60] bg-black/35 [backdrop-filter:blur(2px)]"
    aria-label="Close import dialog"
    onclick={onClose}
  ></button>

  <div
    class="fixed left-1/2 top-1/2 z-[61] w-[min(92vw,460px)] -translate-x-1/2 -translate-y-1/2 rounded-xl border bg-[var(--surface)] p-5 shadow-[0_24px_60px_rgb(18_24_29/0.18)] {dragging ? 'border-[var(--accent)]' : 'border-[var(--line)]'}"
    role="dialog"
    aria-labelledby="import-title"
    aria-modal="true"
    tabindex="-1"
    ondragover={(event) => { event.preventDefault(); dragging = true; }}
    ondragleave={() => { dragging = false; }}
    ondrop={onDrop}
  >
    <div class="flex items-center justify-between gap-3 mb-4">
      <h2 id="import-title" class="font-serif text-[18px] font-semibold text-[var(--ink)]">Import a score</h2>
      <button
        class="grid h-10 w-10 place-items-center rounded-md text-[var(--ink-3)] hover:bg-[var(--surface-2)] hover:text-[var(--ink-2)]"
        onclick={onClose}
        aria-label="Close"
      >
        <X size={16} strokeWidth={1.8} />
      </button>
    </div>

    <div class="flex flex-col gap-4">
      <button
        class="flex flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-[var(--line)] px-3 py-5 text-[var(--ink-2)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
        onclick={() => fileInput?.click()}
      >
        <FileUp size={22} strokeWidth={1.6} />
        <span class="text-[13px] font-semibold">Choose a file</span>
        <span class="text-[11px] text-[var(--ink-3)]">MusicXML, a saved score (.json) or page text (.txt), or drop it here</span>
      </button>
      <input
        bind:this={fileInput}
        type="file"
        accept=".json,.xml,.musicxml,.txt,application/xml,text/xml,text/plain,application/json"
        class="hidden"
        onchange={(event) => { const input = event.currentTarget; void importFile(input.files?.[0]); input.value = ''; }}
      />

      <label class="flex flex-col gap-1.5">
        <span class="font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--ink-3)]">Or paste</span>
        <textarea
          class="min-h-[110px] rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 font-mono text-[12px] text-[var(--ink-2)] outline-none focus:border-[color:color-mix(in_oklch,_var(--accent)_70%,_var(--line))]"
          placeholder="A share link, a saved score, MusicXML or page text"
          bind:value={text}
          oninput={() => { error = null; }}
        ></textarea>
      </label>

      {#if error}
        <p class="text-[12px] text-[var(--accent)]">{error}</p>
      {/if}

      <div class="flex items-center justify-end gap-2">
        <button class="btn btn-ghost" onclick={onClose}>Cancel</button>
        <button
          class="inline-flex items-center justify-center gap-2 h-9 px-4 rounded-lg border border-[color:color-mix(in_oklch,_var(--accent)_70%,_black)] bg-[var(--accent)] text-[var(--key-white)] text-[13px] font-semibold transition-opacity hover:opacity-92 disabled:opacity-50"
          disabled={!text.trim()}
          onclick={() => importText(text)}
        ><Upload size={14} strokeWidth={1.8} />Import</button>
      </div>
    </div>
  </div>
{/if}
