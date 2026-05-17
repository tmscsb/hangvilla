<script lang="ts">
  import { onMount } from 'svelte';
  import { app } from '$lib/state.svelte';
  import { midiToNote, noteToMidi } from '$lib/music';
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

  // Called when a piano key is pressed
  function handleKeyPress(midi: number) {
    if (!app.recordMode) return; // play-only mode: don't add
    const target = staves.find(s => s.id === app.activeStaffId) ?? staves[0];
    if (!target) return;
    app.addNoteByMidi(target.id, midi);
  }

  function handleKeydown(e: KeyboardEvent) {
    const el = e.target as HTMLElement;
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return;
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

<!-- Sidebar overlay for mobile -->
{#if app.sidebarOpen}
  <div
    style="position: fixed; inset: 0; background: rgba(0,0,0,0.3); z-index: 40;"
    role="button"
    tabindex="0"
    onclick={() => { app.sidebarOpen = false; }}
    onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') app.sidebarOpen = false; }}
  ></div>
{/if}

<div style="display: flex; height: 100dvh; overflow: hidden; background: var(--paper);">

  <!-- Sidebar -->
  <div style="
    position: fixed; top: 0; left: 0; bottom: 0; z-index: 50;
    transform: {app.sidebarOpen ? 'translateX(0)' : 'translateX(-100%)'};
    transition: transform 220ms cubic-bezier(0.4,0,0.2,1);
    display: flex;
  ">
    <SheetSidebar />
    <!-- Close button on sidebar -->
    <button
      onclick={() => { app.sidebarOpen = false; }}
      style="
        position: absolute; top: 10px; right: -36px;
        width: 32px; height: 32px;
        background: var(--paper-dark); border: 1px solid var(--border-col);
        border-radius: 0 6px 6px 0;
        color: var(--muted); font-size: 14px; cursor: pointer;
        display: {app.sidebarOpen ? 'flex' : 'none'}; align-items: center; justify-content: center;
      "
      title="Close sidebar"
    >✕</button>
  </div>

  <!-- Main column (full width) -->
  <div style="display: flex; flex-direction: column; flex: 1; min-width: 0; overflow: hidden;">

    <!-- Header -->
    <header style="
      display: flex; align-items: center; gap: 12px;
      padding: 0 16px; height: 52px; flex-shrink: 0;
      background: oklch(95.8% 0.014 83 / 0.82);
      border-bottom: 1px solid oklch(80% 0.018 83 / 0.5);
      backdrop-filter: blur(24px);
      -webkit-backdrop-filter: blur(24px);
    ">
      <!-- Sidebar toggle -->
      <button
        onclick={() => { app.sidebarOpen = !app.sidebarOpen; }}
        style="
          width: 38px; height: 38px;
          background: oklch(97% 0.010 83 / 0.55); border: 1px solid oklch(78% 0.018 83 / 0.6);
          border-radius: 10px; cursor: pointer; color: var(--ink);
          display: flex; align-items: center; justify-content: center;
          font-size: 17px; flex-shrink: 0;
          transition: background 130ms, border-color 130ms, transform 80ms;
        "
        title="Toggle sheets sidebar"
        onmouseenter={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'oklch(93% 0.018 83 / 0.9)'; }}
        onmouseleave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'oklch(97% 0.010 83 / 0.55)'; }}
      >☰</button>

      <span style="font-size: 11px; font-weight: 500; letter-spacing: 0.2em; color: var(--muted); font-family: 'Crimson Pro', serif; flex-shrink: 0;">
        HANGVILLA
      </span>

      <div style="width: 1px; height: 16px; background: var(--border-col); flex-shrink: 0;"></div>

      <!-- Editable sheet title -->
      {#if titleEditing}
        <input
          style="
            background: transparent; border: none; border-bottom: 1.5px solid var(--accent);
            color: var(--ink); font-size: 18px; font-weight: 300; font-family: 'Crimson Pro', serif;
            padding: 0 2px; outline: none; min-width: 160px; max-width: 300px;
          "
          bind:value={titleInput}
          onblur={commitTitle}
          onkeydown={(e) => { if (e.key === 'Enter') commitTitle(); if (e.key === 'Escape') titleEditing = false; }}
        />
      {:else}
        <h1
          style="
            font-size: 18px; font-weight: 300; color: var(--ink);
            font-family: 'Crimson Pro', serif; letter-spacing: 0.02em;
            line-height: 1; cursor: text; white-space: nowrap;
            overflow: hidden; text-overflow: ellipsis; max-width: 240px;
          "
          ondblclick={startTitleEdit}
          title="Double-click to rename"
        >{sheet?.title ?? '—'}</h1>
      {/if}

      <div style="flex: 1; min-width: 0;"></div>

      <!-- Keyboard shortcuts hint (hidden on small screens) -->
      <div style="font-size: 10px; color: var(--muted); font-family: 'JetBrains Mono', monospace; gap: 14px; flex-shrink: 0;" class="hints">
        <span title="Keys 1-5 select note duration">1-5 dur</span>
        <span title="D key toggles dot">D dot</span>
        <span title="R key toggles rest">R rest</span>
        <span title="Delete removes selected note">⌫ del</span>
      </div>
    </header>

    <!-- Toolbar -->
    <NoteToolbar />

    <!-- Playback bar -->
    <PlaybackControls />

    <!-- Staff editor -->
    <div
      class="staff-area"
      style="flex: 1; min-height: 0; padding: 16px 20px; overflow-y: auto;"
    >
      {#if sheet}
        {#each staves as staff, si}
          {@const connToNext = isConnectedToNext(si)}
          {@const connToPrev = si > 0 && isConnectedToNext(si - 1)}
          {@const inGroup = !!staff.groupId}
          {@const nextStaff = si < staves.length - 1 ? staves[si + 1] : null}
          {@const canLink = !!nextStaff && (!staff.groupId || staff.groupId !== nextStaff.groupId)}

          <div
            class="fade-in staff-wrap"
            class:grouped={inGroup}
            class:group-first={inGroup && !connToPrev}
            class:group-last={inGroup && !connToNext}
            style="margin-bottom: {connToNext ? '0' : '20px'};"
          >
            <div style="display: flex; align-items: center; gap: 6px; padding-left: 2px; margin-bottom: 4px;">
              <span style="font-size: 11px; color: var(--muted); font-style: italic; font-family: 'Crimson Pro', serif;">
                {staff.clef === 'treble' ? 'Treble' : 'Bass'} clef
              </span>
              {#if app.activeStaffId === staff.id}
                <span style="
                  font-size: 9px; color: var(--accent);
                  background: oklch(95% 0.04 29); border-radius: 10px;
                  padding: 1px 6px; font-family: 'JetBrains Mono', monospace;
                ">active</span>
              {/if}

              <div style="flex: 1;"></div>

              <!-- Link/unlink button -->
              {#if staff.groupId}
                <button
                  class="staff-action-btn linked"
                  onclick={() => app.disconnectStaff(staff.id)}
                  title="Disconnect from group"
                >⛓ unlink</button>
              {/if}
              {#if canLink}
                <button
                  class="staff-action-btn"
                  onclick={() => app.connectStaves(staff.id, nextStaff!.id)}
                  title="Link to staff below"
                >↕ link</button>
              {/if}

              <button
                class="staff-action-btn"
                style="opacity: {staves.length <= 1 ? 0.25 : 0.55};"
                onclick={() => app.removeStaff(staff.id)}
                disabled={staves.length <= 1}
                title="Remove staff"
              >remove</button>
            </div>

            <div
              class="staff-scroll"
              style="
                background: var(--paper);
                border: 1px solid var(--border-col);
                border-radius: 6px;
                padding: 4px 8px;
                cursor: {app.activeStaffId === staff.id ? 'default' : 'pointer'};
                box-shadow: {app.activeStaffId === staff.id
                  ? 'inset 0 0 0 1.5px var(--accent)'
                  : 'none'};
                transition: box-shadow 150ms;
              "
              role="button"
              tabindex="0"
              onclick={() => { app.activeStaffId = staff.id; app.selectedNoteId = null; }}
              onkeydown={(e) => { if (e.key === 'Enter') { app.activeStaffId = staff.id; } }}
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
                onStaffClick={(sid) => { app.activeStaffId = sid; app.selectedNoteId = null; }}
              />
            </div>
          </div>

          <!-- Connector row between staves -->
          {#if nextStaff}
            <div class="conn-row" class:conn-linked={connToNext}>
              {#if connToNext}
                <span class="conn-label">linked</span>
              {/if}
            </div>
          {/if}
        {/each}

        {#if staves.length === 0}
          <div style="display: flex; align-items: center; justify-content: center; height: 80px;">
            <span style="font-size: 14px; color: var(--muted); font-style: italic; font-family: 'Crimson Pro', serif;">
              No staves — add one from the toolbar above.
            </span>
          </div>
        {/if}
      {/if}
    </div>

    <!-- Note preview -->
    <NotePreview />

    <!-- Keyboard section -->
    <div style="
      background: oklch(11% 0.028 42 / 0.98);
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
      border-top: 1px solid rgba(255,255,255,0.10);
      flex-shrink: 0;
      box-shadow: 0 -4px 24px rgba(0,0,0,0.3);
    ">
      <!-- Keyboard header -->
      <div style="
        display: flex; align-items: center; gap: 10px;
        padding: 8px 16px 7px;
        border-bottom: 1px solid rgba(255,255,255,0.07);
        background: linear-gradient(to bottom, rgba(255,255,255,0.04), transparent);
      ">
        <span style="font-size: 9px; letter-spacing: 0.20em; color: rgba(255,255,255,0.35); font-family: 'JetBrains Mono', monospace; text-shadow: 0 1px 3px rgba(0,0,0,0.5);">PIANO</span>

        <div style="flex: 1;"></div>

        <!-- Record mode toggle -->
        <button
          onclick={() => { app.recordMode = !app.recordMode; }}
          style="
            display: flex; align-items: center; gap: 7px;
            padding: 5px 14px;
            height: 32px;
            border-radius: 20px;
            border: 1px solid {app.recordMode ? 'oklch(44% 0.16 29)' : 'rgba(255,255,255,0.14)'};
            background: {app.recordMode ? 'oklch(38% 0.16 29 / 0.85)' : 'rgba(255,255,255,0.05)'};
            color: {app.recordMode ? 'white' : 'rgba(255,255,255,0.42)'};
            cursor: pointer; font-size: 11px; font-family: 'JetBrains Mono', monospace;
            transition: all 150ms;
            letter-spacing: 0.05em;
          "
          title="{app.recordMode ? 'Click to switch to Play-only mode' : 'Click to switch to Record mode (adds notes to sheet)'}"
        >
          <span style="
            width: 8px; height: 8px; border-radius: 50%;
            background: {app.recordMode ? '#ff5555' : 'rgba(255,255,255,0.25)'};
            flex-shrink: 0;
            {app.recordMode ? 'box-shadow: 0 0 8px rgba(255,80,80,0.7);' : ''}
            transition: all 150ms;
          "></span>
          {app.recordMode ? 'REC' : 'PLAY'}
        </button>

        <span style="font-size: 10px; color: rgba(255,255,255,0.30); font-family: 'Crimson Pro', serif; font-style: italic; letter-spacing: 0.04em;">
          C2 – C6
        </span>
      </div>

      <!-- Piano keyboard -->
      <div style="position: relative;">
        <!-- Key-well top shadow (depth illusion) -->
        <div style="
          height: 8px;
          background: linear-gradient(to bottom, rgba(0,0,0,0.65) 0%, transparent 100%);
          position: relative; z-index: 3; pointer-events: none;
        "></div>
        <div style="padding: 4px 0 6px;">
          <PianoKeyboard onKeyPress={handleKeyPress} />
        </div>
        <!-- Key bed below -->
        <div style="
          height: 7px;
          background: linear-gradient(to bottom, oklch(8% 0.018 42) 0%, oklch(10% 0.022 42) 100%);
          border-top: 1px solid rgba(0,0,0,0.7);
          box-shadow: inset 0 2px 4px rgba(0,0,0,0.4);
        "></div>
      </div>
    </div>

  </div>
</div>

<style>
  .hints { display: flex; }
  @media (max-width: 600px) {
    .hints { display: none !important; }
  }

  .staff-wrap {
    transition: padding 150ms;
  }
  .staff-wrap.grouped {
    border-left: 3px solid oklch(44.2% 0.158 29.4 / 0.65);
    padding-left: 10px;
  }
  .staff-wrap.group-first {
    padding-top: 4px;
  }
  .staff-wrap.group-last {
    padding-bottom: 4px;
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
    border-left: 3px solid oklch(44.2% 0.158 29.4 / 0.65);
    padding-left: 10px;
  }
  .conn-label {
    font-size: 8px;
    font-family: 'JetBrains Mono', monospace;
    letter-spacing: 0.1em;
    color: oklch(44.2% 0.158 29.4 / 0.5);
    text-transform: uppercase;
  }

  .staff-action-btn {
    background: none;
    border: none;
    color: var(--muted);
    cursor: pointer;
    font-size: 10px;
    font-family: 'JetBrains Mono', monospace;
    padding: 2px 5px;
    border-radius: 4px;
    opacity: 0.6;
    transition: opacity 120ms, color 120ms, background 120ms;
    letter-spacing: 0.03em;
  }
  .staff-action-btn:hover {
    opacity: 1;
    background: oklch(90% 0.015 83 / 0.5);
  }
  .staff-action-btn.linked {
    color: oklch(44.2% 0.158 29.4);
    opacity: 0.8;
  }
  .staff-action-btn.linked:hover {
    opacity: 1;
  }
</style>
