<script lang="ts">
  import { onMount } from 'svelte';
  import { app } from '$lib/state.svelte';
  import { noteToMidi } from '$lib/music';
  import { playMidi } from '$lib/audio';

  import SheetSidebar from '$lib/components/SheetSidebar.svelte';
  import NoteToolbar from '$lib/components/NoteToolbar.svelte';
  import PlaybackControls from '$lib/components/PlaybackControls.svelte';
  import StaffRenderer from '$lib/components/StaffRenderer.svelte';
  import NotePreview from '$lib/components/NotePreview.svelte';
  import PianoKeyboard from '$lib/components/PianoKeyboard.svelte';

  const sheet = $derived(app.currentSheet);
  const staves = $derived(sheet?.staves ?? []);

  let titleEditing = $state(false);
  let titleInput = $state('');

  function startTitleEdit() { titleInput = sheet?.title ?? ''; titleEditing = true; }
  function commitTitle() {
    if (titleInput.trim() && sheet) app.renameSheet(sheet.id, titleInput.trim());
    titleEditing = false;
  }

  function handleKeyPress(midi: number) {
    if (!app.recordMode) return;
    const target = staves.find(s => s.id === app.activeStaffId) ?? staves[0];
    if (!target) return;
    app.addNoteByMidi(target.id, midi, { replaceSelection: false });
  }

  function handleKeydown(e: KeyboardEvent) {
    const el = e.target as HTMLElement;
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return;
    const pianoKeys = new Set(['a','w','s','e','d','f','t','g','y','h','u','j','k']);
    if (app.recordMode && pianoKeys.has(e.key.toLowerCase())) return;
    switch (e.key) {
      case 'Delete':
      case 'Backspace':
        e.preventDefault();
        app.deleteSelectedNote();
        break;
      case '1': app.selectedDuration = '1'; break;
      case '2': app.selectedDuration = '2'; break;
      case '3': app.selectedDuration = '4'; break;
      case '4': app.selectedDuration = '8'; break;
      case '5': app.selectedDuration = '16'; break;
      case 'd': case 'D': app.isDotted = !app.isDotted; break;
      case 'r': case 'R': app.isRest = !app.isRest; break;
    }
  }

  function isConnectedToNext(staffIdx: number): boolean {
    if (staffIdx >= staves.length - 1) return false;
    const a = staves[staffIdx];
    const b = staves[staffIdx + 1];
    return !!a.groupId && a.groupId === b.groupId;
  }

  onMount(() => {
    if (staves.length > 0 && !app.activeStaffId) {
      app.activeStaffId = staves[0].id;
    }
  });
</script>

<svelte:window onkeydown={handleKeydown}/>

{#if app.sidebarOpen}
  <div
    class="sidebar-overlay"
    role="button"
    tabindex="0"
    onclick={() => { app.sidebarOpen = false; }}
    onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') app.sidebarOpen = false; }}
  ></div>
{/if}

<div class="app-shell">
  <div class="sidebar-drawer" class:open={app.sidebarOpen}>
    <SheetSidebar />
    <button
      class="sidebar-close"
      onclick={() => { app.sidebarOpen = false; }}
      title="Close sidebar"
      aria-label="Close sidebar"
    >
      <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
      </svg>
    </button>
  </div>

  <div class="main-column">
    <header class="top-bar">
      <button
        class="btn btn-icon"
        onclick={() => { app.sidebarOpen = !app.sidebarOpen; }}
        title="Toggle sheets sidebar"
        aria-label="Toggle sheets sidebar"
      >
        <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 6h16M4 12h16M4 18h16" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
        </svg>
      </button>

      <div class="brand-lockup">
        <div class="brand-mark" aria-hidden="true">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
            <path d="M5 19V6l11-2v13" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
            <circle cx="7.5" cy="19" r="2.5" fill="currentColor"/>
            <circle cx="18.5" cy="17" r="2.5" fill="currentColor"/>
          </svg>
        </div>
        <span class="brand-name">Hangvilla</span>
      </div>

      <span class="crumb">/</span>

      {#if titleEditing}
        <input
          class="title-input"
          bind:value={titleInput}
          onblur={commitTitle}
          onkeydown={(e) => { if (e.key === 'Enter') commitTitle(); if (e.key === 'Escape') titleEditing = false; }}
        />
      {:else}
        <button
          class="title-button"
          onclick={startTitleEdit}
          title="Rename sheet"
        >{sheet?.title ?? '-'}</button>
      {/if}

      <span class="tag">Draft</span>
      <div class="top-spacer"></div>

      <button class="btn btn-ghost btn-icon" title="Undo" aria-label="Undo">
        <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M9 14L4 9l5-5M4 9h11a5 5 0 010 10h-3" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </button>
      <button class="btn btn-ghost btn-icon" title="Redo" aria-label="Redo">
        <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M15 14l5-5-5-5M20 9H9a5 5 0 000 10h3" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </button>
      <div class="toolbar-divider"></div>
      <button class="btn btn-ghost" title="Saved locally">
        <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M5 3h11l3 3v14H5V3zM8 3v6h8V3M8 21v-6h8v6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>
        </svg>
        Save
      </button>
      <button class="btn" title="Export from sidebar">
        <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 12v7h16v-7M16 6l-4-4-4 4M12 2v14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        Share
      </button>
    </header>

    <NoteToolbar />
    <PlaybackControls />

    <main class="staff-area">
      {#if sheet}
        <div class="staff-stack">
          {#each staves as staff, si}
            {@const connToNext = isConnectedToNext(si)}
            {@const connToPrev = si > 0 && isConnectedToNext(si - 1)}
            {@const inGroup = !!staff.groupId}
            {@const nextStaff = si < staves.length - 1 ? staves[si + 1] : null}
            {@const canLink = !!nextStaff && (!staff.groupId || staff.groupId !== nextStaff.groupId)}

            <section
              class="staff-card fade-in"
              class:active={app.activeStaffId === staff.id}
              class:grouped={inGroup}
              class:group-first={inGroup && !connToPrev}
              class:group-last={inGroup && !connToNext}
              style="margin-bottom: {connToNext ? '0' : '12px'};"
            >
              <div class="staff-head">
                <div class="staff-meta">
                  <span class="staff-title">{staff.clef === 'treble' ? 'Treble' : 'Bass'} clef</span>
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
                </div>
                <div class="staff-actions">
                  {#if staff.groupId}
                    <button
                      class="btn btn-ghost btn-small"
                      onclick={(e) => { e.stopPropagation(); app.disconnectStaff(staff.id); }}
                      title="Disconnect from group"
                    >Unlink</button>
                  {/if}
                  {#if canLink}
                    <button
                      class="btn btn-ghost btn-small"
                      onclick={(e) => { e.stopPropagation(); app.connectStaves(staff.id, nextStaff!.id); }}
                      title="Link to staff below"
                    >Link</button>
                  {/if}
                  <button
                    class="btn btn-ghost btn-icon"
                    onclick={(e) => { e.stopPropagation(); app.removeStaff(staff.id); }}
                    disabled={staves.length <= 1}
                    title="Remove staff"
                    aria-label="Remove staff"
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
                    </svg>
                  </button>
                </div>
              </div>

              <div
                class="staff-scroll"
                role="button"
                tabindex="0"
                onclick={() => { app.activeStaffId = staff.id; app.selectedNoteId = null; }}
                onkeydown={(e) => { if (e.key === 'Enter') app.activeStaffId = staff.id; }}
              >
                <StaffRenderer
                  {staff}
                  {sheet}
                  isFirst={true}
                  onNoteClick={(sid, mid, nid) => {
                    app.selectNote(sid, mid, nid);
                    const st = staves.find(s => s.id === sid);
                    const note = st?.measures.find(m => m.id === mid)?.notes.find(n => n.id === nid);
                    if (note && !note.isRest) playMidi(noteToMidi(note.noteName, note.accidental, note.octave));
                  }}
                />
              </div>
            </section>

            {#if nextStaff}
              <div class="conn-row" class:conn-linked={connToNext}>
                {#if connToNext}
                  <span class="conn-label">linked</span>
                {/if}
              </div>
            {/if}
          {/each}

          <button class="add-staff-card" onclick={() => app.addStaff('treble')}>
            <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
            </svg>
            Add staff
          </button>
        </div>

        {#if staves.length === 0}
          <div class="empty-state">No staves. Add one from toolbar.</div>
        {/if}
      {/if}
    </main>

    <NotePreview />

    <section class="piano-dock">
      <div class="piano-head">
        <span class="section-label">Piano</span>
        <span class="tag">C2 - C6</span>
        <div class="range-seg" aria-label="Keyboard range">
          <button>Low</button>
          <button>Mid</button>
          <button class="active">Full</button>
        </div>
        <span class="piano-hint"><span class="kbd-mini">A</span>-<span class="kbd-mini">K</span> for one octave</span>
        <div class="piano-spacer"></div>
        <button
          class="btn record-toggle"
          class:active={app.recordMode}
          onclick={() => { app.recordMode = !app.recordMode; }}
          title="{app.recordMode ? 'Click to switch to play-only mode' : 'Click to switch to record mode'}"
        >
          <span class="rec-dot"></span>
          {app.recordMode ? 'Record' : 'Play'}
        </button>
      </div>
      <div class="key-well"></div>
      <div class="keyboard-pad">
        <PianoKeyboard onKeyPress={handleKeyPress} />
      </div>
      <div class="key-bed"></div>
    </section>
  </div>
</div>

<style>
  .app-shell {
    display: flex;
    height: 100dvh;
    overflow: hidden;
    background: var(--bg);
    color: var(--ink);
  }

  .main-column {
    display: flex;
    flex: 1;
    min-width: 0;
    flex-direction: column;
    overflow: hidden;
  }

  .sidebar-overlay {
    position: fixed;
    inset: 0;
    z-index: 40;
    background: rgb(10 14 17 / 0.38);
  }

  .sidebar-drawer {
    position: fixed;
    inset: 0 auto 0 0;
    z-index: 50;
    display: flex;
    transform: translateX(-100%);
    transition: transform 220ms cubic-bezier(0.4, 0, 0.2, 1);
  }

  .sidebar-drawer.open {
    transform: translateX(0);
  }

  .sidebar-drawer:not(.open) .sidebar-close {
    display: none;
  }

  .sidebar-close {
    position: absolute;
    top: 10px;
    right: -36px;
    display: grid;
    width: 32px;
    height: 32px;
    place-items: center;
    border: 1px solid var(--line);
    border-radius: 0 6px 6px 0;
    background: var(--surface);
    color: var(--muted);
    cursor: pointer;
  }

  .top-bar {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 52px;
    padding: 0 14px;
    flex-shrink: 0;
    border-bottom: 1px solid var(--line);
    background: color-mix(in oklch, var(--surface) 88%, transparent);
    backdrop-filter: blur(20px);
  }

  .brand-lockup {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .brand-mark {
    display: grid;
    width: 26px;
    height: 26px;
    place-items: center;
    border-radius: 7px;
    background: var(--accent);
    color: white;
    box-shadow: 0 4px 12px color-mix(in oklch, var(--accent) 24%, transparent);
  }

  .brand-name,
  .title-button,
  .title-input {
    font-family: Inter, ui-sans-serif, system-ui, sans-serif;
    font-size: 14px;
    font-weight: 600;
    letter-spacing: 0;
  }

  .brand-name {
    color: var(--ink);
  }

  .crumb {
    color: var(--muted);
  }

  .title-button {
    max-width: min(34vw, 320px);
    overflow: hidden;
    border: 0;
    background: transparent;
    color: var(--ink);
    cursor: text;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .title-button:hover {
    color: var(--accent);
  }

  .title-input {
    min-width: 160px;
    max-width: 320px;
    border: 0;
    border-bottom: 1px solid var(--accent);
    outline: 0;
    background: transparent;
    color: var(--ink);
  }

  .top-spacer,
  .piano-spacer {
    flex: 1;
    min-width: 0;
  }

  .staff-area {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 14px 16px;
    background:
      linear-gradient(180deg, color-mix(in oklch, var(--bg) 88%, white), var(--bg)),
      radial-gradient(circle at 12% 0%, rgb(82 126 150 / 0.08), transparent 28%);
    scrollbar-color: var(--line) transparent;
    scrollbar-width: thin;
  }

  .staff-stack {
    display: flex;
    max-width: 1200px;
    margin: 0 auto;
    flex-direction: column;
  }

  .staff-card {
    padding: 12px 14px 14px;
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
    padding-top: 14px;
  }

  .staff-card.group-last {
    padding-bottom: 16px;
  }

  .staff-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 7px;
  }

  .staff-meta,
  .staff-actions,
  .piano-head {
    display: flex;
    align-items: center;
    gap: 7px;
  }

  .staff-title,
  .section-label {
    font-family: "JetBrains Mono", ui-monospace, monospace;
    font-size: 10px;
    line-height: 1;
    color: var(--muted);
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  .staff-scroll {
    overflow-x: auto;
    overflow-y: visible;
    padding: 2px 4px;
    cursor: pointer;
    scrollbar-color: var(--line) transparent;
    scrollbar-width: thin;
  }

  .staff-scroll::-webkit-scrollbar,
  .staff-area::-webkit-scrollbar {
    height: 5px;
    width: 5px;
  }

  .staff-scroll::-webkit-scrollbar-thumb,
  .staff-area::-webkit-scrollbar-thumb {
    border-radius: 3px;
    background: var(--line);
  }

  .add-staff-card {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    height: 40px;
    border: 1px dashed color-mix(in oklch, var(--muted) 48%, var(--line));
    border-radius: 8px;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
    font-family: Inter, ui-sans-serif, system-ui, sans-serif;
    font-size: 12px;
    font-weight: 600;
  }

  .add-staff-card:hover {
    border-color: var(--accent);
    color: var(--accent);
    background: color-mix(in oklch, var(--accent) 6%, transparent);
  }

  .empty-state {
    display: grid;
    height: 96px;
    place-items: center;
    color: var(--muted);
    font-size: 13px;
  }

  .conn-row {
    height: 8px;
    margin-bottom: 0;
    display: flex;
    align-items: center;
    padding-left: 0;
    transition: border-color 150ms;
  }

  .conn-row.conn-linked {
    border-left: 3px solid color-mix(in oklch, var(--accent) 76%, transparent);
    padding-left: 10px;
  }

  .conn-label {
    font-size: 8px;
    font-family: "JetBrains Mono", ui-monospace, monospace;
    letter-spacing: 0.1em;
    color: color-mix(in oklch, var(--accent) 56%, transparent);
    text-transform: uppercase;
  }

  .piano-dock {
    flex-shrink: 0;
    border-top: 1px solid var(--line);
    background: var(--surface);
    color: var(--ink-2);
    box-shadow: 0 -6px 20px rgb(18 24 29 / 0.05);
  }

  .piano-head {
    min-height: 42px;
    padding: 7px 14px;
    border-bottom: 1px solid var(--line);
    background: color-mix(in oklch, var(--surface) 82%, var(--bg));
  }

  .piano-head .section-label {
    color: var(--ink-3);
  }

  .piano-hint {
    color: var(--ink-3);
    font-size: 12px;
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

  .key-well {
    position: relative;
    z-index: 3;
    height: 0;
    pointer-events: none;
    background: transparent;
  }

  .keyboard-pad {
    padding: 0 0 4px;
  }

  .key-bed {
    height: 4px;
    border-top: 1px solid var(--line);
    background: var(--surface-2);
    box-shadow: none;
  }

  @media (max-width: 720px) {
    .top-bar {
      gap: 7px;
      padding: 0 10px;
    }

    .brand-name,
    .crumb,
    .top-bar .tag,
    .top-bar .toolbar-divider,
    .top-bar .btn:not(.btn-icon),
    .piano-hint {
      display: none;
    }

    .staff-area {
      padding: 10px;
    }

    .staff-card {
      padding: 10px;
    }

    .staff-actions .btn-small {
      display: none;
    }
  }
</style>
