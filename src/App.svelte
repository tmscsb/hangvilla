<script lang="ts">
  import { onMount, type Component } from 'svelte';
  import { app } from '$lib/state.svelte';
  import { findLinkedSheet, scoreFromPageLink, sheetFromLink } from '$lib/interchange';
  import { playMidi } from '$lib/audio';
  import { handleEditorKey, SHORTCUT_HELP } from '$lib/shortcuts';
  import { KEY_SIGNATURES, timeSignatureLabel } from '$lib/music';
  import { measureCount } from '$lib/editor';
  import SheetSidebar from '$lib/components/SheetSidebar.svelte';
  import ScoreView from '$lib/components/ScoreView.svelte';
  import EditorPalette from '$lib/components/EditorPalette.svelte';
  import MarksPanel from '$lib/components/MarksPanel.svelte';
  import BoxSelect from '@lucide/svelte/icons/box-select';
  import NoteIcon from '$lib/components/NoteIcon.svelte';
  import EntryPanel from '$lib/components/EntryPanel.svelte';
  import PlaybackBar from '$lib/components/PlaybackBar.svelte';
  import PhonePlayBar from '$lib/components/PhonePlayBar.svelte';
    import LyricsBar from '$lib/components/LyricsBar.svelte';
  import ScoreSettings from '$lib/components/ScoreSettings.svelte';
  import HarmonizeModal from '$lib/components/HarmonizeModal.svelte';
  import WandSparkles from '@lucide/svelte/icons/wand-sparkles';
  import PageSettings from '$lib/components/PageSettings.svelte';
  import ExportModal from '$lib/components/ExportModal.svelte';
  import ImportModal from '$lib/components/ImportModal.svelte';
  import TraceImageOverlay from '$lib/components/TraceImageOverlay.svelte';
  import Menu from '@lucide/svelte/icons/menu';
  import Undo2 from '@lucide/svelte/icons/undo-2';
  import Redo2 from '@lucide/svelte/icons/redo-2';
  import Camera from '@lucide/svelte/icons/camera';
  import SlidersHorizontal from '@lucide/svelte/icons/sliders-horizontal';
  import Download from '@lucide/svelte/icons/download';
  import FileSliders from '@lucide/svelte/icons/file-sliders';
  import Keyboard from '@lucide/svelte/icons/keyboard';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import ChevronUp from '@lucide/svelte/icons/chevron-up';
  import EllipsisVertical from '@lucide/svelte/icons/ellipsis-vertical';
  import Plus from '@lucide/svelte/icons/plus';
  import Music from '@lucide/svelte/icons/music';
  import X from '@lucide/svelte/icons/x';
  import ZoomIn from '@lucide/svelte/icons/zoom-in';
  import ZoomOut from '@lucide/svelte/icons/zoom-out';
  import Eye from '@lucide/svelte/icons/eye';
  import Pencil from '@lucide/svelte/icons/pencil';
  import ScanLine from '@lucide/svelte/icons/scan-line';
  import Mic from '@lucide/svelte/icons/mic';
  import { stopPlayback } from '$lib/playback';
  import { untrack } from 'svelte';
  import { importScore } from '$lib/interchange';
  import { readBackup } from '$lib/backup';
  import { folder } from '$lib/folder.svelte';
  import { onFilesOpened, pwa, restoreScroll, takeSharedFiles } from '$lib/pwa.svelte';
  import ReadPageModal from '$lib/components/ReadPageModal.svelte';
  import CheckStrip from '$lib/components/CheckStrip.svelte';
  import { readingCheck } from '$lib/reading-check.svelte';
  import ScanSearch from '@lucide/svelte/icons/scan-search';
  import KeyboardMusic from '@lucide/svelte/icons/keyboard-music';
  import { midi as midiInput } from '$lib/midi.svelte';

  // A score in the address: a share link, or page text written by a chat assistant.
  const pageLink = typeof window !== 'undefined' ? scoreFromPageLink(window.location.href) : null;
  const urlSheet = typeof window === 'undefined' ? null : pageLink?.ok ? pageLink.sheet : sheetFromLink(window.location.href);

  app.onAudition = midis => { for (const midi of midis) playMidi(midi, 0.5); };

  const sheet = $derived(app.currentSheet);

  let viewportW = $state(typeof window !== 'undefined' ? window.innerWidth : 1280);
  let viewportH = $state(typeof window !== 'undefined' ? window.innerHeight : 800);
  /** A phone on its side, or with its keyboard up: hardly any height for the score. */
  const low = $derived(viewportH < 500);
  const phone = $derived(viewportW < 700 || low);
  const editing = $derived(app.mode === 'edit');
  /**
   * A phone held upright: the play bar sits at the bottom, under the thumb, in Read and Edit alike,
   * so it never moves when the mode changes; Edit puts its note tools above it.
   */
  const bottomBar = $derived(phone && !low);

  let exportOpen = $state(false);
  let helpOpen = $state(false);
  let moreOpen = $state(false);
  let helpDialog = $state<HTMLDialogElement | null>(null);
  let scrollEl = $state<HTMLElement>();

  const keyLabel = $derived(KEY_SIGNATURES.find(key => key.value === sheet.keySignature)?.label.split(' — ')[0] ?? 'C');
  const metaLine = $derived(`${timeSignatureLabel(sheet.timeSignature)} · ${keyLabel} major · ${sheet.tempo} bpm · ${measureCount(sheet)} bars`);

  // Switching to another sheet stops the playback of the one before.
  let playedSheetId = app.currentSheetId;
  $effect(() => {
    const id = app.currentSheetId;
    if (id === playedSheetId) return;
    playedSheetId = id;
    if (untrack(() => app.isPlaying)) stopPlayback();
  });

  $effect(() => {
    if (!helpDialog) return;
    if (helpOpen && !helpDialog.open) helpDialog.showModal();
    if (!helpOpen && helpDialog.open) helpDialog.close();
  });

  function closeOverlays(): boolean {
    if (moreOpen) { moreOpen = false; return true; }
    if (helpOpen) { helpOpen = false; return true; }
    if (exportOpen) { exportOpen = false; return true; }
    if (app.importOpen) { app.importOpen = false; return true; }
    if (app.scoreSettingsOpen) { app.scoreSettingsOpen = false; return true; }
    if (app.harmonizeOpen) { app.harmonizeOpen = false; return true; }
    if (app.sidebarOpen) { app.sidebarOpen = false; return true; }
    if (app.pageSettingsOpen) { app.pageSettingsOpen = false; return true; }
    return false;
  }

  function onKeydown(event: KeyboardEvent): void {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'p') {
      // The browser would print the whole app; the Export dialog prints the score pages.
      event.preventDefault();
      exportOpen = true;
      return;
    }
    if (app.importOpen) return; // the dialog handles its own keys
    if (app.readerOpen || app.melodyOpen) return;
    if (helpOpen || exportOpen || app.scoreSettingsOpen || app.harmonizeOpen || app.sidebarOpen) {
      if (event.key === 'Escape') { closeOverlays(); event.preventDefault(); }
      return;
    }
    if (handleEditorKey(event, { openHelp: () => { helpOpen = true; }, closeOverlays })) event.preventDefault();
  }

  /** The note keys, which the marks panel covers while it is open. */
  const keysShown = $derived(app.pianoVisible && !app.marksOpen);

  function toggleKeys(): void {
    const show = !keysShown;
    app.setMarksOpen(false);
    app.setPianoVisible(show);
  }

  function openTrace(): void {
    moreOpen = false;
    app.openTrace();
  }

  /** Files given to Hangvilla by the system: scores are imported, pictures go to the reader. */
  async function receiveFiles(files: File[]): Promise<void> {
    const pictures = files.filter(file => file.type.startsWith('image/') || file.type === 'application/pdf' || /\.(pdf|png|jpe?g|webp|heic)$/i.test(file.name));
    for (const file of files.filter(file => !pictures.includes(file))) {
      const text = await file.text().catch(() => '');
      const backup = readBackup(text);
      if (backup) {
        app.addBackup(backup);
        continue;
      }
      const result = importScore(text);
      if (result.ok) app.addImportedSheet(result.sheet);
      else app.notify(`${file.name}: ${result.error}`, 'warn');
    }
    if (pictures.length) app.openReader(pictures);
  }

  // A score read from photos brings its photos and its list of bars to compare.
  $effect(() => { void readingCheck.load(app.currentSheetId); });

  // Reading a score: keep the screen on (a phone on a music stand must not go dark).
  $effect(() => {
    if (editing || typeof navigator === 'undefined' || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let gone = false;
    const hold = async () => {
      if (gone || document.visibilityState !== 'visible') return;
      try {
        lock = await navigator.wakeLock.request('screen');
        if (gone) void lock.release().catch(() => {});
      } catch { /* low battery or not allowed: the screen simply dims as usual */ }
    };
    void hold();
    document.addEventListener('visibilitychange', hold);
    return () => {
      gone = true;
      document.removeEventListener('visibilitychange', hold);
      void lock?.release().catch(() => {});
    };
  });

  /** Fetched when it is first opened: most visits never need it. */
  let MelodyModal = $state.raw<Component | null>(null);
  $effect(() => {
    if (!app.melodyOpen || MelodyModal) return;
    import('$lib/components/MelodyModal.svelte').then(module => { MelodyModal = module.default; }, () => {
      app.closeMelody();
      app.notify('This part of Hangvilla could not be loaded. Check the connection and try again.', 'warn');
    });
  });

  onMount(() => {
    pwa.busy = () => app.isPlaying || app.traceOpen || app.readerOpen || app.melodyOpen || app.lyricEditing || app.importOpen || app.scoreSettingsOpen || app.harmonizeOpen || exportOpen;
    pwa.start();
    if (scrollEl) restoreScroll(scrollEl);
    onFilesOpened(files => { void receiveFiles(files); });
    if (new URLSearchParams(window.location.search).has('shared')) {
      history.replaceState(null, '', window.location.pathname);
      void takeSharedFiles().then(files => { if (files.length) void receiveFiles(files); });
    }
    const onResize = () => { viewportW = window.innerWidth; viewportH = window.innerHeight; };
    window.addEventListener('resize', onResize);
    const onHide = () => { app.saveNow(); };
    // Coming back (also with the browser's Back and Forward, which can show a page as it was
    // left): first catch up with what another open copy of the app has saved since.
    const onShow = () => { void app.refresh(); };
    const onVisibility = () => { 
      const hidden = document.visibilityState === 'hidden';
      if (hidden) app.saveNow(); else onShow();
      void folder.visibility(hidden);
    };
    window.addEventListener('pagehide', onHide);
    window.addEventListener('pageshow', onShow);
    window.addEventListener('focus', onShow);
    document.addEventListener('visibilitychange', onVisibility);

    if (urlSheet) {
      const existing = findLinkedSheet(app.sheets, urlSheet);
      if (existing) app.selectSheet(existing.id);
      else app.addImportedSheet(urlSheet);
      history.replaceState(null, '', window.location.pathname);
      if (pageLink) app.setMode('edit');
    } else if (pageLink && !pageLink.ok) {
      app.notify(`The link's score could not be read. ${pageLink.error}`, 'warn');
      history.replaceState(null, '', window.location.pathname);
    }
    void folder.start();
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pagehide', onHide);
      window.removeEventListener('pageshow', onShow);
      window.removeEventListener('focus', onShow);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  });
</script>

<svelte:window onkeydown={onKeydown} />

<div class={['app', { phone, reading: !editing }]}>
  <header class="topbar">
    <button class="hbtn" onclick={() => { app.sidebarOpen = true; }} aria-label="Your scores" title="Your scores"><Menu size={18} /></button>
    {#if !phone}
      <div class="brand" aria-hidden="true"><Music size={14} strokeWidth={2.2} /></div>
    {/if}
    <button class="title" onclick={() => { if (editing) app.scoreSettingsOpen = true; else app.sidebarOpen = true; }} title={editing ? 'Score settings' : 'Your scores'}>
      <span>{sheet.title}</span>
    </button>
    {#if editing || app.storageStatus === 'error'}
      <span
        class={['save-dot', { busy: app.storageStatus === 'saving', error: app.storageStatus === 'error' }]}
        title={app.storageStatus === 'error' ? `Not saved: ${app.storageError}` : app.storageStatus === 'saving' ? 'Saving…' : 'Every change is saved on this device'}
        role="status"
        aria-label={app.storageStatus === 'error' ? 'Not saved' : app.storageStatus === 'saving' ? 'Saving' : 'Saved'}
      ></span>
    {/if}
    <div class="spacer"></div>

    {#if editing}
      <button class="hbtn" onclick={() => app.undo()} disabled={!app.canUndo} aria-label="Undo" title="Undo (Ctrl+Z)"><Undo2 size={18} /></button>
      <button class="hbtn" onclick={() => app.redo()} disabled={!app.canRedo} aria-label="Redo" title="Redo (Ctrl+Y)"><Redo2 size={18} /></button>
    {/if}

    <div class="mode-switch" role="group" aria-label="Read or edit">
      <button class={{ on: !editing }} aria-pressed={!editing} onclick={() => app.setMode('view')} title="Read and listen: nothing can be changed by accident"><Eye size={16} /><span>Read</span></button>
      <button class={{ on: editing }} aria-pressed={editing} onclick={() => app.setMode('edit')} title="Edit the score (E)"><Pencil size={15} /><span>Edit</span></button>
    </div>

    {#if phone}
      <div class="more">
        <button class="hbtn" onclick={() => { moreOpen = !moreOpen; }} aria-label="More" aria-expanded={moreOpen}><EllipsisVertical size={18} /></button>
        {#if moreOpen}
          <button class="scrim" aria-label="Close menu" onclick={() => { moreOpen = false; }}></button>
          <div class="more-menu" role="menu">
            {#if editing}
              <button role="menuitem" onclick={openTrace}><Camera size={16} /> Type in from a picture</button>
              <button role="menuitem" onclick={() => { moreOpen = false; app.scoreSettingsOpen = true; }}><SlidersHorizontal size={16} /> Score settings & staves</button>
              <button role="menuitem" onclick={() => { moreOpen = false; app.harmonizeOpen = true; }}><WandSparkles size={16} /> Write alto, tenor, bass</button>
              <button role="menuitem" onclick={() => { moreOpen = false; app.appendMeasure(); }}><Plus size={16} /> Add measure</button>
              {#if midiInput.supported}
                <button
                  role="menuitemcheckbox"
                  aria-checked={midiInput.enabled}
                  class={{ checked: midiInput.enabled }}
                  onclick={() => { moreOpen = false; void midiInput.setEnabled(!midiInput.enabled); }}
                  title={midiInput.connected ? `MIDI keyboard: ${midiInput.deviceName}` : 'Enter notes from a MIDI keyboard'}
                ><KeyboardMusic size={16} /> MIDI keyboard{midiInput.enabled ? (midiInput.connected ? ': on' : ': on, none found') : ''}</button>
              {/if}
            {/if}
            {#if editing && readingCheck.current}
              <button role="menuitem" onclick={() => { moreOpen = false; readingCheck.open = !readingCheck.open; }}><ScanSearch size={16} /> {readingCheck.open ? 'Hide the photo' : `Compare with the photo${readingCheck.remaining ? ` (${readingCheck.remaining})` : ''}`}</button>
            {/if}
            <button role="menuitem" onclick={() => { moreOpen = false; app.openReader(); }}><ScanLine size={16} /> New score from a photo</button>
            <button role="menuitem" onclick={() => { moreOpen = false; app.openMelody(); }}><Mic size={16} /> New score from a hum</button>
            <button role="menuitem" onclick={() => { moreOpen = false; app.pageSettingsOpen = true; }}><FileSliders size={16} /> Page layout</button>
            <button role="menuitem" onclick={() => { moreOpen = false; exportOpen = true; }}><Download size={16} /> Export / print</button>
            <div class="more-menu-zoom">
              <span>Zoom</span>
              <button onclick={() => app.setScoreZoom(app.scoreZoom - 0.1)} aria-label="Smaller"><ZoomOut size={16} /></button>
              <span>{Math.round(app.scoreZoom * 100)}%</span>
              <button onclick={() => app.setScoreZoom(app.scoreZoom + 0.1)} aria-label="Larger"><ZoomIn size={16} /></button>
            </div>
          </div>
        {/if}
      </div>
    {:else}
      <div class="hsep"></div>
      {#if editing}
        {#if readingCheck.current}
          <button class={['hbtn wide', { on: readingCheck.open }]} onclick={() => { readingCheck.open = !readingCheck.open; }} aria-pressed={readingCheck.open} title="Show the photo of the bar you are in">
            <ScanSearch size={17} /> Compare{readingCheck.remaining ? ` (${readingCheck.remaining})` : ''}
          </button>
        {/if}
        <button class="hbtn wide" onclick={openTrace} title="Type in notes over a photo or PDF"><Camera size={17} /> From picture</button>
        <button class="hbtn wide" onclick={() => { app.harmonizeOpen = true; }} title="Write alto, tenor and bass under the soprano"><WandSparkles size={17} /> Harmonise</button>
        <button class="hbtn" onclick={() => { app.scoreSettingsOpen = true; }} aria-label="Score settings" title="Score settings & staves"><SlidersHorizontal size={17} /></button>
      {/if}
      <button class={['hbtn', { on: app.pageSettingsOpen }]} onclick={() => { app.pageSettingsOpen = !app.pageSettingsOpen; }} aria-pressed={app.pageSettingsOpen} aria-label="Page layout" title="Page layout: margins, sizes, gaps"><FileSliders size={17} /></button>
      <button class="hbtn" onclick={() => { exportOpen = true; }} aria-label="Export" title="Export / print"><Download size={17} /></button>
      <button class="hbtn" onclick={() => { helpOpen = true; }} aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)"><Keyboard size={17} /></button>
    {/if}
  </header>

  <div class={['practice', { empty: bottomBar && !(editing && readingCheck.current && readingCheck.open) }]}>
    {#if !bottomBar}
      <div class={{ tucked: low && editing && (app.marksOpen || keysShown || app.lyricEditing) }}><PlaybackBar compact={phone} /></div>
    {/if}
    {#if editing && readingCheck.current && readingCheck.open}
      <CheckStrip />
    {/if}
  </div>

  <main class="score-scroll" data-score-scroll bind:this={scrollEl}>
    <div class={['paper', { sheets: app.scoreView === 'page' }]}>
      <div class="paper-head">
        {#if app.scoreView !== 'page'}<h1>{sheet.title}</h1>{/if}
        <p>{metaLine}{app.pageCount ? ` · ${app.pageCount} ${app.pageCount === 1 ? 'page' : 'pages'}` : ''}</p>
      </div>
      <ScoreView />
      <div class="paper-foot">
        {#if editing}
          <button class="btn btn-small btn-ghost" onclick={() => app.appendMeasure()}><Plus size={14} /> Measure</button>
        {:else}
          <span class="read-hint">Tap a bar to listen from there</span>
        {/if}
        {#if !phone}
          <div class="zoom">
            <button class="btn btn-small btn-ghost btn-icon" onclick={() => app.setScoreZoom(app.scoreZoom - 0.1)} aria-label="Zoom out"><ZoomOut size={15} /></button>
            <span>{Math.round(app.scoreZoom * 100)}%</span>
            <button class="btn btn-small btn-ghost btn-icon" onclick={() => app.setScoreZoom(app.scoreZoom + 0.1)} aria-label="Zoom in"><ZoomIn size={15} /></button>
          </div>
        {/if}
      </div>
    </div>
  </main>

  {#if editing}
  <footer class={['editor-dock', { 'over-bar': bottomBar }]}>
    {#if !app.lyricEditing}
      <div class="dock-tabs">
        {#if phone}
          <button class={['dock-tab', { on: app.selecting }]} onclick={() => app.setSelecting(!app.selecting)} aria-pressed={app.selecting}><BoxSelect size={14} /> Select more</button>
          <button class={['dock-tab', { on: app.marksOpen }]} onclick={() => app.setMarksOpen(!app.marksOpen)} aria-pressed={app.marksOpen}><NoteIcon kind="mf" size={16} /> Marks</button>
        {/if}
        <button class="dock-tab" onclick={toggleKeys} aria-pressed={keysShown} title={keysShown ? 'Hide the note keys' : 'Show the note keys'}>
          {#if keysShown}<ChevronDown size={14} /> Hide keys{:else}<ChevronUp size={14} /> Keys{/if}
        </button>
      </div>
    {/if}
    <!-- Typing words on a phone: the note tools are no use, and the keyboard takes half the screen. -->
    {#if !(phone && app.lyricEditing)}
      <EditorPalette compact={phone} {low} />
    {/if}
    {#if app.lyricEditing}
      <LyricsBar {phone} />
    {:else if app.marksOpen}
      <MarksPanel />
    {:else if app.pianoVisible}
      <EntryPanel {phone} />
    {/if}
  </footer>
  {/if}

  {#if bottomBar}
    <PhonePlayBar />
  {/if}
</div>

{#if app.sidebarOpen}
  <button class="side-drawer-scrim" aria-label="Close scores" onclick={() => { app.sidebarOpen = false; }}></button>
{/if}
<div class={['side-drawer', { open: app.sidebarOpen }]} inert={!app.sidebarOpen}>
  <SheetSidebar />
</div>

{#if app.notice}
  {#key app.notice.id}
    <div class={['notice', { warn: app.notice.tone === 'warn', low: !editing, lifted: bottomBar }]} role="status">{app.notice.text}</div>
  {/key}
{/if}

<ScoreSettings />
<HarmonizeModal />
<PageSettings {phone} />
<ExportModal open={exportOpen} onClose={() => { exportOpen = false; }} />
<ImportModal open={app.importOpen} onClose={() => { app.importOpen = false; }} />

<dialog
  bind:this={helpDialog}
  class="help"
  onclose={() => { helpOpen = false; }}
  onclick={(event) => { if (event.target === helpDialog) helpOpen = false; }}
  aria-labelledby="help-title"
>
  <header>
    <h2 id="help-title">Keyboard shortcuts</h2>
    <button class="hbtn" onclick={() => { helpOpen = false; }} aria-label="Close"><X size={18} /></button>
  </header>
  <div class="help-body">
    {#each SHORTCUT_HELP as group (group.group)}
      <section>
        <h3>{group.group}</h3>
        <dl>
          {#each group.items as item (item.keys)}
            <dt><kbd>{item.keys}</kbd></dt>
            <dd>{item.action}</dd>
          {/each}
        </dl>
      </section>
    {/each}
    <section>
      <h3>Mouse & touch</h3>
      <dl>
        <dt><kbd>Tap a note</kbd></dt><dd>Select it (tap again to deselect); drag it up/down to change pitch</dd>
        <dt><kbd>Tap a measure</kbd></dt><dd>Select the measure; tap again to put the cursor at its end</dd>
        <dt><kbd>Select more</kbd></dt><dd>Then tap another note or bar: everything up to it is selected, across staves too (or Shift + click)</dd>
        <dt><kbd>Tap notes mode</kbd></dt><dd>Tap on a staff line or space to place a note there</dd>
      </dl>
    </section>
  </div>
</dialog>

<TraceImageOverlay />
<ReadPageModal />
{#if app.melodyOpen && MelodyModal}<MelodyModal />{/if}

<style>
  .app {
    display: grid;
    grid-template-rows: auto auto minmax(0, 1fr) auto auto;
    grid-template-columns: minmax(0, 1fr);
    height: 100dvh;
    overflow: hidden;
    background: var(--bg);
  }

  .topbar {
    display: flex;
    align-items: center;
    gap: 4px;
    height: 50px;
    padding: 0 10px;
    padding-top: env(safe-area-inset-top);
    box-sizing: content-box;
    border-bottom: 1px solid var(--line);
    background: var(--surface);
  }

  .brand {
    display: grid;
    width: 26px;
    height: 26px;
    flex: none;
    place-items: center;
    margin: 0 2px 0 4px;
    border-radius: 7px;
    background: var(--accent);
    color: white;
  }

  .title {
    min-width: 0;
    padding: 6px 6px;
    overflow: hidden;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--ink);
    font: 650 15px Inter, sans-serif;
    text-align: left;
    cursor: pointer;
  }

  .title span {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .title:hover {
    background: var(--surface-2);
  }

  .save-dot {
    width: 7px;
    height: 7px;
    flex: none;
    border-radius: 99px;
    background: #22a06b;
  }

  .save-dot.busy {
    background: #d6a021;
  }

  .save-dot.error {
    width: 10px;
    height: 10px;
    background: #dc2626;
  }

  .mode-switch {
    display: inline-flex;
    flex: none;
    margin: 0 4px;
    padding: 3px;
    border-radius: 11px;
    background: var(--surface-2);
  }

  .mode-switch button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 11px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--ink-3);
    font: 600 13px Inter, sans-serif;
    cursor: pointer;
  }

  .mode-switch button.on {
    background: var(--surface);
    color: var(--ink);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.12);
  }

  .mode-switch button.on:last-child {
    color: var(--accent);
  }

  .tucked {
    display: none;
  }

  .phone .mode-switch button {
    justify-content: center;
    min-width: 40px;
    height: 38px;
    padding: 0 9px;
  }

  /* Header buttons as tall as a fingertip; the title keeps the width. */
  .phone .topbar .hbtn {
    height: 44px;
  }

  .phone .mode-switch button:not(.on) span,
  .phone:not(.reading) .mode-switch span {
    display: none;
  }

  .phone:not(.reading) .mode-switch {
    margin: 0 2px;
  }

  .read-hint {
    color: var(--ink-3);
    font: 500 12px Inter, sans-serif;
  }

  .spacer {
    flex: 1;
  }

  .hsep {
    width: 1px;
    height: 22px;
    margin: 0 4px;
    background: var(--line);
  }

  .hbtn {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-width: 38px;
    height: 38px;
    padding: 0 8px;
    border: 0;
    border-radius: 9px;
    background: transparent;
    color: var(--ink-2);
    font: 600 13px Inter, sans-serif;
    cursor: pointer;
  }

  .hbtn:hover:not(:disabled) {
    background: var(--surface-2);
    color: var(--ink);
  }

  .hbtn:disabled {
    opacity: 0.3;
    cursor: default;
  }

  .hbtn.wide {
    padding: 0 12px;
    border: 1px solid var(--line);
  }

  .hbtn.on {
    border-color: color-mix(in oklch, var(--accent) 35%, var(--line));
    background: color-mix(in oklch, var(--accent) 9%, var(--surface));
    color: var(--accent);
  }

  .more {
    position: relative;
  }

  .scrim {
    position: fixed;
    inset: 0;
    z-index: 30;
    border: 0;
    background: transparent;
  }

  .more-menu {
    position: absolute;
    top: 44px;
    right: 0;
    z-index: 31;
    display: grid;
    min-width: 250px;
    padding: 6px;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--surface);
    box-shadow: 0 14px 40px rgb(0 0 0 / 0.18);
  }

  .more-menu > button {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 44px;
    padding: 0 10px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--ink);
    font: 500 14px Inter, sans-serif;
    text-align: left;
  }

  .more-menu > button:active {
    background: var(--surface-2);
  }

  .more-menu > button.checked {
    color: var(--accent);
  }

  .more-menu-zoom {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    border-top: 1px solid var(--line);
    color: var(--ink-2);
    font: 500 13px Inter, sans-serif;
  }

  .more-menu-zoom span:first-child {
    flex: 1;
  }

  .more-menu-zoom button {
    display: grid;
    width: 38px;
    height: 38px;
    place-items: center;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
  }

  .dock-tabs {
    position: absolute;
    right: 12px;
    bottom: 100%;
    z-index: 2;
    display: flex;
    gap: 4px;
  }

  .dock-tab {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 24px;
    padding: 0 10px;
    border: 1px solid var(--line);
    border-bottom: 0;
    border-radius: 8px 8px 0 0;
    background: color-mix(in oklch, var(--surface) 85%, var(--bg));
    color: var(--ink-3);
    font: 600 11px Inter, sans-serif;
  }

  .dock-tab:hover {
    color: var(--ink);
  }

  .dock-tab.on {
    border-color: var(--accent);
    background: var(--accent);
    color: white;
  }

  .phone .dock-tabs {
    right: 6px;
  }

  .phone .dock-tab {
    height: 36px;
    padding: 0 12px;
    color: var(--ink-2);
    font-size: 13px;
    touch-action: manipulation;
  }

  .phone .dock-tab.on {
    color: white;
  }

  .practice {
    border-bottom: 1px solid var(--line);
    background: color-mix(in oklch, var(--surface) 70%, var(--bg));
  }

  .practice.empty {
    border-bottom: 0;
  }

  .score-scroll {
    min-height: 0;
    padding: 18px 18px 40px;
    overflow: auto;
    overscroll-behavior: contain;
  }

  .paper {
    max-width: 1200px;
    margin: 0 auto;
    padding: 18px 18px 10px;
    border: 1px solid color-mix(in oklch, var(--line) 70%, transparent);
    border-radius: 6px;
    background: #fffdf8;
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.04), 0 10px 30px rgb(60 40 10 / 0.07);
  }

  /* Pages: the paper is drawn by the score itself (ScoreView). */
  .paper.sheets {
    max-width: none;
    padding: 0;
    border: 0;
    background: none;
    box-shadow: none;
  }

  .paper-head {
    margin-bottom: 6px;
    text-align: center;
  }

  .paper-head h1 {
    margin: 0;
    color: var(--ink);
    font: 600 26px/1.15 'Crimson Pro', Georgia, serif;
  }

  .paper-head p {
    margin: 3px 0 0;
    color: var(--ink-3);
    font: 500 11px 'JetBrains Mono', monospace;
  }

  .paper-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-top: 6px;
  }

  .zoom {
    display: flex;
    align-items: center;
    gap: 2px;
    color: var(--ink-3);
    font: 500 11px 'JetBrains Mono', monospace;
  }

  .editor-dock {
    position: relative;
    min-width: 0;
    padding-bottom: env(safe-area-inset-bottom);
    border-top: 1px solid var(--line);
    background: color-mix(in oklch, var(--surface) 85%, var(--bg));
    box-shadow: 0 -6px 18px rgb(0 0 0 / 0.04);
  }

  .editor-dock.over-bar {
    padding-bottom: 0;
  }

  .phone .score-scroll {
    padding: 8px 4px 48px; /* the last line clears the tabs of the dock */
  }

  .phone .paper:not(.sheets) {
    padding: 10px 4px 6px;
    border-radius: 4px;
  }

  .phone .paper-head h1 {
    font-size: 21px;
  }

  .phone .topbar {
    height: 48px;
    padding-left: 4px;
    padding-right: 4px;
  }

  .side-drawer-scrim {
    position: fixed;
    inset: 0;
    z-index: 40;
    border: 0;
    background: rgb(10 14 17 / 0.38);
  }

  .side-drawer {
    position: fixed;
    inset: 0 auto 0 0;
    z-index: 50;
    display: flex;
    max-width: 100vw;
    transform: translateX(-105%);
    transition: transform 220ms cubic-bezier(0.4, 0, 0.2, 1);
  }

  .side-drawer.open {
    transform: none;
  }

  .notice {
    position: fixed;
    left: 50%;
    bottom: calc(env(safe-area-inset-bottom) + 190px);
    z-index: 70;
    max-width: calc(100vw - 32px);
    padding: 9px 14px;
    transform: translateX(-50%);
    border-radius: 10px;
    background: var(--ink);
    color: white;
    font: 500 13px Inter, sans-serif;
    box-shadow: 0 10px 30px rgb(0 0 0 / 0.25);
    animation: toast-in 160ms ease;
    pointer-events: none;
  }

  .notice.low {
    bottom: calc(env(safe-area-inset-bottom) + 24px);
  }

  /* Clear of the play bar at the bottom of a phone (and of the note tools above it). */
  .notice.lifted {
    bottom: calc(env(safe-area-inset-bottom) + 290px);
  }

  .notice.low.lifted {
    bottom: calc(env(safe-area-inset-bottom) + 116px);
  }

  .notice.warn {
    background: #92400e;
  }

  @keyframes toast-in {
    from { opacity: 0; transform: translate(-50%, 6px); }
  }

  .help {
    width: min(720px, 100vw);
    max-height: 88dvh;
    padding: 0;
    border: 0;
    border-radius: 16px;
    background: var(--surface);
    color: var(--ink);
  }

  .help::backdrop {
    background: rgb(10 14 17 / 0.4);
  }

  .help header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 16px;
    border-bottom: 1px solid var(--line);
  }

  .help h2 {
    margin: 0;
    font-size: 16px;
  }

  .help-body {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
    gap: 18px;
    padding: 16px;
    overflow-y: auto;
  }

  .help h3 {
    margin: 0 0 8px;
    font-size: 12px;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--ink-3);
  }

  .help dl {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 6px 10px;
    margin: 0;
    font-size: 13px;
  }

  .help dt {
    white-space: nowrap;
  }

  .help dd {
    margin: 0;
    color: var(--ink-2);
  }

  kbd {
    padding: 2px 6px;
    border: 1px solid var(--line);
    border-bottom-width: 2px;
    border-radius: 5px;
    background: white;
    font: 600 11px 'JetBrains Mono', monospace;
  }
</style>
