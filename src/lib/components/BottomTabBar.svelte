<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { TIME_SIGNATURES, KEY_SIGNATURES } from '$lib/music';
  import type { Duration } from '$lib/music';
  import FileMusic from '@lucide/svelte/icons/file-music';
  import Music from '@lucide/svelte/icons/music';
  import Settings from '@lucide/svelte/icons/settings';
  import Circle from '@lucide/svelte/icons/circle';
  import Play from '@lucide/svelte/icons/play';
  import Square from '@lucide/svelte/icons/square';
  import Replace from '@lucide/svelte/icons/replace';
  import Combine from '@lucide/svelte/icons/combine';
  import Copy from '@lucide/svelte/icons/copy';
  import ClipboardPaste from '@lucide/svelte/icons/clipboard-paste';
  import { togglePlayback } from '$lib/playback';

  // Which bottom-sheet is currently open: null | 'notes' | 'settings'
  let openSheet = $state<null | 'notes' | 'settings'>(null);
  let tempoInput = $state('120');
  let editingTempo = $state(false);

  const durations: Array<{ d: Duration; label: string }> = [
    { d: '1', label: 'Whole' },
    { d: '2', label: 'Half' },
    { d: '4', label: 'Quarter' },
    { d: '8', label: 'Eighth' },
    { d: '16', label: '16th' },
  ];

  const sheet = $derived(app.currentSheet);

  function openPanel(name: 'notes' | 'settings') {
    openSheet = openSheet === name ? null : name;
  }

  function closePanel() {
    openSheet = null;
  }

  function setDuration(d: Duration) {
    app.setSelectedDuration(d);
  }

  $effect(() => {
    if (!editingTempo) tempoInput = String(sheet?.tempo ?? 120);
  });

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

  // Close on Escape
  $effect(() => {
    if (!openSheet) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') closePanel();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });
</script>

{#snippet noteIcon(d: Duration)}
  {#if d === '1'}
    <svg width="14" height="9" viewBox="0 0 24 15" style="display:block">
      <ellipse cx="12" cy="9" rx="10.5" ry="4.8" transform="rotate(-20 12 9)"
        fill="none" stroke="currentColor" stroke-width="2.2"/>
    </svg>
  {:else if d === '2'}
    <svg width="10" height="18" viewBox="0 0 18 30" style="display:block">
      <ellipse cx="7" cy="24" rx="7.2" ry="3.9" transform="rotate(-20 7 24)"
        fill="none" stroke="currentColor" stroke-width="2.2"/>
      <line x1="13.4" y1="24" x2="13.4" y2="3" stroke="currentColor" stroke-width="2.2"/>
    </svg>
  {:else if d === '4'}
    <svg width="10" height="18" viewBox="0 0 18 30" style="display:block">
      <ellipse cx="7" cy="24" rx="7.2" ry="3.9" transform="rotate(-20 7 24)"
        fill="currentColor"/>
      <line x1="13.4" y1="24" x2="13.4" y2="3" stroke="currentColor" stroke-width="2.2"/>
    </svg>
  {:else if d === '8'}
    <svg width="14" height="18" viewBox="0 0 24 30" style="display:block">
      <ellipse cx="7" cy="24" rx="7.2" ry="3.9" transform="rotate(-20 7 24)"
        fill="currentColor"/>
      <line x1="13.4" y1="24" x2="13.4" y2="3" stroke="currentColor" stroke-width="2.2"/>
      <path d="M13.4 3 C18 6 23 11 18 19" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
    </svg>
  {:else}
    <svg width="14" height="18" viewBox="0 0 24 30" style="display:block">
      <ellipse cx="7" cy="24" rx="7.2" ry="3.9" transform="rotate(-20 7 24)"
        fill="currentColor"/>
      <line x1="13.4" y1="24" x2="13.4" y2="3" stroke="currentColor" stroke-width="2.2"/>
      <path d="M13.4 3 C18 6 23 11 18 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
      <path d="M13.4 9 C18 12 23 17 18 22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
    </svg>
  {/if}
{/snippet}

<!-- Bottom sheet backdrop -->
{#if openSheet}
  <div
    class="fixed inset-0 z-33 bg-black/30 animate-[btb-backdrop-in_150ms_ease_both]"
    role="presentation"
    onclick={closePanel}
  ></div>
{/if}

<!-- Notes bottom sheet -->
{#if openSheet === 'notes'}
  <div
    class="btb-sheet"
    role="dialog"
    aria-label="Note duration controls"
  >
    <div class="w-9 h-1 rounded-sm bg-(--line) mx-auto mb-3.5"></div>
    <div class="font-[Inter,ui-sans-serif,system-ui,sans-serif] text-sm font-bold text-(--ink) mb-3.5">Note Input</div>

    <div class="mb-1">
      <div class="flex gap-2 items-center flex-wrap">
        {#each durations as { d, label }}
          {@const active = app.selectedDuration === d && !app.isRest}
          <button
            class="btb-note-btn"
            class:btb-note-btn--active={active}
            onclick={() => setDuration(d)}
            aria-label={label}
            aria-pressed={active}
          >
            {@render noteIcon(d)}
            <span class="font-[Inter,ui-sans-serif,system-ui,sans-serif] text-[10px] font-semibold whitespace-nowrap">{label}</span>
          </button>
        {/each}
      </div>
    </div>

    <div class="h-px bg-(--line) my-3"></div>

    <div class="flex gap-2 items-center">
      <!-- Dot -->
      <button
        class="btb-wide-btn"
        class:btb-wide-btn--active={app.isDotted}
        onclick={() => app.toggleDotted()}
        aria-pressed={app.isDotted}
        aria-label="Toggle dotted"
      >
        <span class="leading-none shrink-0" style="font-size:20px;font-weight:700;">·</span>
        <span class="font-[Inter,ui-sans-serif,system-ui,sans-serif] text-[13px] font-bold">Dotted</span>
      </button>

      <!-- Rest -->
      <button
        class="btb-wide-btn"
        class:btb-wide-btn--active={app.isRest}
        onclick={() => app.addRest()}
        aria-pressed={app.isRest}
        aria-label="Add rest"
      >
        <span class="leading-none shrink-0" style="font-family:Georgia,serif;font-size:20px;">𝄺</span>
        <span class="font-[Inter,ui-sans-serif,system-ui,sans-serif] text-[13px] font-bold">Rest</span>
      </button>

      <button
        class="btb-wide-btn"
        class:btb-wide-btn--active={app.chordMode}
        onclick={() => { app.chordMode = !app.chordMode; }}
        aria-pressed={app.chordMode}
        aria-label="Toggle chord mode"
        aria-keyshortcuts="C"
      >
        <Combine size={16} strokeWidth={2} />
        <span class="font-[Inter,ui-sans-serif,system-ui,sans-serif] text-[13px] font-bold">Chord</span>
      </button>
    </div>

    {#if app.selectedNoteId}
      <div class="h-px bg-(--line) my-3"></div>

      <button
        class="btb-wide-btn"
        class:btb-wide-btn--active={app.replaceMode}
        onclick={() => { app.replaceMode = !app.replaceMode; }}
        aria-pressed={app.replaceMode}
        aria-label="Toggle replace selected note"
        aria-keyshortcuts="X"
      >
        <Replace size={16} strokeWidth={2} />
        <span class="font-[Inter,ui-sans-serif,system-ui,sans-serif] text-[13px] font-bold">Replace selected (X)</span>
      </button>
    {:else if app.selectedMeasureExplicit && app.selectedMeasureId}
      <div class="h-px bg-(--line) my-3"></div>

      <div class="inline-flex items-center gap-2 min-h-8 px-3 rounded-full border border-[color-mix(in_oklch,_var(--accent)_28%,_var(--line))] bg-[color-mix(in_oklch,_var(--accent)_9%,_var(--surface))] text-[var(--accent)] font-[JetBrains_Mono,ui-monospace,monospace] text-[10px] uppercase tracking-[0.06em]">
        Segment selected
      </div>
      <button
        class="btb-wide-btn"
        onclick={() => void app.copySelectedMeasureToClipboard()}
        aria-label="Copy segment"
      >
        <Copy size={16} strokeWidth={2} />
        <span class="font-[Inter,ui-sans-serif,system-ui,sans-serif] text-[13px] font-bold">Copy segment</span>
      </button>
      <button
        class="btb-wide-btn"
        onclick={() => void app.pasteMeasureFromClipboard()}
        aria-label="Paste segment"
      >
        <ClipboardPaste size={16} strokeWidth={2} />
        <span class="font-[Inter,ui-sans-serif,system-ui,sans-serif] text-[13px] font-bold">Paste segment</span>
      </button>
    {/if}
  </div>
{/if}

<!-- Settings bottom sheet -->
{#if openSheet === 'settings'}
  <div
    class="btb-sheet"
    role="dialog"
    aria-label="Sheet settings"
  >
    <div class="w-9 h-1 rounded-sm bg-(--line) mx-auto mb-3.5"></div>
    <div class="font-[Inter,ui-sans-serif,system-ui,sans-serif] text-sm font-bold text-(--ink) mb-3.5">Sheet Settings</div>

    <div class="grid grid-cols-3 gap-3 mb-1">
      <div class="flex flex-col gap-1.25">
        <label class="btb-field-label" for="btb-time">Time</label>
        <select
          id="btb-time"
          class="btb-select"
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

      <div class="flex flex-col gap-1.25">
        <label class="btb-field-label" for="btb-key">Key</label>
        <select
          id="btb-key"
          class="btb-select"
          value={sheet?.keySignature ?? 0}
          onchange={(e) => app.setKeySignature(Number((e.currentTarget as HTMLSelectElement).value))}
        >
          {#each KEY_SIGNATURES as ks}
            <option value={ks.value}>{ks.label}</option>
          {/each}
        </select>
      </div>

      <div class="flex flex-col gap-1.25">
        <label class="btb-field-label" for="btb-tempo">Tempo</label>
        <input
          id="btb-tempo"
          class="btb-select text-center font-['JetBrains_Mono',monospace]"
          type="number" min="20" max="300"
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
    </div>

    <div class="h-px bg-(--line) my-3"></div>

    <div class="mb-1">
      <div class="btb-field-label mb-2">Playback</div>
      <div class="grid gap-2">
        <div class="btb-seg" role="group" aria-label="Playback scope">
          <button class:active={app.playbackMode === 'active'} onclick={() => { app.playbackMode = 'active'; }}>One</button>
          <button class:active={app.playbackMode === 'linked'} onclick={() => { app.playbackMode = 'linked'; }}>Linked</button>
          <button class:active={app.playbackMode === 'selected'} onclick={() => { app.playbackMode = 'selected'; }}>Selected</button>
          <button class:active={app.playbackMode === 'all'} onclick={() => { app.playbackMode = 'all'; }}>All</button>
        </div>
        <div class="btb-seg" role="group" aria-label="Playback voice">
          <button class:active={app.playbackVoiceMode === 'all'} onclick={() => { app.playbackVoiceMode = 'all'; }}>Both</button>
          <button class:active={app.playbackVoiceMode === 1} onclick={() => { app.playbackVoiceMode = 1; }}>V1</button>
          <button class:active={app.playbackVoiceMode === 2} onclick={() => { app.playbackVoiceMode = 2; }}>V2</button>
        </div>
      </div>
    </div>

    <div class="h-px bg-(--line) my-3"></div>

    <div class="mb-1">
      <div class="btb-field-label mb-2">Add Staff</div>
      <div class="flex gap-2 items-center">
        <button
          class="btb-wide-btn"
          onclick={() => { app.addStaff('treble'); closePanel(); }}
        >
          <span class="leading-none shrink-0" style="font-family:Georgia,serif;font-size:22px;">𝄞</span>
          <span class="font-[Inter,ui-sans-serif,system-ui,sans-serif] text-[13px] font-bold">Treble</span>
        </button>
        <button
          class="btb-wide-btn"
          onclick={() => { app.addStaff('bass'); closePanel(); }}
        >
          <span class="leading-none shrink-0" style="font-family:Georgia,serif;font-size:20px;">𝄢</span>
          <span class="font-[Inter,ui-sans-serif,system-ui,sans-serif] text-[13px] font-bold">Bass</span>
        </button>
      </div>
    </div>
  </div>
{/if}

<!-- The tab bar itself -->
<nav class="btb" aria-label="Mobile navigation">
  <!-- 1. Sheets -->
  <button
    class="btb__tab"
    class:btb__tab--active={app.sidebarOpen}
    onclick={() => { app.sidebarOpen = !app.sidebarOpen; closePanel(); }}
    aria-label="Sheets"
    aria-pressed={app.sidebarOpen}
  >
    {#if app.sidebarOpen}
      <span class="btb__dot"></span>
    {/if}
    <FileMusic size={16} strokeWidth={1.8} class="btb__icon" />
    <span class="btb__label">Sheets</span>
  </button>

  <!-- 2. Notes -->
  <button
    class="btb__tab"
    class:btb__tab--active={openSheet === 'notes'}
    onclick={() => openPanel('notes')}
    aria-label="Notes"
    aria-expanded={openSheet === 'notes'}
    aria-haspopup="dialog"
  >
    {#if openSheet === 'notes'}
      <span class="btb__dot"></span>
    {/if}
    <Music size={16} strokeWidth={1.8} class="btb__icon" />
    <span class="btb__label">Notes</span>
  </button>

  <!-- 3. Settings -->
  <button
    class="btb__tab"
    class:btb__tab--active={openSheet === 'settings'}
    onclick={() => openPanel('settings')}
    aria-label="Settings"
    aria-expanded={openSheet === 'settings'}
    aria-haspopup="dialog"
  >
    {#if openSheet === 'settings'}
      <span class="btb__dot"></span>
    {/if}
    <Settings size={16} strokeWidth={1.8} class="btb__icon" />
    <span class="btb__label">Settings</span>
  </button>

  <!-- 4. Record -->
  <button
    class="btb__tab"
    class:btb__tab--active={app.recordMode}
    onclick={() => { app.setRecordMode(!app.recordMode); }}
    aria-label="Record mode"
    aria-pressed={app.recordMode}
  >
    {#if app.recordMode}
      <span class="btb__dot btb__dot--rec"></span>
    {/if}
    <Circle
      size={16}
      strokeWidth={1.8}
      fill={app.recordMode ? '#ef4444' : 'none'}
      color={app.recordMode ? '#ef4444' : 'currentColor'}
      class="btb__icon"
    />
    <span class="btb__label">Record</span>
  </button>

  <!-- 5. Play -->
  <button
    class="btb__tab"
    class:btb__tab--active={app.isPlaying}
    onclick={togglePlayback}
    aria-label={app.isPlaying ? 'Stop' : 'Play'}
    aria-pressed={app.isPlaying}
  >
    {#if app.isPlaying}
      <span class="btb__dot"></span>
      <Square size={15} strokeWidth={1.8} fill="currentColor" class="btb__icon" />
    {:else}
      <Play size={16} strokeWidth={1.8} fill="currentColor" class="btb__icon" />
    {/if}
    <span class="btb__label">{app.isPlaying ? 'Stop' : 'Play'}</span>
  </button>
</nav>

<style>
  /* Tab bar — load-bearing show/hide media query */
  .btb {
    display: none;
    position: fixed;
    bottom: 0;
    left: 0;
    right: 0;
    z-index: 35;
    height: calc(60px + env(safe-area-inset-bottom));
    padding-bottom: env(safe-area-inset-bottom);
    background: color-mix(in oklch, var(--bg) 96%, transparent);
    backdrop-filter: blur(20px);
    -webkit-backdrop-filter: blur(20px);
    border-top: 1px solid var(--line);
    box-sizing: border-box;
    justify-content: stretch;
    align-items: stretch;
  }

  @media (max-width: 699px) {
    .btb {
      display: flex;
    }
  }

  /* Tab button: -webkit-tap-highlight-color not in Tailwind; active/focus-visible with color-mix */
  .btb__tab {
    position: relative;
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    background: none;
    border: none;
    cursor: pointer;
    color: var(--ink-3);
    padding: 0;
    transition: color 120ms;
    min-width: 44px;
    -webkit-tap-highlight-color: transparent;
  }

  .btb__tab:active { opacity: 0.7; }
  .btb__tab--active { color: var(--accent); }

  .btb__tab:focus-visible {
    outline: 2px solid color-mix(in oklch, var(--accent) 60%, transparent);
    outline-offset: -2px;
  }

  :global(.btb__icon) { flex-shrink: 0; }

  .btb__label {
    font-family: Inter, ui-sans-serif, system-ui, sans-serif;
    font-size: 11px;
    font-weight: 600;
    line-height: 1;
    letter-spacing: 0.01em;
  }

  /* Accent dot: transform-based centering */
  .btb__dot {
    position: absolute;
    top: 7px;
    left: 50%;
    transform: translateX(-50%);
    width: 4px;
    height: 4px;
    border-radius: 50%;
    background: var(--accent);
  }

  .btb__dot--rec { background: #ef4444; }

  /* Bottom sheet: animation + env() safe-area bottom */
  .btb-sheet {
    position: fixed;
    left: 0;
    right: 0;
    bottom: calc(60px + env(safe-area-inset-bottom));
    z-index: 34;
    background: var(--surface);
    border-top-left-radius: 16px;
    border-top-right-radius: 16px;
    border: 1px solid var(--line);
    border-bottom: none;
    padding: 12px 16px 20px;
    max-height: 60vh;
    overflow-y: auto;
    box-shadow: 0 -4px 24px rgb(18 24 29 / 0.12);
    animation: btb-sheet-in 200ms ease both;
  }

  /* Note/wide button active states with color-mix */
  .btb-note-btn {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-width: 56px;
    height: 60px;
    padding: 6px 8px;
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 10px;
    cursor: pointer;
    color: var(--ink-2);
    transition: background 120ms, border-color 120ms, color 120ms, transform 80ms;
    flex-shrink: 0;
  }

  .btb-note-btn:active { transform: scale(0.95); }

  .btb-note-btn--active {
    background: var(--accent);
    border-color: color-mix(in oklch, var(--accent) 76%, black);
    color: var(--key-white);
    box-shadow: 0 3px 10px color-mix(in oklch, var(--accent) 28%, transparent);
  }

  .btb-wide-btn {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 10px 14px;
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 10px;
    cursor: pointer;
    color: var(--ink-2);
    transition: background 120ms, border-color 120ms, color 120ms;
  }

  .btb-wide-btn--active {
    background: var(--accent);
    border-color: color-mix(in oklch, var(--accent) 76%, black);
    color: var(--key-white);
    box-shadow: 0 3px 10px color-mix(in oklch, var(--accent) 28%, transparent);
  }

  .btb-seg {
    display: inline-flex;
    align-items: center;
    padding: 2px;
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 10px;
  }

  .btb-seg button {
    flex: 1;
    height: 34px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--ink-3);
    cursor: pointer;
    font: 700 12px/1 Inter, ui-sans-serif, system-ui, sans-serif;
  }

  .btb-seg button.active {
    background: var(--accent);
    color: var(--key-white);
  }

  /* Select/input with focus color-mix */
  .btb-select {
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 8px;
    color: var(--ink-2);
    font-family: Inter, ui-sans-serif, system-ui, sans-serif;
    font-size: 13px;
    font-weight: 600;
    height: 38px;
    padding: 0 8px;
    outline: none;
    width: 100%;
    cursor: pointer;
    transition: border-color 130ms;
    box-sizing: border-box;
  }

  .btb-select:focus {
    border-color: color-mix(in oklch, var(--accent) 70%, var(--line));
    box-shadow: 0 0 0 2px color-mix(in oklch, var(--accent) 16%, transparent);
  }

  .btb-select:focus-visible {
    outline: 2px solid color-mix(in oklch, var(--accent) 60%, transparent);
    outline-offset: 2px;
  }

  /* Shared field label style */
  .btb-field-label {
    font-size: 9.5px;
    line-height: 1;
    color: var(--ink-3);
    font-family: 'JetBrains Mono', monospace;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  @keyframes btb-backdrop-in {
    from { opacity: 0; }
    to   { opacity: 1; }
  }

  @keyframes btb-sheet-in {
    from { transform: translateY(100%); opacity: 0.7; }
    to   { transform: translateY(0); opacity: 1; }
  }
</style>
