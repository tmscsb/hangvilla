<script lang="ts">
  import { app, KEEP_DELETED_DAYS } from '$lib/state.svelte';
  import { backupFileName, writeBackup } from '$lib/backup';
  import { shortLink } from '$lib/short-link';
  import { folder } from '$lib/folder.svelte';
  import FolderCheck from '@lucide/svelte/icons/folder-check';
  import FolderPlus from '@lucide/svelte/icons/folder-plus';
  import FolderSync from '@lucide/svelte/icons/folder-sync';
  import { pwa } from '$lib/pwa.svelte';
  import { readChoice, readNumber, writePref } from '$lib/prefs';
  import { getShareUrl } from '$lib/sheet-url';
  import { KEY_SIGNATURES, timeSignatureLabel, type Sheet } from '$lib/music';
  import Copy from '@lucide/svelte/icons/copy';
  import Download from '@lucide/svelte/icons/download';
  import Plus from '@lucide/svelte/icons/plus';
  import Share2 from '@lucide/svelte/icons/share-2';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import Upload from '@lucide/svelte/icons/upload';
  import X from '@lucide/svelte/icons/x';
  import Search from '@lucide/svelte/icons/search';
  import Ellipsis from '@lucide/svelte/icons/ellipsis';
  import PencilLine from '@lucide/svelte/icons/pencil-line';
  import ScanLine from '@lucide/svelte/icons/scan-line';
  import Mic from '@lucide/svelte/icons/mic';
  import MonitorDown from '@lucide/svelte/icons/monitor-down';
  import ArrowDownAZ from '@lucide/svelte/icons/arrow-down-a-z';
  import Clock from '@lucide/svelte/icons/clock';
  import ArchiveRestore from '@lucide/svelte/icons/archive-restore';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import Link from '@lucide/svelte/icons/link';
  import ShieldCheck from '@lucide/svelte/icons/shield-check';

  type Order = 'recent' | 'name';

  let newTitle = $state('');
  let query = $state('');
  let order = $state<Order>(readChoice('libraryOrder', ['recent', 'name'] as const, 'recent'));
  let editingId = $state<string | null>(null);
  let editTitle = $state('');
  let actionsId = $state<string | null>(null);
  let deletingId = $state<string | null>(null);
  let copiedSheetId = $state<string | null>(null);
  let sharingId = $state<string | null>(null);
  let deletedOpen = $state(false);
  let folderOpen = $state(false);
  let lastBackup = $state(readNumber('lastBackup', 0, Number.MAX_SAFE_INTEGER, 0));

  const DAY = 24 * 60 * 60_000;
  /** Something would be lost with the phone: scores changed since the last backup, some time ago. */
  const backupDue = $derived(folder.status === 'on' ? false : lastBackup
    ? Date.now() - lastBackup > 14 * DAY && Object.values(app.sheetTimes).some(time => time > lastBackup)
    : app.sheets.length > 2);
  let copiedTimer: ReturnType<typeof setTimeout> | null = null;

  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const plain = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

  const listed = $derived.by(() => {
    const needle = plain(query.trim());
    const found = needle ? app.sheets.filter(sheet => plain(sheet.title).includes(needle)) : [...app.sheets];
    const times = app.sheetTimes;
    return order === 'name'
      ? found.sort((a, b) => collator.compare(a.title, b.title))
      : found.sort((a, b) => (times[b.id] ?? 0) - (times[a.id] ?? 0));
  });

  function setOrder(next: Order): void {
    order = next;
    writePref('libraryOrder', next);
  }

  function metaOf(sheet: Sheet): string {
    const key = KEY_SIGNATURES.find(entry => entry.value === sheet.keySignature)?.label.split(' — ')[0] ?? 'C';
    const bars = sheet.staves[0]?.measures.length ?? 0;
    return `${timeSignatureLabel(sheet.timeSignature)} · ${key} · ${bars} bars`;
  }

  function ago(time: number | undefined): string {
    if (!time) return '';
    const minutes = Math.round((Date.now() - time) / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes} min ago`;
    if (minutes < 60 * 24) return `${Math.round(minutes / 60)} h ago`;
    if (minutes < 60 * 24 * 7) return `${Math.round(minutes / (60 * 24))} d ago`;
    return new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function open(id: string): void {
    app.selectSheet(id);
    actionsId = null;
    deletingId = null;
    app.sidebarOpen = false;
  }

  function createSheet() {
    app.addSheet(newTitle.trim() || 'Untitled');
    newTitle = '';
    app.sidebarOpen = false;
  }

  function startEdit(id: string, title: string) {
    editingId = id; editTitle = title;
    actionsId = null;
  }

  function commitEdit() {
    if (editingId && editTitle.trim()) app.renameSheet(editingId, editTitle.trim());
    editingId = null;
  }

  function toggleActions(id: string): void {
    actionsId = actionsId === id ? null : id;
    deletingId = null;
  }

  function download(json: string, name: string): void {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  function handleExport(id: string) {
    download(app.exportSheet(id), `${app.sheets.find(sheet => sheet.id === id)?.title ?? 'sheet'}.json`);
  }

  function backUp(): void {
    download(writeBackup(app.sheets), backupFileName());
    lastBackup = Date.now();
    writePref('lastBackup', lastBackup);
    app.notify('Backup saved to your downloads. Keep a copy outside this device too.');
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

  /** `full`: the link that carries the score itself, without asking a link shortener. */
  async function handleShare(sheet: Sheet, full = false) {
    if (sharingId) return;
    let url = getShareUrl(sheet);
    let short: string | null = null;
    if (!full) {
      sharingId = sheet.id;
      short = await shortLink(url);
      sharingId = null;
      url = short ?? url;
    }
    // A phone's own share sheet (WhatsApp, e-mail…) when there is one.
    if (typeof navigator.share === 'function' && window.matchMedia?.('(pointer: coarse)').matches) {
      try {
        await navigator.share({ title: sheet.title, url });
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return;
      }
    }
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(url);
      else copyWithFallback(url);
    } catch {
      copyWithFallback(url);
    }
    copiedSheetId = sheet.id;
    app.notify(short || full ? 'Link copied: anyone with it can open this score' : 'No short link just now: the full link is copied', short || full ? 'info' : 'warn');
    if (copiedTimer) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => { copiedSheetId = null; }, 1600);
  }

  function remove(id: string): void {
    void app.deleteSheet(id);
    deletingId = null;
    actionsId = null;
  }
</script>

<aside class="sheet-sidebar" aria-label="Your scores">
  <div class="sheet-sidebar__header">
    <div>
      <h2>YOUR SCORES</h2>
      <p>{app.sheets.length} {app.sheets.length === 1 ? 'score' : 'scores'} · saved on this device</p>
    </div>
    <button class="sheet-close" onclick={() => { app.sidebarOpen = false; }} aria-label="Close"><X size={18} /></button>
  </div>

  <div class="sheet-tools">
    <label class="sheet-search">
      <Search size={15} />
      <input type="search" placeholder="Find a score" bind:value={query} aria-label="Find a score" />
    </label>
    <button
      class="sheet-order"
      onclick={() => setOrder(order === 'recent' ? 'name' : 'recent')}
      title={order === 'recent' ? 'Newest first. Tap for A–Z' : 'A–Z. Tap for newest first'}
      aria-label={order === 'recent' ? 'Sorted by newest; sort by name' : 'Sorted by name; sort by newest'}
    >{#if order === 'recent'}<Clock size={16} />{:else}<ArrowDownAZ size={16} />{/if}</button>
  </div>

  <div class="sheet-list">
    {#each listed as sheet (sheet.id)}
      <div class={['sheet-item', { active: app.currentSheetId === sheet.id }]}>
        {#if editingId === sheet.id}
          <!-- svelte-ignore a11y_autofocus -->
          <input
            class="sheet-edit"
            bind:value={editTitle}
            autofocus
            aria-label="Score title"
            onblur={commitEdit}
            onkeydown={(e) => {
              if (e.key === 'Enter') commitEdit();
              if (e.key === 'Escape') editingId = null;
              e.stopPropagation();
            }}
          />
        {:else}
          <div class="sheet-row">
            <button
              class="sheet-main"
              onclick={() => open(sheet.id)}
              onkeydown={(e) => { if (e.key === 'F2') { e.stopPropagation(); startEdit(sheet.id, sheet.title); } }}
              aria-current={app.currentSheetId === sheet.id ? 'true' : undefined}
            >
              <span class="sheet-title">{sheet.title}</span>
              <span class="sheet-meta">{[metaOf(sheet), ago(app.sheetTimes[sheet.id])].filter(Boolean).join(' · ')}</span>
            </button>
            <button
              class={['sheet-more', { on: actionsId === sheet.id }]}
              onclick={() => toggleActions(sheet.id)}
              aria-label={`Actions for ${sheet.title}`}
              aria-expanded={actionsId === sheet.id}
            ><Ellipsis size={18} /></button>
          </div>
          {#if actionsId === sheet.id}
            {#if deletingId === sheet.id}
              <div class="sheet-confirm">
                <span>Delete “{sheet.title}”? You can bring it back for {KEEP_DELETED_DAYS} days.</span>
                <button class="danger" onclick={() => remove(sheet.id)}>Delete</button>
                <button onclick={() => { deletingId = null; }}>Keep</button>
              </div>
            {:else}
              <div class="sheet-actions">
                <button onclick={() => startEdit(sheet.id, sheet.title)}><PencilLine size={15} /> Rename</button>
                <button onclick={() => { app.duplicateSheet(sheet.id); actionsId = null; app.notify('Copy added to your scores'); }}><Copy size={15} /> Duplicate</button>
                <button onclick={() => handleShare(sheet)} disabled={sharingId !== null} title="A short link, kept by TinyURL"><Share2 size={15} /> {sharingId === sheet.id ? 'Making the link…' : copiedSheetId === sheet.id ? 'Copied' : 'Share link'}</button>
                <button onclick={() => handleShare(sheet, true)} title="A long link that carries the score itself: no other service sees it"><Link size={15} /> Full link</button>
                <button onclick={() => handleExport(sheet.id)}><Download size={15} /> Save file</button>
                {#if app.sheets.length > 1}
                  <button class="danger" onclick={() => { deletingId = sheet.id; }}><Trash2 size={15} /> Delete</button>
                {/if}
              </div>
            {/if}
          {/if}
        {/if}
      </div>
    {:else}
      <p class="sheet-empty">No score is called “{query}”.</p>
    {/each}

    {#if app.deletedScores.length}
      <button class={['deleted-toggle', { open: deletedOpen }]} aria-expanded={deletedOpen} onclick={() => { deletedOpen = !deletedOpen; }}>
        <ChevronRight size={14} /> Recently deleted ({app.deletedScores.length})
      </button>
      {#if deletedOpen}
        {#each app.deletedScores as entry (entry.sheet.id)}
          <div class="sheet-item">
            <span class="sheet-title deleted-title">{entry.sheet.title}</span>
            <span class="sheet-meta">{metaOf(entry.sheet)} · deleted {ago(entry.deletedAt)}</span>
            <div class="sheet-actions">
              <button onclick={() => app.restoreSheet(entry.sheet.id)}><ArchiveRestore size={15} /> Bring back</button>
              {#if deletingId === entry.sheet.id}
                <button class="danger" onclick={() => { deletingId = null; void app.forgetSheet(entry.sheet.id); }}><Trash2 size={15} /> Really delete</button>
              {:else}
                <button class="danger" onclick={() => { deletingId = entry.sheet.id; }}><Trash2 size={15} /> Delete for good</button>
              {/if}
            </div>
          </div>
        {/each}
      {/if}
    {/if}
  </div>

  <div class="sheet-sidebar__footer">
    <div class="new-sheet">
      <input
        class="sheet-input"
        placeholder="Title of a new score"
        aria-label="Title of a new score"
        bind:value={newTitle}
        onkeydown={(e) => e.key === 'Enter' && createSheet()}
      />
      <button class="btn sheet-create" onclick={createSheet}><Plus size={15} strokeWidth={2} /> New</button>
    </div>

    <div class="import-actions">
      <button class="btn btn-small btn-ghost" onclick={() => app.openReader()}><ScanLine size={14} strokeWidth={1.8} />From a photo</button>
      <button class="btn btn-small btn-ghost" onclick={() => { app.importOpen = true; }}><Upload size={14} strokeWidth={1.8} />From a file</button>
      <button class="btn btn-small btn-ghost" onclick={() => app.openMelody()}><Mic size={14} strokeWidth={1.8} />From a hum or a recording</button>
    </div>

    {#if folder.supported}
      {#if folder.status === 'on'}
        <button class="sheet-install sheet-backup" aria-expanded={folderOpen} onclick={() => { folderOpen = !folderOpen; }}><FolderCheck size={15} /> Saved in your “{folder.name}” folder</button>
        {#if folderOpen}
          <div class="sheet-actions">
            <button onclick={() => { folderOpen = false; void folder.choose(); }}>Another folder</button>
            <button onclick={() => { folderOpen = false; void folder.stop(); }}>Stop using it</button>
          </div>
        {/if}
      {:else if folder.status === 'ask'}
        <button class="sheet-install" disabled={folder.busy} onclick={() => folder.allow()}><FolderSync size={15} /> Allow the “{folder.name}” folder again</button>
      {:else}
        <button class="sheet-install" disabled={folder.busy} onclick={() => folder.choose()}><FolderPlus size={15} /> {folder.busy ? 'Reading the folder…' : folder.status === 'lost' ? 'Choose the folder again' : 'Keep my songs in a folder'}</button>
      {/if}
    {/if}
    <button class={['sheet-install sheet-backup', { due: backupDue && !folder.supported }]} onclick={backUp}><ShieldCheck size={15} /> Back up all scores</button>
    <p class="sheet-offline">
      {#if folder.status === 'on'}
        If the browser's data is cleared, choose the same folder again and your songs come back. Photos are not in it.
      {:else if folder.supported}
        Songs in a folder stay when the browser's data is cleared. Cleared already? Choose the same folder to bring them back.
      {:else}
      {lastBackup ? `Last backup: ${ago(lastBackup)}.` : 'No backup yet.'}
      {app.storageKept === false ? 'The browser may clear scores when space runs low; a backup file is safe from that.' : 'Open the file with “From a file” to bring scores back.'}
      In Chrome, Hangvilla can also keep them in a folder of this device.
      {/if}
    </p>

    {#if pwa.canInstall}
      <button class="sheet-install" onclick={() => pwa.install()}><MonitorDown size={15} /> Install Hangvilla as an app</button>
    {/if}
    {#if !pwa.online}
      <p class="sheet-offline">No connection: everything here still works.</p>
    {/if}
    <p class="sheet-version" title="The version of Hangvilla you are using: date (UTC) and commit">Version {__BUILD__.date} · {__BUILD__.commit}</p>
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
    padding: calc(8px + env(safe-area-inset-top)) 8px 8px 14px;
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

  .sheet-close {
    display: grid;
    width: 38px;
    height: 38px;
    place-items: center;
    border: 0;
    border-radius: 9px;
    background: transparent;
    color: var(--ink-2);
    cursor: pointer;
  }

  .sheet-close:hover { background: var(--surface-2); }

  .sheet-tools {
    display: flex;
    flex-shrink: 0;
    gap: 6px;
    padding: 8px 8px 0;
  }

  .sheet-search {
    display: flex;
    min-width: 0;
    flex: 1;
    align-items: center;
    gap: 7px;
    height: 38px;
    padding: 0 10px;
    border: 1px solid var(--line);
    border-radius: 9px;
    background: var(--surface);
    color: var(--ink-3);
  }

  .sheet-search:focus-within {
    border-color: color-mix(in oklch, var(--accent) 70%, var(--line));
  }

  .sheet-search input {
    min-width: 0;
    flex: 1;
    border: 0;
    outline: none;
    background: transparent;
    color: var(--ink);
    /* 16px: a phone does not zoom the page in when the field is tapped */
    font: 500 16px Inter, ui-sans-serif, system-ui, sans-serif;
  }

  .sheet-order,
  .sheet-more {
    display: grid;
    flex: none;
    width: 38px;
    height: 38px;
    place-items: center;
    border: 1px solid var(--line);
    border-radius: 9px;
    background: var(--surface);
    color: var(--ink-2);
    cursor: pointer;
  }

  .sheet-more {
    border-color: transparent;
    background: transparent;
    color: var(--ink-3);
  }

  .sheet-more:hover,
  .sheet-more.on {
    background: var(--surface-2);
    color: var(--ink);
  }

  .sheet-row {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .sheet-actions,
  .sheet-confirm {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    padding: 8px 4px 2px;
  }

  .sheet-actions button,
  .sheet-confirm button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 36px;
    padding: 0 10px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    color: var(--ink);
    font: 500 13px Inter, ui-sans-serif, system-ui, sans-serif;
    cursor: pointer;
  }

  .sheet-actions button.danger,
  .sheet-confirm button.danger {
    border-color: color-mix(in oklch, #dc2626 40%, var(--line));
    color: #b91c1c;
  }

  .sheet-confirm span {
    flex: 1 1 100%;
    color: var(--ink);
    font: 500 13px Inter, ui-sans-serif, system-ui, sans-serif;
  }

  .sheet-empty {
    margin: 18px 10px;
    color: var(--ink-3);
    font: 500 13px Inter, ui-sans-serif, system-ui, sans-serif;
  }

  .sheet-version {
    margin: 10px 0 0;
    color: var(--ink-3);
    font: 500 10.5px 'JetBrains Mono', ui-monospace, monospace;
    text-align: center;
    user-select: text;
  }

  .sheet-install {
    display: flex;
    width: 100%;
    align-items: center;
    justify-content: center;
    gap: 8px;
    height: 38px;
    margin-top: 8px;
    border: 1px solid color-mix(in oklch, var(--accent) 50%, var(--line));
    border-radius: 9px;
    background: color-mix(in oklch, var(--accent) 7%, var(--surface));
    color: var(--ink);
    font: 600 13px Inter, ui-sans-serif, system-ui, sans-serif;
    cursor: pointer;
  }

  .sheet-backup:not(.due) {
    border-color: var(--line);
    background: var(--surface);
  }

  .deleted-toggle {
    display: flex;
    width: 100%;
    align-items: center;
    gap: 6px;
    min-height: 38px;
    margin-top: 10px;
    padding: 0 8px;
    border: 0;
    border-top: 1px solid var(--line);
    background: transparent;
    color: var(--ink-2);
    font: 500 13px Inter, ui-sans-serif, system-ui, sans-serif;
    cursor: pointer;
  }

  .deleted-toggle.open :global(svg) { transform: rotate(90deg); }

  .deleted-title {
    display: block;
    color: var(--ink-2);
  }

  .sheet-offline {
    margin: 8px 2px 0;
    color: var(--ink-3);
    font: 500 12px Inter, ui-sans-serif, system-ui, sans-serif;
  }

  .sheet-item {
    position: relative;
    padding: 6px 6px 6px 10px;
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
    min-height: 40px;
    flex: 1;
    flex-direction: column;
    align-items: stretch;
    justify-content: center;
    padding: 2px 0;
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
    font-size: 14px;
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

  .sheet-sidebar__footer {
    padding: 10px 12px calc(12px + env(safe-area-inset-bottom));
    border-top: 1px solid var(--line);
  }

  .new-sheet,
  .import-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 7px;
  }

  .new-sheet {
    margin-bottom: 8px;
  }

  .sheet-input,
  .sheet-edit {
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
    height: 38px;
    padding: 0 10px;
    font-size: 16px;
  }

  .sheet-edit {
    height: 38px;
    padding: 0 9px;
    font-size: 16px;
  }

  .sheet-input:focus,
  .sheet-edit:focus {
    border-color: color-mix(in oklch, var(--accent) 70%, var(--line));
    box-shadow: 0 0 0 2px color-mix(in oklch, var(--accent) 14%, transparent);
  }

  .sheet-create {
    flex: none;
    gap: 4px;
    height: 38px;
    padding: 0 12px;
    border-color: color-mix(in oklch, var(--accent) 76%, black);
    background: var(--accent);
    color: var(--key-white);
  }

  .import-actions :global(button) {
    flex: 1 1 40%;
    height: 36px;
  }

  @media (max-width: 699px) {
    .sheet-sidebar {
      width: min(320px, 88vw);
      min-width: min(320px, 88vw);
    }
  }

  /* A phone on its side: the whole drawer scrolls, or its foot would leave no room for the scores. */
  @media (max-height: 499px) {
    .sheet-sidebar {
      overflow-y: auto;
    }

    .sheet-list {
      flex: none;
      overflow: visible;
    }
  }
</style>
