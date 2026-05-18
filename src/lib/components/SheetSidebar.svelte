<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { getShareUrl } from '$lib/sheet-url';
  import { importImageFile } from '$lib/image-omr';
  import type { Sheet } from '$lib/music';
  import Copy from '@lucide/svelte/icons/copy';
  import Download from '@lucide/svelte/icons/download';
  import FileUp from '@lucide/svelte/icons/file-up';
  import Plus from '@lucide/svelte/icons/plus';
  import Share2 from '@lucide/svelte/icons/share-2';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import Upload from '@lucide/svelte/icons/upload';
  import X from '@lucide/svelte/icons/x';

  let newTitle = $state('');
  let editingId = $state<string | null>(null);
  let editTitle = $state('');
  let showImport = $state(false);
  let importText = $state('');
  let imageImportStatus = $state('');
  let imageImportBusy = $state(false);
  let imageDebugUrl = $state('');
  let imageDebugJsonUrl = $state('');
  let copiedSheetId = $state<string | null>(null);
  let copiedTimer: ReturnType<typeof setTimeout> | null = null;

  function createSheet() {
    app.addSheet(newTitle.trim() || 'Untitled');
    newTitle = '';
  }

  function startEdit(id: string, title: string) {
    editingId = id; editTitle = title;
  }

  function commitEdit() {
    if (editingId && editTitle.trim()) app.renameSheet(editingId, editTitle.trim());
    editingId = null;
  }

  function handleExport(id: string) {
    const json = app.exportSheet(id);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const s = app.sheets.find(x => x.id === id);
    a.download = `${s?.title ?? 'sheet'}.json`;
    a.click();
  }

  function copyWithFallback(text: string): void {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    document.body.removeChild(textarea);
  }

  async function handleCopyLink(sheet: Sheet) {
    const url = getShareUrl(sheet);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        copyWithFallback(url);
      }
      copiedSheetId = sheet.id;
      if (copiedTimer) clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => { copiedSheetId = null; }, 1600);
    } catch {
      copyWithFallback(url);
      copiedSheetId = sheet.id;
      if (copiedTimer) clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => { copiedSheetId = null; }, 1600);
    }
  }

  function handleFileImport(e: Event) {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const r = new FileReader();
    r.onload = () => { if (typeof r.result === 'string') app.importSheet(r.result); };
    r.readAsText(file);
  }

  async function handleImageImport(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file || imageImportBusy) return;

    imageImportBusy = true;
    imageImportStatus = 'Reading scan...';
    if (imageDebugUrl) URL.revokeObjectURL(imageDebugUrl);
    if (imageDebugJsonUrl) URL.revokeObjectURL(imageDebugJsonUrl);
    imageDebugUrl = '';
    imageDebugJsonUrl = '';
    try {
      const result = await importImageFile(file);
      const warnings = result.stats.warnings.length ? ` ${result.stats.warnings[0]}` : '';
      imageImportStatus = `Trace ready. ${result.stats.stavesDetected} image staves detected.${warnings}`;
      imageDebugUrl = result.debugOverlayUrl ?? '';
      imageDebugJsonUrl = URL.createObjectURL(new Blob([JSON.stringify(result.debug, null, 2)], { type: 'application/json' }));
      if (result.sourceImageUrl) app.setTraceImage(result.sourceImageUrl, result.debug);
    } catch (error) {
      imageImportStatus = error instanceof Error ? error.message : 'Image import failed.';
    } finally {
      imageImportBusy = false;
      input.value = '';
    }
  }
</script>

<aside class="sheet-sidebar">
  <div class="sheet-sidebar__header">
    <div>
      <h2>SHEETS</h2>
      <p>{app.sheets.length} {app.sheets.length === 1 ? 'score' : 'scores'}</p>
    </div>
  </div>

  <div class="sheet-list">
    {#each app.sheets as sheet}
      <div
        class="sheet-item"
        class:active={app.currentSheetId === sheet.id}
      >
        {#if editingId === sheet.id}
          <input
            class="sheet-edit"
            bind:value={editTitle}
            onblur={commitEdit}
            onkeydown={(e) => {
              if (e.key === 'Enter') commitEdit();
              if (e.key === 'Escape') editingId = null;
              e.stopPropagation();
            }}
            onclick={(e) => e.stopPropagation()}
          />
        {:else}
          <button
            class="sheet-main"
            onclick={() => { app.currentSheetId = sheet.id; }}
            ondblclick={(e) => { e.stopPropagation(); startEdit(sheet.id, sheet.title); }}
            onkeydown={(e) => {
              if (e.key === 'F2') {
                e.stopPropagation();
                startEdit(sheet.id, sheet.title);
              }
            }}
            aria-label={`Select ${sheet.title}`}
          >
            <span
              class="sheet-title"
            >{sheet.title}</span>
            <span class="sheet-meta">
              {sheet.timeSignature[0]}/{sheet.timeSignature[1]} · {sheet.tempo}bpm · {sheet.staves.length}st
            </span>
          </button>
          <div class="sheet-actions">
            <button
              class="sheet-action"
              title="Duplicate"
              aria-label="Duplicate sheet"
              onclick={(e) => { e.stopPropagation(); app.duplicateSheet(sheet.id); }}
            ><Copy size={13} strokeWidth={1.8} /></button>
            <button
              class="sheet-action"
              title={copiedSheetId === sheet.id ? 'Copied link' : 'Copy link'}
              aria-label={`Copy ${sheet.title} link`}
              onclick={(e) => { e.stopPropagation(); handleCopyLink(sheet); }}
            ><Share2 size={13} strokeWidth={1.8} /></button>
            <button
              class="sheet-action"
              title="Export"
              aria-label="Export sheet"
              onclick={(e) => { e.stopPropagation(); handleExport(sheet.id); }}
            ><Download size={13} strokeWidth={1.8} /></button>
            <button
              class="sheet-action sheet-action--danger"
              title="Delete"
              aria-label="Delete sheet"
              onclick={(e) => { e.stopPropagation(); app.deleteSheet(sheet.id); }}
            ><Trash2 size={13} strokeWidth={1.8} /></button>
          </div>
        {/if}
      </div>
    {/each}
  </div>

  <div class="sheet-sidebar__footer">
    <div class="new-sheet">
      <input
        class="sheet-input"
        placeholder="New sheet"
        bind:value={newTitle}
        onkeydown={(e) => e.key === 'Enter' && createSheet()}
      />
      <button
        class="btn btn-icon sheet-create"
        onclick={createSheet}
        title="Create sheet"
        aria-label="Create sheet"
      ><Plus size={15} strokeWidth={2} /></button>
    </div>

    {#if showImport}
      <textarea
        class="sheet-import"
        placeholder="Paste JSON"
        bind:value={importText}
      ></textarea>
      <div class="import-actions">
        <button
          class="btn btn-small sheet-import-btn"
          onclick={() => { app.importSheet(importText); importText = ''; showImport = false; }}
        ><Upload size={13} strokeWidth={1.8} />Import</button>
        <button
          class="btn btn-icon btn-small"
          onclick={() => { showImport = false; importText = ''; }}
          aria-label="Cancel import"
        ><X size={13} strokeWidth={1.8} /></button>
      </div>
    {:else}
      <div class="import-actions">
        <button
          class="btn btn-small btn-ghost sheet-import-toggle"
          onclick={() => showImport = true}
        ><Upload size={13} strokeWidth={1.8} />Import JSON</button>
        <label
          class="btn btn-icon btn-small sheet-file"
          title="Import file"
          aria-label="Import file"
        >
          <FileUp size={13} strokeWidth={1.8} />
          <input type="file" accept=".json" style="display: none;" onchange={handleFileImport}/>
        </label>
      </div>
      <label
        class="btn btn-small btn-ghost image-import"
        class:disabled={imageImportBusy}
        title="Import clean sheet image"
        aria-label="Import clean sheet image"
      >
        <FileUp size={13} strokeWidth={1.8} />
        {imageImportBusy ? 'Reading scan' : 'Open trace image'}
        <input type="file" accept="image/png,image/jpeg,image/webp,image/bmp" style="display: none;" onchange={handleImageImport} disabled={imageImportBusy}/>
      </label>
      {#if imageImportStatus}
        <p class="import-status">{imageImportStatus}</p>
      {/if}
      {#if imageDebugUrl || (app.traceImageUrl && app.traceDebug)}
        <div class="debug-links">
          {#if imageDebugUrl}
            <a href={imageDebugUrl} target="_blank" rel="noreferrer">Open overlay</a>
            <a href={imageDebugUrl} download="omr-detection-overlay.png">Download overlay</a>
          {/if}
          <button type="button" onclick={() => { app.traceOpen = true; }}>Reopen trace</button>
          {#if imageDebugJsonUrl}
            <a href={imageDebugJsonUrl} download="omr-detection-data.json">Download data</a>
          {/if}
        </div>
      {/if}
    {/if}
  </div>
</aside>

<style>
  .sheet-sidebar {
    display: flex;
    width: min(286px, 86vw);
    min-width: min(286px, 86vw);
    height: 100%;
    flex-shrink: 0;
    flex-direction: column;
    overflow: hidden;
    border-right: 1px solid var(--line);
    background: color-mix(in oklch, var(--surface) 94%, var(--bg));
    box-shadow: 12px 0 32px rgb(18 24 29 / 0.1);
  }

  .sheet-sidebar__header,
  .sheet-sidebar__footer {
    flex-shrink: 0;
    border-color: var(--line);
    background: color-mix(in oklch, var(--surface) 86%, var(--bg));
  }

  .sheet-sidebar__header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 52px;
    padding: 10px 14px;
    border-bottom: 1px solid var(--line);
  }

  .sheet-sidebar__header h2 {
    margin: 0;
    color: var(--ink);
    font-family: Inter, ui-sans-serif, system-ui, sans-serif;
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.08em;
  }

  .sheet-sidebar__header p {
    margin: 4px 0 0;
    color: var(--ink-3);
    font-family: "JetBrains Mono", ui-monospace, monospace;
    font-size: 10px;
    line-height: 1;
  }

  .sheet-list {
    flex: 1;
    overflow-y: auto;
    padding: 8px;
    scrollbar-color: var(--line) transparent;
    scrollbar-width: thin;
  }

  .sheet-item {
    position: relative;
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 10px 10px 9px;
    border: 1px solid transparent;
    border-radius: 8px;
    transition: background 120ms, border-color 120ms, box-shadow 120ms;
  }

  .sheet-item + .sheet-item {
    margin-top: 4px;
  }

  .sheet-item:hover {
    border-color: color-mix(in oklch, var(--muted) 34%, var(--line));
    background: color-mix(in oklch, var(--surface-2) 54%, transparent);
  }

  .sheet-item.active {
    border-color: color-mix(in oklch, var(--accent) 54%, var(--line));
    background: color-mix(in oklch, var(--accent) 8%, var(--surface));
    box-shadow: 0 0 0 1px color-mix(in oklch, var(--accent) 18%, transparent);
  }

  .sheet-item.active::before {
    position: absolute;
    top: 10px;
    bottom: 10px;
    left: -1px;
    width: 3px;
    border-radius: 999px;
    background: var(--accent);
    content: "";
  }

  .sheet-main {
    display: flex;
    min-width: 0;
    flex: 1;
    flex-direction: column;
    align-items: stretch;
    padding: 0;
    border: 0;
    background: transparent;
    cursor: pointer;
    text-align: left;
  }

  .sheet-title {
    min-width: 0;
    flex: 1;
    overflow: hidden;
    color: var(--ink);
    font-family: Inter, ui-sans-serif, system-ui, sans-serif;
    font-size: 13px;
    font-weight: 650;
    line-height: 1.25;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .sheet-meta {
    margin-top: 5px;
    color: var(--ink-3);
    font-family: "JetBrains Mono", ui-monospace, monospace;
    font-size: 10px;
    line-height: 1;
    letter-spacing: 0.03em;
  }

  .sheet-actions {
    display: flex;
    flex-shrink: 0;
    gap: 2px;
    margin-top: -2px;
    opacity: 0;
    transition: opacity 120ms;
  }

  .sheet-item:hover .sheet-actions,
  .sheet-item:focus-within .sheet-actions,
  .sheet-item.active .sheet-actions {
    opacity: 1;
  }

  .sheet-action {
    display: grid;
    width: 24px;
    height: 24px;
    place-items: center;
    border: 1px solid transparent;
    border-radius: 6px;
    background: transparent;
    color: var(--ink-3);
    cursor: pointer;
    transition: background 120ms, border-color 120ms, color 120ms;
  }

  .sheet-action:hover {
    border-color: var(--line);
    background: var(--surface);
    color: var(--ink);
  }

  .sheet-action--danger:hover {
    color: var(--accent);
  }

  .sheet-sidebar__footer {
    padding: 10px 12px 12px;
    border-top: 1px solid var(--line);
  }

  .new-sheet,
  .import-actions {
    display: flex;
    gap: 7px;
  }

  .new-sheet {
    margin-bottom: 8px;
  }

  .sheet-input,
  .sheet-edit,
  .sheet-import {
    width: 100%;
    border: 1px solid var(--line);
    border-radius: 8px;
    outline: none;
    background: var(--surface);
    color: var(--ink);
    font-family: Inter, ui-sans-serif, system-ui, sans-serif;
    font-size: 12px;
    transition: border-color 130ms, box-shadow 130ms;
  }

  .sheet-input {
    min-width: 0;
    flex: 1;
    height: 32px;
    padding: 0 10px;
  }

  .sheet-edit {
    height: 30px;
    padding: 0 9px;
  }

  .sheet-import {
    display: block;
    height: 72px;
    margin-bottom: 7px;
    padding: 8px;
    resize: none;
    font-family: "JetBrains Mono", ui-monospace, monospace;
    font-size: 10px;
  }

  .sheet-input:focus,
  .sheet-edit:focus,
  .sheet-import:focus {
    border-color: color-mix(in oklch, var(--accent) 70%, var(--line));
    box-shadow: 0 0 0 2px color-mix(in oklch, var(--accent) 14%, transparent);
  }

  .sheet-create,
  .sheet-import-btn {
    border-color: color-mix(in oklch, var(--accent) 76%, black);
    background: var(--accent);
    color: var(--key-white);
  }

  .sheet-import-btn,
  .sheet-import-toggle {
    flex: 1;
  }

  .image-import {
    display: flex;
    width: 100%;
    margin-top: 7px;
  }

  .image-import.disabled {
    opacity: 0.6;
    pointer-events: none;
  }

  .import-status {
    margin: 7px 0 0;
    color: var(--ink-3);
    font-family: Inter, ui-sans-serif, system-ui, sans-serif;
    font-size: 11px;
    line-height: 1.35;
  }

  .debug-links {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 10px;
    margin-top: 6px;
    font-family: Inter, ui-sans-serif, system-ui, sans-serif;
    font-size: 11px;
    line-height: 1.25;
  }

  .debug-links a {
    color: var(--accent);
    text-decoration: none;
  }

  .debug-links button {
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--accent);
    cursor: pointer;
    font: inherit;
  }

  .debug-links a:hover,
  .debug-links button:hover {
    text-decoration: underline;
  }

  .sheet-file input {
    display: none;
  }

  @media (max-width: 699px) {
    .sheet-sidebar {
      width: min(320px, 88vw);
      min-width: min(320px, 88vw);
    }
  }
</style>
