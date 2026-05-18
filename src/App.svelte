<script lang="ts">
  import { onMount } from 'svelte';
  import { app } from '$lib/state.svelte';
  import { noteToMidiInKey } from '$lib/music';
  import { playMidi } from '$lib/audio';

  import SheetSidebar from '$lib/components/SheetSidebar.svelte';
  import NoteToolbar from '$lib/components/NoteToolbar.svelte';
  import PlaybackControls from '$lib/components/PlaybackControls.svelte';
  import StaffRenderer from '$lib/components/StaffRenderer.svelte';
  import NotePreview from '$lib/components/NotePreview.svelte';
  import PianoKeyboard from '$lib/components/PianoKeyboard.svelte';
  import BottomTabBar from '$lib/components/BottomTabBar.svelte';
  import ExportModal from '$lib/components/ExportModal.svelte';
  import { midi } from '$lib/midi.svelte';
  import { getShareUrl, loadSheetFromUrl, saveSheetToLocalStorage } from '$lib/sheet-url';
  import Menu from '@lucide/svelte/icons/menu';
  import Undo from '@lucide/svelte/icons/undo';
  import Redo from '@lucide/svelte/icons/redo';
  import Save from '@lucide/svelte/icons/save';
  import Share from '@lucide/svelte/icons/share';
  import Music from '@lucide/svelte/icons/music';
  import CircleHelp from '@lucide/svelte/icons/circle-help';
  import X from '@lucide/svelte/icons/x';
  import Plus from '@lucide/svelte/icons/plus';
  import Trash from '@lucide/svelte/icons/trash';
  import Link from '@lucide/svelte/icons/link';
  import Link2Off from '@lucide/svelte/icons/link-2-off';
  import Volume2 from '@lucide/svelte/icons/volume-2';
  import VolumeX from '@lucide/svelte/icons/volume-x';

  const sheet = $derived(app.currentSheet);
  const staves = $derived(sheet?.staves ?? []);

  let titleEditing = $state(false);
  let titleInput = $state('');
  let exportOpen = $state(false);
  let shortcutsOpen = $state(false);
  let sheetSaveStatus = $state<'idle' | 'saved' | 'failed'>('idle');
  let sheetSaveTimer: ReturnType<typeof setTimeout> | null = null;
  let syncingStaffScroll = false;
  const staffScrollEls = new Map<string, HTMLDivElement>();

  let viewportW = $state(typeof window !== 'undefined' ? window.innerWidth : 1280);
  const screenSize = $derived<'mobile' | 'tablet' | 'desktop'>(
    viewportW < 700 ? 'mobile' : viewportW < 1024 ? 'tablet' : 'desktop'
  );
  const isMobile = $derived(screenSize === 'mobile');
  let pianoRange = $state<'low' | 'mid' | 'full'>('full');
  let pianoHeight = $state(150);

  $effect(() => {
    function onResize() { viewportW = window.innerWidth; }
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  });

  function startTitleEdit() { titleInput = sheet?.title ?? ''; titleEditing = true; }
  function commitTitle() {
    if (titleInput.trim() && sheet) app.renameSheet(sheet.id, titleInput.trim());
    titleEditing = false;
  }

  function handleKeyPress(midi: number) {
    const target = staves.find(s => s.id === app.activeStaffId) ?? staves[0];
    if (!target) return;
    if (app.replaceMode && app.selectedNoteId) {
      app.addNoteByMidi(target.id, midi, { replaceSelection: true });
      return;
    }
    if (!app.recordMode) return;
    if (app.chordMode && app.selectedNoteId && !app.replaceMode) {
      app.addChordNoteByMidi(target.id, midi);
      return;
    }
    app.recordNoteByMidi(target.id, midi, performance.now(), { replaceSelection: app.replaceMode });
  }

  function handleKeydown(e: KeyboardEvent) {
    if (shortcutsOpen) {
      if (e.key === 'Escape') shortcutsOpen = false;
      return;
    }
    const el = e.target as HTMLElement;
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const key = e.key.toLowerCase();
      if (key === 'z') {
        e.preventDefault();
        if (e.shiftKey) app.redo();
        else app.undo();
        return;
      }
      if (key === 'y') {
        e.preventDefault();
        app.redo();
        return;
      }
    }
    const pianoKeys = new Set(['a','w','s','e','d','f','t','g','y','h','u','j','k']);
    if ((app.recordMode || (app.replaceMode && app.selectedNoteId)) && pianoKeys.has(e.key.toLowerCase())) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !app.selectedNoteId && app.selectedMeasureId) {
      if (e.key.toLowerCase() === 'c') {
        e.preventDefault();
        void app.copySelectedMeasureToClipboard();
        return;
      }
      if (e.key.toLowerCase() === 'v') {
        e.preventDefault();
        void app.pasteMeasureFromClipboard();
        return;
      }
    }
    switch (e.key) {
      case 'Delete':
      case 'Backspace':
        e.preventDefault();
        app.deleteSelectedNote();
        break;
      case '1': app.setSelectedDuration('1'); break;
      case '2': app.setSelectedDuration('2'); break;
      case '3': app.setSelectedDuration('4'); break;
      case '4': app.setSelectedDuration('8'); break;
      case '5': app.setSelectedDuration('16'); break;
      case '.': case 'd': case 'D': app.toggleDotted(); break;
      case 'r': case 'R': app.isRest = !app.isRest; break;
      case 'c': case 'C': app.chordMode = !app.chordMode; break;
      case 'x': case 'X': app.replaceMode = !app.replaceMode; break;
      case '?': shortcutsOpen = true; break;
    }
  }

  function isConnectedToNext(staffIdx: number): boolean {
    if (staffIdx >= staves.length - 1) return false;
    const a = staves[staffIdx];
    const b = staves[staffIdx + 1];
    return !!a.groupId && a.groupId === b.groupId;
  }

  function registerStaffScroll(node: HTMLDivElement, staffId: string) {
    staffScrollEls.set(staffId, node);

    return {
      update(nextStaffId: string) {
        if (nextStaffId === staffId) return;
        if (staffScrollEls.get(staffId) === node) staffScrollEls.delete(staffId);
        staffId = nextStaffId;
        staffScrollEls.set(staffId, node);
      },
      destroy() {
        if (staffScrollEls.get(staffId) === node) staffScrollEls.delete(staffId);
      }
    };
  }

  function linkedStaffIds(staffIds: string[]): Set<string> {
    const ids = new Set(staffIds);
    const groupIds = new Set(
      staves
        .filter(staff => ids.has(staff.id) && staff.groupId)
        .map(staff => staff.groupId!)
    );

    for (const staff of staves) {
      if (staff.groupId && groupIds.has(staff.groupId)) ids.add(staff.id);
    }

    return ids;
  }

  function withStaffScrollSync(fn: () => void): void {
    syncingStaffScroll = true;
    fn();
    window.setTimeout(() => {
      syncingStaffScroll = false;
    }, 0);
  }

  function syncLinkedStaffScroll(sourceStaffId: string): void {
    if (syncingStaffScroll) return;
    const sourceStaff = staves.find(staff => staff.id === sourceStaffId);
    if (!sourceStaff?.groupId) return;

    const sourceEl = staffScrollEls.get(sourceStaffId);
    if (!sourceEl) return;

    withStaffScrollSync(() => {
      for (const staff of staves) {
        if (staff.id === sourceStaffId || staff.groupId !== sourceStaff.groupId) continue;
        const targetEl = staffScrollEls.get(staff.id);
        if (targetEl) targetEl.scrollLeft = sourceEl.scrollLeft;
      }
    });
  }

  function resetPlaybackStaffScroll(staffIds: string[]): void {
    const ids = linkedStaffIds(staffIds);
    withStaffScrollSync(() => {
      for (const staffId of ids) {
        const el = staffScrollEls.get(staffId);
        if (el) el.scrollLeft = 0;
      }
    });
  }

  $effect(() => {
    function handlePlaybackStart(event: Event) {
      const staffIds = (event as CustomEvent<{ staffIds?: string[] }>).detail?.staffIds;
      resetPlaybackStaffScroll(staffIds?.length ? staffIds : app.resolvePlaybackStaffIds());
    }

    window.addEventListener('hangvilla-playback-start', handlePlaybackStart);
    return () => window.removeEventListener('hangvilla-playback-start', handlePlaybackStart);
  });

  function saveSheet() {
    if (!sheet) return;
    const url = getShareUrl(sheet);
    window.history.replaceState(null, '', url);
    try {
      saveSheetToLocalStorage(sheet);
      sheetSaveStatus = 'saved';
    } catch {
      sheetSaveStatus = 'failed';
    }
    if (sheetSaveTimer) clearTimeout(sheetSaveTimer);
    sheetSaveTimer = setTimeout(() => { sheetSaveStatus = 'idle'; }, 1800);
  }

  onMount(() => {
    const sharedSheet = loadSheetFromUrl();
    if (sharedSheet) {
      app.replaceCurrentSheet(sharedSheet);
      return;
    }
    if (staves.length > 0 && !app.activeStaffId) {
      app.activeStaffId = staves[0].id;
    }
  });
</script>

<svelte:window onkeydown={handleKeydown}/>

{#if app.sidebarOpen}
  <div
    class="fixed inset-0 z-40 bg-[rgb(10_14_17_/_0.38)]"
    role="button"
    tabindex="0"
    onclick={() => { app.sidebarOpen = false; }}
    onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') app.sidebarOpen = false; }}
  ></div>
{/if}

<div class="flex h-dvh overflow-hidden bg-[var(--bg)] text-[var(--ink)] max-[699px]:[padding-bottom:calc(60px+env(safe-area-inset-bottom))]">
  <!-- Sidebar drawer -->
  <div
    class="fixed inset-y-0 left-0 z-50 flex -translate-x-full transition-transform duration-[220ms] [cubic-bezier(0.4,0,0.2,1)]"
    class:translate-x-0={app.sidebarOpen}
    class:[-translate-x-full]={!app.sidebarOpen}
  >
    <SheetSidebar />
    {#if app.sidebarOpen}
      <button
        class="absolute top-[10px] right-[-36px] grid w-8 h-8 place-items-center border border-[var(--line)] rounded-[0_6px_6px_0] bg-[var(--surface)] text-[var(--muted)] cursor-pointer"
        onclick={() => { app.sidebarOpen = false; }}
        title="Close sidebar"
        aria-label="Close sidebar"
      >
        <X size={15} strokeWidth={1.8} />
      </button>
    {/if}
  </div>

  <div class="flex flex-1 min-w-0 flex-col overflow-hidden">
    <header class="flex items-center gap-[10px] h-[52px] px-[14px] shrink-0 border-b border-[var(--line)] bg-[color-mix(in_oklch,_var(--surface)_88%,_transparent)] [backdrop-filter:blur(20px)] max-[720px]:gap-[7px] max-[720px]:px-[10px] max-[720px]:h-12">
      <button
        class="btn btn-icon"
        onclick={() => { app.sidebarOpen = !app.sidebarOpen; }}
        title="Toggle sheets sidebar"
        aria-label="Toggle sheets sidebar"
      >
        <Menu size={16} strokeWidth={1.8} />
      </button>

      <div class="flex items-center gap-2 min-w-0 max-[720px]:hidden">
        <div class="grid w-[26px] h-[26px] place-items-center rounded-[7px] bg-[var(--accent)] text-white [box-shadow:0_4px_12px_color-mix(in_oklch,_var(--accent)_24%,_transparent)]" aria-hidden="true">
          <Music size={14} strokeWidth={2} />
        </div>
        <span class="font-[Inter,ui-sans-serif,system-ui,sans-serif] text-[14px] font-semibold text-[var(--ink)]">Hangvilla</span>
      </div>

      <span class="text-[var(--muted)] max-[720px]:hidden">/</span>

      {#if titleEditing}
        <input
          class="font-[Inter,ui-sans-serif,system-ui,sans-serif] text-[14px] font-semibold min-w-[160px] max-w-[320px] border-0 border-b border-[var(--accent)] outline-none bg-transparent text-[var(--ink)]"
          bind:value={titleInput}
          onblur={commitTitle}
          onkeydown={(e) => { if (e.key === 'Enter') commitTitle(); if (e.key === 'Escape') titleEditing = false; }}
        />
      {:else}
        <button
          class="font-[Inter,ui-sans-serif,system-ui,sans-serif] text-[14px] font-semibold max-w-[min(34vw,320px)] overflow-hidden border-0 bg-transparent text-[var(--ink)] cursor-text text-ellipsis whitespace-nowrap hover:text-[var(--accent)]"
          onclick={startTitleEdit}
          title="Rename sheet"
        >{sheet?.title ?? '-'}</button>
      {/if}

      <span class="tag max-[720px]:hidden">Draft</span>
      <div class="flex-1 min-w-0"></div>

      <button
        class="btn btn-ghost btn-icon phone-hide-tight"
        title="Undo"
        aria-label="Undo"
        disabled={!app.canUndo}
        onclick={() => app.undo()}
      >
        <Undo size={16} strokeWidth={1.8} />
      </button>
      <button
        class="btn btn-ghost btn-icon phone-hide-tight"
        title="Redo"
        aria-label="Redo"
        disabled={!app.canRedo}
        onclick={() => app.redo()}
      >
        <Redo size={16} strokeWidth={1.8} />
      </button>
      <div class="w-px h-[18px] bg-[var(--line)] mx-1 max-[720px]:hidden"></div>
      <button
        class="btn btn-ghost btn-icon"
        title="Keyboard shortcuts (?)"
        aria-label="Keyboard shortcuts"
        aria-haspopup="dialog"
        onclick={() => { shortcutsOpen = true; }}
      >
        <CircleHelp size={16} strokeWidth={1.8} />
      </button>
      <button
        class="btn btn-ghost phone-hide"
        title={sheetSaveStatus === 'failed' ? 'URL saved, but local save failed' : 'Save sheet to this browser and URL'}
        onclick={saveSheet}
      >
        <Save size={15} strokeWidth={1.8} />
        {sheetSaveStatus === 'saved' ? 'Saved' : sheetSaveStatus === 'failed' ? 'Save failed' : 'Save'}
      </button>
      <button class="btn phone-icon-only" title="Export" aria-label="Export" onclick={() => exportOpen = true}>
        <Share size={15} strokeWidth={1.8} />
        <span class="phone-label">Export</span>
      </button>
    </header>

    <NoteToolbar />
    {#if !isMobile}
      <PlaybackControls />
    {/if}

    <main
      class="flex-1 min-h-0 overflow-y-auto px-4 py-[14px] [scrollbar-color:var(--line)_transparent] [scrollbar-width:thin] max-[720px]:px-1.5 max-[720px]:py-2"
      style="background: linear-gradient(180deg, color-mix(in oklch, var(--bg) 88%, white), var(--bg)), radial-gradient(circle at 12% 0%, rgb(82 126 150 / 0.08), transparent 28%);"
    >
      {#if sheet}
        <div class="flex flex-col max-w-[1200px] mx-auto max-[1023px]:max-w-[720px]">
          {#each staves as staff, si}
            {@const connToNext = isConnectedToNext(si)}
            {@const connToPrev = si > 0 && isConnectedToNext(si - 1)}
            {@const inGroup = !!staff.groupId}
            {@const nextStaff = si < staves.length - 1 ? staves[si + 1] : null}
            {@const canLink = !!nextStaff && (!staff.groupId || staff.groupId !== nextStaff.groupId)}
            {@const playSelected = app.isPlaybackStaffSelected(staff.id)}

            <section
              class="staff-card fade-in max-[720px]:rounded-md"
              class:active={app.activeStaffId === staff.id}
              class:grouped={inGroup}
              class:group-first={inGroup && !connToPrev}
              class:group-last={inGroup && !connToNext}
              style="margin-bottom: {nextStaff ? '0' : '8px'};"
            >
              <div class="flex items-center justify-between gap-3 mb-0">
                <div class="flex items-center gap-[7px]">
                  <span class="font-['JetBrains_Mono',ui-monospace,monospace] text-[10px] leading-none text-[var(--muted)] tracking-[0.08em] uppercase">{staff.clef === 'treble' ? 'Treble' : 'Bass'} clef</span>
                  {#if app.activeStaffId === staff.id}
                    <span class="tag tag-accent"><span class="tag-dot"></span>Active</span>
                  {/if}
                  {#if staff.groupId}
                    <span class="tag">
                      <svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M10 13a5 5 0 007 0l3-3a5 5 0 00-7-7l-1 1M14 11a5 5 0 00-7 0l-3 3a5 5 0 007 7l1-1" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
                      </svg>
                      Linked
                    </span>
                  {/if}
                  {#if playSelected}
                    <span class="tag tag-accent">Play</span>
                  {/if}
                </div>
                <div class="flex items-center gap-[7px]">
                  <button
                    class="btn btn-ghost btn-icon staff-play-btn"
                    class:active={playSelected}
                    onclick={(e) => { e.stopPropagation(); app.togglePlaybackStaff(staff.id); }}
                    title={playSelected ? 'Remove staff from selected playback' : 'Add staff to selected playback'}
                    aria-label={playSelected ? 'Remove staff from selected playback' : 'Add staff to selected playback'}
                    aria-pressed={playSelected}
                  >
                    {#if playSelected}
                      <Volume2 size={14} strokeWidth={1.9} />
                    {:else}
                      <VolumeX size={14} strokeWidth={1.9} />
                    {/if}
                  </button>
                  <button
                    class="btn btn-ghost btn-icon"
                    onclick={(e) => { e.stopPropagation(); app.removeStaff(staff.id); }}
                    disabled={staves.length <= 1}
                    title="Remove staff"
                    aria-label="Remove staff"
                  >
                    <Trash size={14} strokeWidth={1.8} />
                  </button>
                </div>
              </div>

              <div
                class="overflow-x-auto overflow-y-visible px-1 py-0 cursor-pointer [scrollbar-color:var(--line)_transparent] [scrollbar-width:thin] [&::-webkit-scrollbar]:h-[5px] [&::-webkit-scrollbar]:w-[5px] [&::-webkit-scrollbar-thumb]:rounded-[3px] [&::-webkit-scrollbar-thumb]:bg-[var(--line)]"
                use:registerStaffScroll={staff.id}
                role="button"
                tabindex="0"
                onscroll={() => syncLinkedStaffScroll(staff.id)}
                onclick={() => { app.activeStaffId = staff.id; app.selectedNoteId = null; app.selectedMeasureId = null; }}
                onkeydown={(e) => { if (e.key === 'Enter') app.activeStaffId = staff.id; }}
              >
                <StaffRenderer
                  {staff}
                  {sheet}
                  {screenSize}
                  isFirst={true}
                  onNoteClick={(sid, mid, nid) => {
                    app.selectNote(sid, mid, nid);
                    const st = staves.find(s => s.id === sid);
                    const note = st?.measures.find(m => m.id === mid)?.notes.find(n => n.id === nid);
                    if (note && !note.isRest) playMidi(noteToMidiInKey(note.noteName, note.accidental, note.octave, sheet.keySignature));
                  }}
                  onMeasureClick={(sid, mid) => app.selectMeasure(sid, mid)}
                />
              </div>
            </section>

            {#if nextStaff}
              <div
                class="staff-connector"
                class:conn-linked={connToNext}
              >
                {#if connToNext}
                  <button
                    class="staff-connector-btn linked"
                    onclick={() => app.disconnectStaves(staff.id, nextStaff.id)}
                    title="Unlink these two staves"
                  >
                    <Link2Off size={12} strokeWidth={1.8} />
                    Linked staves
                  </button>
                {:else if canLink}
                  <button
                    class="staff-connector-btn"
                    onclick={() => app.connectStaves(staff.id, nextStaff.id)}
                    title="Link this staff with the next staff"
                  >
                    <Link size={12} strokeWidth={1.8} />
                    Link staves
                  </button>
                {/if}
              </div>
            {/if}
          {/each}

        </div>

        {#if staves.length === 0}
          <div class="grid h-24 place-items-center text-[var(--muted)] text-[13px]">No staves. Add one from toolbar.</div>
        {/if}
      {/if}
    </main>

    <section class="shrink-0 border-t border-[var(--line)] bg-[var(--surface)] text-[var(--ink-2)] [box-shadow:0_-6px_20px_rgb(18_24_29_/_0.05)]">
      <div class="flex items-center gap-[7px] min-h-[42px] px-[14px] py-[7px] border-b border-[var(--line)] bg-[color-mix(in_oklch,_var(--surface)_82%,_var(--bg))] max-[699px]:px-[10px] max-[699px]:py-[6px] max-[699px]:min-h-[38px]">
        <span class="font-['JetBrains_Mono',ui-monospace,monospace] text-[10px] leading-none text-[var(--ink-3)] tracking-[0.08em] uppercase max-[699px]:hidden">Piano</span>
        <span class="tag max-[699px]:hidden">C2 - C6</span>
        <NotePreview embedded />
        <div class="range-seg" aria-label="Keyboard range">
          <button class:active={pianoRange === 'low'} onclick={() => { pianoRange = 'low'; }}>Low</button>
          <button class:active={pianoRange === 'mid'} onclick={() => { pianoRange = 'mid'; }}>Mid</button>
          <button class:active={pianoRange === 'full'} onclick={() => { pianoRange = 'full'; }}>Full</button>
        </div>
        {#if !isMobile}
          <label class="piano-height-control" title="Piano height">
            <span>Height</span>
            <input
              type="range"
              min="100"
              max="220"
              step="5"
              bind:value={pianoHeight}
              aria-label="Piano height"
            />
          </label>
        {/if}
        <span class="text-[var(--ink-3)] text-[12px] max-[720px]:hidden max-[699px]:hidden">
          <span class="kbd-mini">A</span>-<span class="kbd-mini">K</span> for one octave
        </span>
        {#if midi.supported}
          <span
            class="midi-badge inline-flex items-center gap-[5px] h-6 px-[9px] border border-[var(--line)] rounded-full font-['JetBrains_Mono',ui-monospace,monospace] text-[10px] tracking-[0.06em] uppercase text-[var(--ink-3)] bg-transparent shrink-0"
            class:midi-connected={midi.connected}
            title={midi.error ?? (midi.connected ? midi.deviceName ?? 'MIDI connected' : 'No MIDI device detected')}
          >
            <span class="midi-dot"></span>
            {midi.connected ? (midi.deviceName ?? 'MIDI') : 'MIDI'}
          </span>
        {/if}
        <div class="flex-1 min-w-0"></div>
        <button
          class="btn record-toggle max-[699px]:hidden"
          class:active={app.recordMode}
          onclick={() => { app.setRecordMode(!app.recordMode); }}
          title="{app.recordMode ? 'Click to switch to play-only mode' : 'Click to switch to record mode'}"
        >
          <span class="rec-dot"></span>
          {app.recordMode ? 'Record' : 'Play'}
        </button>
      </div>
      <div class="relative z-[3] h-0 pointer-events-none bg-transparent"></div>
      <div class="pb-1">
        <PianoKeyboard onKeyPress={handleKeyPress} range={pianoRange} height={isMobile ? null : pianoHeight} />
      </div>
      <div class="h-1 border-t border-[var(--line)] bg-[var(--surface-2)]"></div>
    </section>
  </div>
</div>

<BottomTabBar />
<ExportModal open={exportOpen} onClose={() => { exportOpen = false; }} />

{#if shortcutsOpen}
  <button
    class="fixed inset-0 z-[60] bg-black/35 [backdrop-filter:blur(2px)]"
    aria-label="Close shortcuts dialog"
    onclick={() => { shortcutsOpen = false; }}
  ></button>

  <div
    class="fixed left-1/2 top-1/2 z-[61] w-[min(92vw,520px)] max-h-[min(86vh,620px)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-[var(--line)] bg-[var(--surface)] p-5 shadow-[0_24px_60px_rgb(18_24_29/0.18)]"
    role="dialog"
    aria-labelledby="shortcuts-title"
    aria-modal="true"
  >
    <div class="mb-4 flex items-center justify-between gap-3">
      <h2 id="shortcuts-title" class="font-serif text-[18px] font-semibold text-[var(--ink)]">Keyboard shortcuts</h2>
      <button
        class="grid h-8 w-8 place-items-center rounded-md text-[var(--ink-3)] hover:bg-[var(--surface-2)] hover:text-[var(--ink-2)] focus-visible:outline-2 focus-visible:outline-[color:color-mix(in_oklch,_var(--accent)_60%,_transparent)]"
        onclick={() => { shortcutsOpen = false; }}
        aria-label="Close"
      >
        <X size={16} strokeWidth={1.8} />
      </button>
    </div>

    <div class="grid gap-5 sm:grid-cols-2">
      <section>
        <h3 class="mb-2 font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--ink-3)]">Note input</h3>
        <div class="shortcut-list">
          <div><span><kbd>1</kbd></span><span>Whole note</span></div>
          <div><span><kbd>2</kbd></span><span>Half note</span></div>
          <div><span><kbd>3</kbd></span><span>Quarter note</span></div>
          <div><span><kbd>4</kbd></span><span>Eighth note</span></div>
          <div><span><kbd>5</kbd></span><span>Sixteenth note</span></div>
          <div><span><kbd>.</kbd><kbd>D</kbd></span><span>Toggle dotted</span></div>
          <div><span><kbd>R</kbd></span><span>Toggle rest</span></div>
        </div>
      </section>

      <section>
        <h3 class="mb-2 font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--ink-3)]">Editing</h3>
        <div class="shortcut-list">
          <div><span><kbd>C</kbd></span><span>Chord mode</span></div>
          <div><span><kbd>X</kbd></span><span>Replace selected</span></div>
          <div><span><kbd>Del</kbd><kbd>Backspace</kbd></span><span>Delete selected</span></div>
          <div><span><kbd>Ctrl</kbd><kbd>Z</kbd></span><span>Undo</span></div>
          <div><span><kbd>Ctrl</kbd><kbd>Y</kbd></span><span>Redo</span></div>
          <div><span><kbd>Ctrl</kbd><kbd>C</kbd></span><span>Copy selected segment</span></div>
          <div><span><kbd>Ctrl</kbd><kbd>V</kbd></span><span>Paste into selected segment</span></div>
          <div><span><kbd>?</kbd></span><span>Show shortcuts</span></div>
          <div><span><kbd>Esc</kbd></span><span>Close dialog</span></div>
        </div>
      </section>

      <section class="sm:col-span-2">
        <h3 class="mb-2 font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--ink-3)]">Piano keyboard</h3>
        <div class="shortcut-list">
          <div><span><kbd>A</kbd><kbd>W</kbd><kbd>S</kbd><kbd>E</kbd><kbd>D</kbd><kbd>F</kbd><kbd>T</kbd><kbd>G</kbd><kbd>Y</kbd><kbd>H</kbd><kbd>U</kbd><kbd>J</kbd><kbd>K</kbd></span><span>Play one octave</span></div>
        </div>
      </section>
    </div>
  </div>
{/if}

<style>
  .staff-card {
    padding: 6px 14px 9px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    box-shadow: 0 1px 2px rgb(18 24 29 / 0.04);
    transition: border-color 150ms, box-shadow 150ms, padding 150ms;
  }

  .staff-card:hover {
    border-color: color-mix(in oklch, var(--muted) 50%, var(--line));
  }

  .staff-card.active {
    border-color: color-mix(in oklch, var(--accent) 64%, var(--line));
    box-shadow: 0 0 0 1px color-mix(in oklch, var(--accent) 44%, transparent), 0 8px 24px rgb(18 24 29 / 0.07);
  }

  .staff-card.grouped {
    border-left: 3px solid color-mix(in oklch, var(--accent) 76%, transparent);
  }

  .staff-card.group-first {
    padding-top: 7px;
  }

  .staff-card.group-last {
    padding-bottom: 11px;
  }

  .staff-play-btn.active {
    border-color: color-mix(in oklch, var(--accent) 45%, var(--line));
    background: color-mix(in oklch, var(--accent) 10%, var(--surface));
    color: var(--accent);
  }

  .staff-connector {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 34px;
    margin: 0;
  }

  .staff-connector::before {
    content: "";
    position: absolute;
    left: 18px;
    right: 18px;
    top: 50%;
    border-top: 1px dashed color-mix(in oklch, var(--line) 72%, transparent);
  }

  .staff-connector.conn-linked {
    min-height: 20px;
    justify-content: flex-start;
    padding-left: 11px;
    border-left: 3px solid color-mix(in oklch, var(--accent) 76%, transparent);
  }

  .staff-connector.conn-linked::before {
    left: 0;
    right: auto;
    width: 0;
    border-top: 0;
  }

  .staff-connector-btn {
    position: relative;
    z-index: 1;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 24px;
    padding: 0 9px;
    border: 1px solid var(--line);
    border-radius: 999px;
    background: var(--surface);
    color: var(--ink-3);
    cursor: pointer;
    font-family: "JetBrains Mono", ui-monospace, monospace;
    font-size: 10px;
    line-height: 1;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }

  .staff-connector-btn:hover {
    border-color: color-mix(in oklch, var(--accent) 46%, var(--line));
    color: var(--accent);
  }

  .staff-connector-btn.linked {
    height: 20px;
    border-color: color-mix(in oklch, var(--accent) 28%, var(--line));
    background: color-mix(in oklch, var(--accent) 7%, var(--surface));
    color: color-mix(in oklch, var(--accent) 72%, var(--ink-2));
    font-size: 9px;
  }

  .midi-badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 24px;
    padding: 0 9px;
    border: 1px solid var(--line);
    border-radius: 999px;
    font-family: 'JetBrains Mono', ui-monospace, monospace;
    font-size: 10px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--ink-3);
    background: transparent;
    flex-shrink: 0;
  }

  .midi-dot {
    width: 6px;
    height: 6px;
    border-radius: 999px;
    background: var(--muted);
    opacity: 0.5;
    flex-shrink: 0;
  }

  .midi-badge.midi-connected {
    border-color: color-mix(in oklch, oklch(70% 0.18 145) 55%, var(--line));
    color: oklch(65% 0.15 145);
  }

  .midi-badge.midi-connected .midi-dot {
    background: oklch(65% 0.18 145);
    opacity: 1;
    box-shadow: 0 0 4px oklch(65% 0.18 145 / 0.5);
  }

  .record-toggle {
    border-color: var(--line);
    background: var(--surface);
    color: var(--ink-2);
    height: 36px;
    padding: 0 15px;
    font-size: 14px;
  }

  .record-toggle.active {
    border-color: var(--line);
    background: var(--surface);
    color: var(--ink-2);
  }

  .record-toggle .rec-dot {
    width: 8px;
    height: 8px;
    border-radius: 999px;
    background: currentColor;
    opacity: 0.65;
  }

  .record-toggle.active .rec-dot {
    background: var(--accent);
    opacity: 1;
    box-shadow: none;
  }

  .range-seg {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    height: 32px;
    padding: 3px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: color-mix(in oklch, var(--surface-2) 65%, transparent);
  }

  .range-seg button {
    height: 24px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--ink-3);
    cursor: pointer;
    font-size: 12px;
    font-weight: 700;
    padding: 0 10px;
  }

  .range-seg button.active {
    background: var(--surface);
    color: var(--ink-2);
    box-shadow: 0 1px 4px rgb(18 24 29 / 0.10);
  }

  .piano-height-control {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    height: 32px;
    padding: 0 10px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: color-mix(in oklch, var(--surface-2) 50%, transparent);
    color: var(--ink-3);
    font-family: "JetBrains Mono", ui-monospace, monospace;
    font-size: 10px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    white-space: nowrap;
  }

  .piano-height-control input {
    width: 112px;
    accent-color: var(--accent);
  }

  .kbd-mini {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 20px;
    height: 22px;
    border: 1px solid var(--line);
    border-bottom-width: 2px;
    border-radius: 5px;
    background: var(--surface);
    color: var(--ink-3);
    font-family: "JetBrains Mono", ui-monospace, monospace;
    font-size: 11px;
  }

  .shortcut-list {
    display: grid;
    gap: 8px;
  }

  .shortcut-list > div {
    display: grid;
    grid-template-columns: minmax(92px, max-content) 1fr;
    align-items: center;
    gap: 12px;
    min-height: 28px;
    color: var(--ink-2);
    font-size: 13px;
  }

  .shortcut-list > div > span:first-child {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }

  .shortcut-list kbd {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 24px;
    height: 24px;
    padding: 0 7px;
    border: 1px solid var(--line);
    border-bottom-width: 2px;
    border-radius: 6px;
    background: color-mix(in oklch, var(--surface-2) 58%, var(--surface));
    color: var(--ink);
    font-family: "JetBrains Mono", ui-monospace, monospace;
    font-size: 11px;
    font-weight: 700;
    line-height: 1;
  }

  @media (max-width: 720px) {
    .staff-card {
      padding: 8px;
      border-radius: 6px;
    }

    .staff-connector {
      min-height: 30px;
    }
  }

  @media (max-width: 699px) {
    .shortcut-list > div {
      grid-template-columns: 1fr;
      gap: 5px;
    }

    .range-seg {
      height: 28px;
    }

    .record-toggle {
      display: none;
    }
  }

  @media (max-width: 420px) {
    .phone-hide {
      display: none !important;
    }
  }

  @media (max-width: 380px) {
    .phone-hide-tight {
      display: none !important;
    }

    .phone-icon-only {
      width: 36px;
      padding: 0;
      gap: 0;
    }

    .phone-icon-only .phone-label {
      display: none;
    }
  }
</style>
