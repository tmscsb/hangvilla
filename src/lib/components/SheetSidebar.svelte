<script lang="ts">
  import { app } from '$lib/state.svelte';

  let newTitle = $state('');
  let editingId = $state<string | null>(null);
  let editTitle = $state('');
  let showImport = $state(false);
  let importText = $state('');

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

  function handleFileImport(e: Event) {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const r = new FileReader();
    r.onload = () => { if (typeof r.result === 'string') app.importSheet(r.result); };
    r.readAsText(file);
  }
</script>

<aside
  style="
    width: 214px; min-width: 214px; flex-shrink: 0;
    background: var(--paper-dark);
    border-right: 1px solid var(--border-col);
    display: flex; flex-direction: column;
    height: 100%; overflow: hidden;
  "
>
  <!-- Header -->
  <div style="padding: 12px 16px 10px; border-bottom: 1px solid var(--border-col);">
    <h2 style="font-size: 13px; font-weight: 600; letter-spacing: 0.08em; color: var(--ink); font-family: 'Crimson Pro', serif;">
      SHEETS
    </h2>
  </div>

  <!-- Sheet list -->
  <div style="flex: 1; overflow-y: auto; scrollbar-width: thin; scrollbar-color: var(--border-col) transparent;">
    {#each app.sheets as sheet}
      <div
        style="
          padding: 8px 12px 8px {app.currentSheetId === sheet.id ? '9px' : '12px'};
          border-bottom: 1px solid var(--border-col);
          border-left: {app.currentSheetId === sheet.id ? '3px solid var(--accent)' : '3px solid transparent'};
          cursor: pointer;
          background: {app.currentSheetId === sheet.id ? 'var(--paper-darker)' : 'transparent'};
          transition: background 100ms;
        "
        role="button"
        tabindex="0"
        onclick={() => { app.currentSheetId = sheet.id; }}
        onkeydown={(e) => { if (e.key === 'Enter') app.currentSheetId = sheet.id; }}
        onmouseenter={(e) => { if (app.currentSheetId !== sheet.id) (e.currentTarget as HTMLElement).style.background = 'var(--paper-darker)'; }}
        onmouseleave={(e) => { if (app.currentSheetId !== sheet.id) (e.currentTarget as HTMLElement).style.background = 'transparent'; }}
      >
        {#if editingId === sheet.id}
          <input
            style="
              width: 100%; background: var(--paper); border: 1px solid var(--accent);
              color: var(--ink); font-family: 'Crimson Pro', serif; font-size: 13px;
              padding: 1px 4px; border-radius: 2px; outline: none;
            "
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
          <div style="display: flex; align-items: center; justify-content: space-between;">
            <span
              style="font-size: 13px; color: var(--ink); font-family: 'Crimson Pro', serif; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;"
              role="button"
              tabindex="0"
              aria-label={`Rename ${sheet.title}`}
              ondblclick={(e) => { e.stopPropagation(); startEdit(sheet.id, sheet.title); }}
              onkeydown={(e) => {
                if (e.key === 'Enter' || e.key === 'F2') {
                  e.stopPropagation();
                  startEdit(sheet.id, sheet.title);
                }
              }}
            >{sheet.title}</span>
            <div style="display: flex; gap: 2px; flex-shrink: 0; margin-left: 4px; opacity: 0;" class="sheet-actions">
              <button
                style="background: none; border: none; cursor: pointer; color: var(--muted); font-size: 11px; padding: 0 2px; line-height: 1;"
                title="Duplicate"
                onclick={(e) => { e.stopPropagation(); app.duplicateSheet(sheet.id); }}
              >⎘</button>
              <button
                style="background: none; border: none; cursor: pointer; color: var(--muted); font-size: 11px; padding: 0 2px; line-height: 1;"
                title="Export"
                onclick={(e) => { e.stopPropagation(); handleExport(sheet.id); }}
              >↓</button>
              <button
                style="background: none; border: none; cursor: pointer; color: var(--muted); font-size: 11px; padding: 0 2px; line-height: 1;"
                title="Delete"
                onclick={(e) => { e.stopPropagation(); app.deleteSheet(sheet.id); }}
              >✕</button>
            </div>
          </div>
          <div style="font-size: 10px; color: var(--muted); font-family: 'JetBrains Mono', monospace; margin-top: 2px;">
            {sheet.timeSignature[0]}/{sheet.timeSignature[1]} · {sheet.tempo}bpm · {sheet.staves.length}st
          </div>
        {/if}
      </div>
    {/each}
  </div>

  <!-- Footer: add + import -->
  <div style="padding: 10px 12px; border-top: 1px solid var(--border-col);">
    <div style="display: flex; gap: 4px; margin-bottom: 6px;">
      <input
        style="
          flex: 1; background: var(--paper); border: 1px solid var(--border-col);
          color: var(--ink); font-family: 'Crimson Pro', serif; font-size: 12px;
          height: 25px; padding: 0 6px; border-radius: 2px; outline: none;
        "
        placeholder="New sheet…"
        bind:value={newTitle}
        onkeydown={(e) => e.key === 'Enter' && createSheet()}
      />
      <button
        style="
          background: var(--accent); color: var(--key-white); border: none;
          width: 25px; height: 25px; border-radius: 2px; cursor: pointer;
          font-size: 16px; line-height: 1; display: flex; align-items: center; justify-content: center;
        "
        onclick={createSheet}
        title="Create sheet"
      >+</button>
    </div>

    {#if showImport}
      <textarea
        style="
          width: 100%; height: 56px; background: var(--paper); border: 1px solid var(--border-col);
          color: var(--ink); font-family: 'JetBrains Mono', monospace; font-size: 10px;
          resize: none; padding: 4px; border-radius: 2px; outline: none; display: block;
        "
        placeholder="Paste JSON…"
        bind:value={importText}
      ></textarea>
      <div style="display: flex; gap: 4px; margin-top: 4px;">
        <button
          style="flex: 1; background: var(--accent); color: var(--key-white); border: none; height: 23px; font-size: 11px; border-radius: 2px; cursor: pointer;"
          onclick={() => { app.importSheet(importText); importText = ''; showImport = false; }}
        >Import</button>
        <button
          style="background: var(--paper); border: 1px solid var(--border-col); color: var(--muted); height: 23px; width: 23px; font-size: 12px; border-radius: 2px; cursor: pointer;"
          onclick={() => { showImport = false; importText = ''; }}
        >✕</button>
      </div>
    {:else}
      <div style="display: flex; gap: 4px;">
        <button
          style="flex: 1; background: var(--paper); border: 1px solid var(--border-col); color: var(--muted); height: 23px; font-size: 10px; border-radius: 2px; cursor: pointer;"
          onclick={() => showImport = true}
        >↑ Import JSON</button>
        <label
          style="background: var(--paper); border: 1px solid var(--border-col); color: var(--muted); height: 23px; width: 30px; font-size: 12px; border-radius: 2px; cursor: pointer; display: flex; align-items: center; justify-content: center;"
          title="Import file"
        >
          📁
          <input type="file" accept=".json" style="display: none;" onchange={handleFileImport}/>
        </label>
      </div>
    {/if}
  </div>
</aside>

<style>
  .sheet-actions { transition: opacity 150ms; }
  div:hover > div > .sheet-actions { opacity: 1 !important; }
</style>
