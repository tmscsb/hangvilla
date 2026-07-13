<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { TIME_SIGNATURES, KEY_SIGNATURES, noteLabelFull, noteToMidiInKey } from '$lib/music';
  import type { Duration } from '$lib/music';
  import Settings from '@lucide/svelte/icons/settings';
  import Plus from '@lucide/svelte/icons/plus';
  import Replace from '@lucide/svelte/icons/replace';
  import Repeat2 from '@lucide/svelte/icons/repeat-2';
  import Combine from '@lucide/svelte/icons/combine';
  import Copy from '@lucide/svelte/icons/copy';
  import ClipboardPaste from '@lucide/svelte/icons/clipboard-paste';
  import PlusSquare from '@lucide/svelte/icons/plus-square';

  const durations: Array<{ d: Duration; title: string }> = [
    { d: '1', title: 'Whole' },
    { d: '2', title: 'Half' },
    { d: '4', title: 'Quarter' },
    { d: '8', title: 'Eighth' },
    { d: '16', title: '16th' },
  ];

  const sheet = $derived(app.currentSheet);
  const selectedMeasure = $derived.by(() => {
    if (!sheet || !app.activeStaffId || !app.selectedMeasureExplicit || !app.selectedMeasureId) return null;
    return sheet.staves
      .find(staff => staff.id === app.activeStaffId)
      ?.measures.find(measure => measure.id === app.selectedMeasureId) ?? null;
  });

  const selectedNote = $derived.by(() => {
    if (!sheet || !app.activeStaffId || !app.selectedNoteId) return null;
    const staff = sheet.staves.find(candidate => candidate.id === app.activeStaffId);
    if (!staff) return null;
    for (const measure of staff.measures) {
      const note = measure.notes.find(candidate => candidate.id === app.selectedNoteId);
      if (note) return note;
    }
    return null;
  });
  const activeStaff = $derived(sheet?.staves.find(staff => staff.id === app.activeStaffId) ?? null);
  const activeHasVoice2 = $derived(!!activeStaff?.voice2Clef || !!activeStaff?.measures.some(
    measure => measure.notes.some(note => note.voice === 2)
  ));
  const voice1Label = $derived(activeStaff?.choirVoice
    ? activeStaff.choirVoice[0].toUpperCase() + activeStaff.choirVoice.slice(1)
    : 'Voice 1');
  const voice2Label = $derived(activeStaff?.voice2ChoirVoice
    ? activeStaff.voice2ChoirVoice[0].toUpperCase() + activeStaff.voice2ChoirVoice.slice(1)
    : 'Voice 2');

  // Width-based layout breakpoints
  let toolbarEl = $state<HTMLDivElement | null>(null);
  let toolbarWidth = $state(9999);
  let settingsOpen = $state(false);
  let tempoInput = $state('120');
  let editingTempo = $state(false);

  // Layout modes derived from measured width
  const isMobile  = $derived(toolbarWidth < 700);
  const isTablet  = $derived(toolbarWidth >= 700 && toolbarWidth < 1320);
  const isDesktop = $derived(toolbarWidth >= 1320);

  $effect(() => {
    if (!toolbarEl) return;
    const ro = new ResizeObserver((entries) => {
      toolbarWidth = entries[0]?.contentRect.width ?? toolbarEl!.offsetWidth;
    });
    ro.observe(toolbarEl);
    // Set initial width
    toolbarWidth = toolbarEl.offsetWidth;
    return () => ro.disconnect();
  });

  // Close settings popover on outside click
  $effect(() => {
    if (!settingsOpen) return;
    function onPointerDown(e: PointerEvent) {
      if (toolbarEl && !toolbarEl.contains(e.target as Node)) {
        settingsOpen = false;
      }
    }
    document.addEventListener('pointerdown', onPointerDown, { capture: true });
    return () => document.removeEventListener('pointerdown', onPointerDown, { capture: true });
  });

  // Close on Escape
  $effect(() => {
    if (!settingsOpen) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') settingsOpen = false;
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  $effect(() => {
    if (!editingTempo) tempoInput = String(sheet?.tempo ?? 120);
  });

  function setDuration(d: Duration) {
    app.setSelectedDuration(d);
  }

  function commitTempo() {
    editingTempo = false;
    const value = Number.parseInt(tempoInput, 10);
    if (Number.isFinite(value)) app.setTempo(value);
    tempoInput = String(app.currentSheet?.tempo ?? 120);
  }

  function handleTempoKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      (e.currentTarget as HTMLInputElement).blur();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      editingTempo = false;
      tempoInput = String(sheet?.tempo ?? 120);
      (e.currentTarget as HTMLInputElement).blur();
      return;
    }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const value = Number.parseInt(tempoInput, 10);
      const base = Number.isFinite(value) ? value : (sheet?.tempo ?? 120);
      app.setTempo(base + (e.key === 'ArrowUp' ? 5 : -5));
      tempoInput = String(app.currentSheet?.tempo ?? 120);
    }
  }
</script>

{#snippet noteIcon(d: Duration)}
  <svg width="18" height="22" viewBox="0 0 24 30" style="display:block" aria-hidden="true">
    {#if d === '1'}
      <ellipse cx="12" cy="18" rx="7.2" ry="3.9" transform="rotate(-20 12 18)" fill="none" stroke="currentColor" stroke-width="2"/>
    {:else if d === '2'}
      <ellipse cx="7" cy="24" rx="6.8" ry="3.7" transform="rotate(-20 7 24)" fill="none" stroke="currentColor" stroke-width="2"/>
      <line x1="13.1" y1="24" x2="13.1" y2="4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
    {:else if d === '4'}
      <ellipse cx="7" cy="24" rx="6.8" ry="3.7" transform="rotate(-20 7 24)" fill="currentColor"/>
      <line x1="13.1" y1="24" x2="13.1" y2="4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
    {:else if d === '8'}
      <ellipse cx="7" cy="24" rx="6.8" ry="3.7" transform="rotate(-20 7 24)" fill="currentColor"/>
      <line x1="13.1" y1="24" x2="13.1" y2="4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
      <path d="M13.1 4 C17 7 21 12 17 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    {:else}
      <ellipse cx="7" cy="24" rx="6.8" ry="3.7" transform="rotate(-20 7 24)" fill="currentColor"/>
      <line x1="13.1" y1="24" x2="13.1" y2="4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
      <path d="M13.1 4 C17 7 21 11 17 15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M13.1 10 C17 13 21 17 17 21" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    {/if}
  </svg>
{/snippet}

{#snippet settingsPanel()}
  <!-- Time -->
  <div class="toolbar-group">
    <span class="group-label">Time</span>
    <select
      class="tool-select"
      value={sheet?.timeSignature.join('/')}
      onchange={(e) => {
        const [n, d] = (e.currentTarget as HTMLSelectElement).value.split('/').map(Number);
        app.setTimeSignature([n, d] as [number, number]);
      }}
    >
      {#each TIME_SIGNATURES as ts}
        <option value={ts.join('/')}>{ts[0]}/{ts[1]}</option>
      {/each}
    </select>
  </div>

  <div class="divider"></div>

  <!-- Key -->
  <div class="toolbar-group">
    <span class="group-label">Key</span>
    <select
      class="tool-select"
      style="min-width: 94px;"
      value={sheet?.keySignature ?? 0}
      onchange={(e) => app.setKeySignature(Number((e.currentTarget as HTMLSelectElement).value))}
    >
      {#each KEY_SIGNATURES as ks}
        <option value={ks.value}>{ks.label}</option>
      {/each}
    </select>
  </div>

  <div class="divider"></div>

  <!-- Staff density -->
  <div class="toolbar-group">
    <span class="group-label">Staff</span>
    <div class="seg">
      <button class:active={app.staffDensity === 'tight'} onclick={() => app.setStaffDensity('tight')} title="Tight staff spacing">Tight</button>
      <button class:active={app.staffDensity === 'normal'} onclick={() => app.setStaffDensity('normal')} title="Normal staff spacing">Normal</button>
      <button class:active={app.staffDensity === 'loose'} onclick={() => app.setStaffDensity('loose')} title="Loose staff spacing">Loose</button>
    </div>
  </div>

  <div class="divider"></div>

  <!-- Tempo -->
  <div class="toolbar-group">
    <span class="group-label">Tempo</span>
    <input
      class="tool-input"
      type="number" min="20" max="300"
      style="width: 60px;"
      value={tempoInput}
      onfocus={(e) => {
        editingTempo = true;
        tempoInput = String(sheet?.tempo ?? 120);
        (e.currentTarget as HTMLInputElement).select();
      }}
      oninput={(e) => {
        editingTempo = true;
        tempoInput = (e.currentTarget as HTMLInputElement).value;
      }}
      onblur={commitTempo}
      onkeydown={handleTempoKeydown}
    />
  </div>

  <div class="divider"></div>

  <!-- Add staff -->
  <div class="toolbar-group">
    <span class="group-label">Add staff</span>
    <div class="flex items-center gap-1">
      <button
        class="icon-btn flex-row min-w-0 px-3.5 py-1"
        onclick={() => app.addStaff('treble')}
        title="Add treble staff"
      >
        <Plus size={13} strokeWidth={2} />
        <span class="font-[Inter,ui-sans-serif,system-ui,sans-serif] text-[12px] font-bold">Treble</span>
      </button>
      <button
        class="icon-btn flex-row min-w-0 px-3.5 py-1"
        onclick={() => app.addStaff('bass')}
        title="Add bass staff"
      >
        <Plus size={13} strokeWidth={2} />
        <span class="font-[Inter,ui-sans-serif,system-ui,sans-serif] text-[12px] font-bold">Bass</span>
      </button>
    </div>
  </div>
{/snippet}

{#if !isMobile}
  <div class="toolbar-row" bind:this={toolbarEl}>
    <!-- Duration group -->
    <div class="toolbar-group">
      <span class="group-label">Duration</span>
      <div class="flex items-center gap-1">
        {#each durations as { d, title }}
          {@const active = app.selectedDuration === d && !app.isRest}
          <button
            class="icon-btn"
            class:active
            onclick={() => setDuration(d)}
            title={title}
            aria-label={title}
            aria-pressed={active}
          >
            {@render noteIcon(d)}
          </button>
        {/each}

        <!-- Dot -->
        <button
          class="icon-btn min-w-7.5"
          class:active={app.isDotted}
          onclick={() => app.toggleDotted()}
          title="Dotted note"
          aria-label="Toggle dotted"
          aria-pressed={app.isDotted}
        >
          <svg width="18" height="22" viewBox="0 0 24 30" aria-hidden="true" style="display:block">
            <circle cx="12" cy="15" r="3" fill="currentColor"/>
          </svg>
        </button>
      </div>
    </div>

    <div class="divider"></div>

    <!-- Rest -->
    <div class="toolbar-group toolbar-group--button">
      <button
        class="icon-btn flex-row gap-1.25 px-3.5 py-1 min-w-[unset]"
        class:active={app.isRest}
        onclick={() => app.addRest()}
        title="Add rest"
        aria-label="Add rest"
        aria-pressed={app.isRest}
      >
        <svg width="11" height="18" viewBox="0 0 14 22" fill="none" aria-hidden="true" style="display:block">
          <path d="M3 3 L8 9 L4 12 L9 18 L5 21" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        <span class="font-[Inter,ui-sans-serif,system-ui,sans-serif] text-[12px] font-bold tracking-[0] opacity-90">Rest</span>
      </button>
    </div>

    {#if activeHasVoice2}
      <div class="divider"></div>
      <div class="toolbar-group voice-input-group">
        <span class="group-label">Edit voice</span>
        <div class="voice-input-seg" aria-label="Active notation voice">
          <button
            class:active={app.selectedVoice === 1}
            onclick={() => app.setSelectedVoice(1)}
            title={`Add and edit notes in ${voice1Label}`}
          >
            <span>V1</span>{voice1Label}
          </button>
          <button
            class:active={app.selectedVoice === 2}
            onclick={() => app.setSelectedVoice(2)}
            title={`Add and edit notes in ${voice2Label}`}
          >
            <span>V2</span>{voice2Label}
          </button>
        </div>
      </div>
    {/if}

    <div class="toolbar-group toolbar-group--button">
      <button
        class="icon-btn flex-row gap-1.25 px-3.5 py-1 min-w-[unset]"
        class:active={app.chordMode}
        onclick={() => { app.chordMode = !app.chordMode; }}
        title="Chord mode: add piano input to selected note"
        aria-label="Toggle chord mode"
        aria-pressed={app.chordMode}
        aria-keyshortcuts="C"
      >
        <Combine size={13} strokeWidth={2} />
        <span class="font-[Inter,ui-sans-serif,system-ui,sans-serif] text-[12px] font-bold tracking-[0] opacity-90">Chord</span>
      </button>
    </div>

    {#if isDesktop}
      <div class="divider"></div>
      {@render settingsPanel()}
    {/if}

    {#if app.selectedNoteId}
      <div class="toolbar-group toolbar-group--inline gap-[8px]">
        {#if selectedNote}
          <span class="tag tag-accent">
            {#if selectedNote.isRest}
              Rest
            {:else}
              {noteLabelFull(selectedNote)} · MIDI {noteToMidiInKey(selectedNote.noteName, selectedNote.accidental, selectedNote.octave, sheet.keySignature)}
            {/if}
          </span>
          {#if !selectedNote.isRest}
            <span class="group-label">drag note up/down</span>
          {/if}
        {/if}
        <button
          class="icon-btn flex-row gap-1.25 px-3.5 py-1 min-w-[unset]"
          class:active={app.replaceMode}
          onclick={() => { app.replaceMode = !app.replaceMode; }}
          title={app.replaceMode ? 'Piano input replaces selected note' : 'Piano input appends notes'}
          aria-label="Toggle replace selected note"
          aria-pressed={app.replaceMode}
          aria-keyshortcuts="X"
        >
          <Replace size={13} strokeWidth={2} />
          <span class="font-[Inter,ui-sans-serif,system-ui,sans-serif] text-[12px] font-bold tracking-[0] opacity-90">Replace</span>
        </button>
        <span class="kbd">X</span>
        <span class="kbd">Del</span>
        <span class="group-label">delete note</span>
      </div>
    {:else if app.selectedMeasureExplicit && app.selectedMeasureId}
      <div class="toolbar-group toolbar-group--inline gap-[8px]">
        <span class="tag tag-accent">Segment selected</span>
        <button
          class="icon-btn flex-row gap-1.25 px-3.5 py-1 min-w-[unset]"
          onclick={() => void app.copySelectedMeasureToClipboard()}
          title="Copy segment"
          aria-label="Copy segment"
        >
          <Copy size={13} strokeWidth={2} />
          <span class="font-[Inter,ui-sans-serif,system-ui,sans-serif] text-[12px] font-bold tracking-[0] opacity-90">Copy</span>
        </button>
        <button
          class="icon-btn flex-row gap-1.25 px-3.5 py-1 min-w-[unset]"
          onclick={() => void app.pasteMeasureFromClipboard()}
          title="Paste segment into selection"
          aria-label="Paste segment"
        >
          <ClipboardPaste size={13} strokeWidth={2} />
          <span class="font-[Inter,ui-sans-serif,system-ui,sans-serif] text-[12px] font-bold tracking-[0] opacity-90">Paste</span>
        </button>
        <button
          class="icon-btn flex-row gap-1.25 px-3.5 py-1 min-w-[unset]"
          onclick={() => app.insertEmptyMeasureAfterSelected()}
          title="Insert empty segment after selection"
          aria-label="Insert empty segment"
        >
          <PlusSquare size={13} strokeWidth={2} />
          <span class="font-[Inter,ui-sans-serif,system-ui,sans-serif] text-[12px] font-bold tracking-[0] opacity-90">Insert</span>
        </button>
        <button
          class="icon-btn flex-row gap-1.25 px-3.5 py-1 min-w-[unset]"
          class:active={!!selectedMeasure?.repeatStart}
          onclick={() => app.toggleSelectedRepeat('start')}
          title="Toggle start repeat"
          aria-label="Toggle start repeat"
          aria-pressed={!!selectedMeasure?.repeatStart}
        >
          <Repeat2 size={13} strokeWidth={2} />
          <span class="font-[Inter,ui-sans-serif,system-ui,sans-serif] text-[12px] font-bold tracking-[0] opacity-90">|:</span>
        </button>
        <button
          class="icon-btn flex-row gap-1.25 px-3.5 py-1 min-w-[unset]"
          class:active={!!selectedMeasure?.repeatEnd}
          onclick={() => app.toggleSelectedRepeat('end')}
          title="Toggle end repeat"
          aria-label="Toggle end repeat"
          aria-pressed={!!selectedMeasure?.repeatEnd}
        >
          <Repeat2 size={13} strokeWidth={2} />
          <span class="font-[Inter,ui-sans-serif,system-ui,sans-serif] text-[12px] font-bold tracking-[0] opacity-90">:|</span>
        </button>
        <span class="kbd">Del</span>
        <span class="group-label">delete segment</span>
      </div>
    {:else}
      <div style="flex: 1;"></div>
    {/if}

    <!-- Settings toggle — only shown in tablet mode -->
    {#if isTablet}
      <button
        class="settings-toggle"
        class:settings-toggle--active={settingsOpen}
        onclick={() => { settingsOpen = !settingsOpen; }}
        title="{settingsOpen ? 'Hide' : 'Show'} settings"
        aria-expanded={settingsOpen}
        aria-haspopup="dialog"
      >
        <span class="inline-flex items-center gap-[7px] font-[Inter,ui-sans-serif,system-ui,sans-serif] text-[13px] font-bold tracking-[0]">
          <Settings size={15} strokeWidth={1.8} />
          Settings
        </span>
      </button>

      <!-- Tablet settings popover -->
      {#if settingsOpen}
        <div
          class="settings-popover"
          role="dialog"
          aria-label="Sheet settings"
        >
          <div class="flex items-center gap-3 flex-wrap">
            {@render settingsPanel()}
          </div>
        </div>
      {/if}
    {/if}
  </div>
{:else}
  <!-- Invisible sentinel so ResizeObserver can still measure container width on mobile -->
  <div bind:this={toolbarEl} style="position:absolute;width:100%;pointer-events:none;visibility:hidden;height:0;"></div>
{/if}

<style>
  /* toolbar-row: complex backdrop + position:relative for popover */
  .toolbar-row {
    position: relative;
    z-index: 20;
    display: flex;
    align-items: flex-end;
    gap: 12px;
    padding: 9px 14px;
    min-height: 56px;
    flex-shrink: 0;
    background: var(--bg);
    backdrop-filter: blur(20px);
    -webkit-backdrop-filter: blur(20px);
    border-bottom: 1px solid var(--line);
    overflow-x: auto;
    overflow-y: visible;
    scrollbar-width: thin;
    scrollbar-color: var(--line) transparent;
  }

  .toolbar-row::-webkit-scrollbar {
    height: 4px;
  }

  .toolbar-row::-webkit-scrollbar-thumb {
    background: var(--line);
    border-radius: 2px;
  }

  .toolbar-group {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    justify-content: flex-end;
    gap: 5px;
    min-height: 46px;
    flex-shrink: 0;
  }

  .toolbar-group--button {
    justify-content: flex-end;
  }

  .toolbar-group--inline {
    flex-direction: row;
    align-items: center;
    min-height: 32px;
  }

  /* group-label: used in both toolbar markup and settingsPanel snippet */
  .group-label {
    font-size: 9.5px;
    line-height: 1;
    color: var(--ink-3);
    font-family: 'JetBrains Mono', monospace;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    white-space: nowrap;
    flex-shrink: 0;
  }

  .divider {
    width: 1px;
    height: 34px;
    align-self: flex-end;
    background: var(--line);
    flex-shrink: 0;
    margin: 0 1px;
  }

  /* icon-btn: many instances, keep as class for hover/active/transform combos */
  .icon-btn {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    min-width: 32px;
    min-height: 32px;
    padding: 3px 5px;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 8px;
    cursor: pointer;
    color: var(--ink-2);
    transition: background 130ms, border-color 130ms, color 130ms, box-shadow 130ms, transform 80ms;
    flex-shrink: 0;
    gap: 2px;
  }

  .icon-btn:hover {
    background: color-mix(in oklch, var(--surface-2) 54%, white);
    border-color: color-mix(in oklch, var(--muted) 55%, var(--line));
    transform: translateY(-1px);
    box-shadow: 0 2px 8px rgb(18 24 29 / 0.08);
  }

  .icon-btn:active {
    transform: translateY(0);
    box-shadow: none;
  }

  .icon-btn.active {
    background: var(--accent);
    border-color: color-mix(in oklch, var(--accent) 76%, black);
    color: var(--key-white);
    box-shadow: 0 3px 12px color-mix(in oklch, var(--accent) 30%, transparent);
  }

  .icon-btn.active:hover {
    background: color-mix(in oklch, var(--accent) 88%, black);
    border-color: color-mix(in oklch, var(--accent) 70%, black);
    transform: translateY(-1px);
  }

  .icon-btn.flex-row {
    flex-direction: row;
    gap: 5px;
    min-height: 32px;
    padding: 4px 14px;
  }

  .icon-btn.min-w-0 {
    min-width: 0;
  }

  /* Focus rings */
  .icon-btn:focus-visible,
  .tool-select:focus-visible,
  .tool-input:focus-visible,
  .settings-toggle:focus-visible {
    outline: 2px solid color-mix(in oklch, var(--accent) 60%, transparent);
    outline-offset: 2px;
  }

  /* Larger tap targets on touch devices */
  @media (pointer: coarse) {
    .icon-btn {
      min-width: 44px;
      min-height: 44px;
    }
  }

  .tool-select {
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 8px;
    color: var(--ink-2);
    font-family: Inter, ui-sans-serif, system-ui, sans-serif;
    font-size: 12px;
    font-weight: 600;
    height: 32px;
    padding: 0 8px;
    outline: none;
    cursor: pointer;
    transition: border-color 130ms, background 130ms;
  }

  .tool-select:focus {
    border-color: color-mix(in oklch, var(--accent) 70%, var(--line));
    background: var(--surface);
    box-shadow: 0 0 0 2px color-mix(in oklch, var(--accent) 16%, transparent);
  }

  .tool-input {
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 8px;
    color: var(--ink-2);
    font-family: 'JetBrains Mono', monospace;
    font-size: 12px;
    height: 32px;
    padding: 0 8px;
    text-align: center;
    outline: none;
    transition: border-color 130ms, background 130ms;
  }

  .tool-input:focus {
    border-color: color-mix(in oklch, var(--accent) 70%, var(--line));
    background: var(--surface);
    box-shadow: 0 0 0 2px color-mix(in oklch, var(--accent) 16%, transparent);
  }

  /* seg: segmented control with child button pseudo-class hover/active */
  .seg {
    display: inline-flex;
    align-items: center;
    padding: 3px;
    height: 32px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: color-mix(in oklch, var(--surface-2) 60%, transparent);
    gap: 2px;
  }

  .seg button {
    height: 24px;
    padding: 0 9px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--ink-3);
    font-family: Inter, ui-sans-serif, system-ui, sans-serif;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    transition: background 120ms, color 120ms;
  }

  .seg button:hover { color: var(--ink-2); }

  .seg button.active {
    background: var(--surface);
    color: var(--ink-2);
    box-shadow: 0 1px 4px rgb(18 24 29 / 0.10);
  }

  .voice-input-seg {
    display: inline-flex;
    height: 32px;
    gap: 2px;
    padding: 3px;
    border: 1px solid color-mix(in oklch, var(--accent) 28%, var(--line));
    border-radius: 8px;
    background: color-mix(in oklch, var(--accent) 5%, var(--surface));
  }

  .voice-input-seg button {
    display: inline-flex;
    height: 24px;
    align-items: center;
    gap: 5px;
    padding: 0 9px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--ink-3);
    cursor: pointer;
    font: 650 11px/1 Inter, ui-sans-serif, system-ui, sans-serif;
  }

  .voice-input-seg button span {
    font: 750 9px/1 "JetBrains Mono", ui-monospace, monospace;
  }

  .voice-input-seg button.active {
    background: var(--accent);
    color: white;
    box-shadow: 0 2px 7px color-mix(in oklch, var(--accent) 22%, transparent);
  }

  /* settings-toggle: hover background uses color-mix */
  .settings-toggle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 32px;
    background: var(--surface);
    border: 1px solid var(--line);
    cursor: pointer;
    color: var(--ink-2);
    padding: 0 10px;
    border-radius: 8px;
    flex-shrink: 0;
    transition: background 120ms, border-color 120ms, opacity 120ms, color 120ms, box-shadow 120ms;
  }

  .settings-toggle--active {
    color: var(--accent);
  }

  .settings-toggle:hover {
    background: color-mix(in oklch, var(--surface-2) 54%, white);
    border-color: color-mix(in oklch, var(--muted) 55%, var(--line));
    box-shadow: 0 2px 8px rgb(18 24 29 / 0.08);
    opacity: 1;
  }

  /* kbd: border-bottom-width variation not expressible cleanly in Tailwind */
  .kbd {
    font-size: 11px;
    font-family: 'JetBrains Mono', monospace;
    background: var(--surface-2);
    border: 1px solid var(--line);
    border-bottom-width: 2px;
    padding: 2px 8px;
    border-radius: 5px;
    color: var(--ink);
  }

  /* settings-popover: animation + absolute positioning */
  .settings-popover {
    position: absolute;
    top: calc(100% + 4px);
    right: 14px;
    z-index: 30;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 10px;
    box-shadow: 0 10px 30px rgb(18 24 29 / 0.10);
    padding: 14px;
    animation: popover-in 150ms ease both;
  }

  @keyframes popover-in {
    from { opacity: 0; transform: translateY(-6px); }
    to   { opacity: 1; transform: translateY(0); }
  }

</style>
