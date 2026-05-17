<script lang="ts">
  import { app } from '$lib/state.svelte';
  import { TIME_SIGNATURES, KEY_SIGNATURES } from '$lib/music';
  import type { Duration } from '$lib/music';

  const durations: Array<{ d: Duration; title: string }> = [
    { d: '1', title: 'Whole' },
    { d: '2', title: 'Half' },
    { d: '4', title: 'Quarter' },
    { d: '8', title: 'Eighth' },
    { d: '16', title: '16th' },
  ];

  const sheet = $derived(app.currentSheet);
  let settingsOpen = $state(true);

  function setDuration(d: Duration) {
    app.selectedDuration = d;
    app.isRest = false;
  }
</script>

{#snippet noteIcon(d: Duration)}
  {#if d === '1'}
    <svg width="16" height="10" viewBox="0 0 24 15" style="display:block">
      <ellipse cx="12" cy="9" rx="10" ry="6" transform="rotate(-12 12 9)"
        fill="none" stroke="currentColor" stroke-width="2.2"/>
    </svg>
  {:else if d === '2'}
    <svg width="12" height="20" viewBox="0 0 18 30" style="display:block">
      <ellipse cx="7" cy="24" rx="7" ry="5" transform="rotate(-15 7 24)"
        fill="none" stroke="currentColor" stroke-width="2.2"/>
      <line x1="13.5" y1="23" x2="13.5" y2="3" stroke="currentColor" stroke-width="2.2"/>
    </svg>
  {:else if d === '4'}
    <svg width="12" height="20" viewBox="0 0 18 30" style="display:block">
      <ellipse cx="7" cy="24" rx="7" ry="5" transform="rotate(-15 7 24)"
        fill="currentColor"/>
      <line x1="13.5" y1="23" x2="13.5" y2="3" stroke="currentColor" stroke-width="2.2"/>
    </svg>
  {:else if d === '8'}
    <svg width="16" height="20" viewBox="0 0 24 30" style="display:block">
      <ellipse cx="7" cy="24" rx="7" ry="5" transform="rotate(-15 7 24)"
        fill="currentColor"/>
      <line x1="13.5" y1="23" x2="13.5" y2="3" stroke="currentColor" stroke-width="2.2"/>
      <path d="M13.5 3 C18 6 23 11 18 19" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
    </svg>
  {:else}
    <svg width="16" height="20" viewBox="0 0 24 30" style="display:block">
      <ellipse cx="7" cy="24" rx="7" ry="5" transform="rotate(-15 7 24)"
        fill="currentColor"/>
      <line x1="13.5" y1="23" x2="13.5" y2="3" stroke="currentColor" stroke-width="2.2"/>
      <path d="M13.5 3 C18 6 23 11 18 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
      <path d="M13.5 9 C18 12 23 17 18 22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
    </svg>
  {/if}
{/snippet}

<div class="toolbar-row">
  <!-- Duration group -->
  <div class="tool-group">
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
        class="icon-btn dot-btn"
        class:active={app.isDotted}
        onclick={() => { app.isDotted = !app.isDotted; }}
        title="Dotted note"
        aria-label="Toggle dotted"
        aria-pressed={app.isDotted}
      >
        <span style="font-size: 15px; font-weight: 700; line-height: 1;">·</span>
      </button>
    </div>
  </div>

  <div class="divider"></div>

  <!-- Rest -->
  <div class="tool-group">
    <button
      class="icon-btn rest-btn"
      class:active={app.isRest}
      onclick={() => { app.isRest = !app.isRest; }}
      title="Rest mode"
      aria-label="Toggle rest"
      aria-pressed={app.isRest}
    >
      <span style="font-size: 17px; line-height: 1;">𝄺</span>
      <span class="btn-sublabel">rest</span>
    </button>
  </div>

  {#if settingsOpen}
    <div class="divider"></div>

    <!-- Time -->
    <div class="tool-group">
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
    <div class="tool-group">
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

    <!-- Tempo -->
    <div class="tool-group">
      <span class="group-label">♩= bpm</span>
      <input
        class="tool-input"
        type="number" min="20" max="300"
        style="width: 60px;"
        value={sheet?.tempo ?? 120}
        oninput={(e) => app.setTempo(parseInt((e.currentTarget as HTMLInputElement).value))}
        onkeydown={(e) => {
          if (e.key === 'ArrowUp') app.setTempo((sheet?.tempo ?? 120) + 5);
          if (e.key === 'ArrowDown') app.setTempo((sheet?.tempo ?? 120) - 5);
        }}
      />
    </div>

    <div class="divider"></div>

    <!-- Add staff -->
    <div class="tool-group">
      <span class="group-label">Add</span>
      <button
        class="icon-btn clef-btn"
        onclick={() => app.addStaff('treble')}
        title="Add treble staff"
      >
        <span style="font-size: 20px; line-height: 1; font-family: serif;">𝄞</span>
      </button>
      <button
        class="icon-btn clef-btn"
        onclick={() => app.addStaff('bass')}
        title="Add bass staff"
      >
        <span style="font-size: 17px; line-height: 1; font-family: serif;">𝄢</span>
      </button>
    </div>
  {/if}

  {#if app.selectedNoteId}
    <div class="del-hint">
      <span class="kbd">Del</span>
      <span class="group-label">delete note</span>
    </div>
  {:else}
    <div style="flex: 1;"></div>
  {/if}

  <!-- Settings toggle -->
  <button
    class="settings-toggle"
    onclick={() => { settingsOpen = !settingsOpen; }}
    title="{settingsOpen ? 'Hide' : 'Show'} settings"
    aria-expanded={settingsOpen}
  >
    <span style="font-size: 11px; font-family: 'JetBrains Mono', monospace; letter-spacing: 0.04em; opacity: 0.65;">
      {settingsOpen ? '▴' : '▾'} settings
    </span>
  </button>
</div>

<style>
  .toolbar-row {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 6px 14px;
    flex-wrap: wrap;
    min-height: 46px;
    flex-shrink: 0;
    background: oklch(95.8% 0.014 83 / 0.78);
    backdrop-filter: blur(20px);
    -webkit-backdrop-filter: blur(20px);
    border-bottom: 1px solid oklch(80% 0.018 83 / 0.55);
  }

  .tool-group {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .group-label {
    font-size: 10px;
    color: var(--muted);
    font-family: 'JetBrains Mono', monospace;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    white-space: nowrap;
    flex-shrink: 0;
  }

  .divider {
    width: 1px;
    height: 30px;
    background: oklch(70% 0.020 70 / 0.35);
    flex-shrink: 0;
    margin: 0 3px;
  }

  .icon-btn {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    min-width: 34px;
    min-height: 34px;
    padding: 3px 5px;
    background: oklch(97% 0.010 83 / 0.55);
    border: 1px solid oklch(78% 0.018 83 / 0.65);
    border-radius: 10px;
    cursor: pointer;
    color: var(--ink);
    transition: background 130ms, border-color 130ms, color 130ms, box-shadow 130ms, transform 80ms;
    flex-shrink: 0;
    gap: 2px;
  }

  .icon-btn:hover {
    background: oklch(93% 0.018 83 / 0.85);
    border-color: oklch(65% 0.030 70 / 0.6);
    transform: translateY(-1px);
    box-shadow: 0 2px 8px oklch(50% 0.020 70 / 0.12);
  }

  .icon-btn:active {
    transform: translateY(0);
    box-shadow: none;
  }

  .icon-btn.active {
    background: var(--accent);
    border-color: oklch(38% 0.160 29 / 0.9);
    color: var(--key-white);
    box-shadow: 0 3px 12px oklch(44.2% 0.158 29.4 / 0.4);
  }

  .icon-btn.active:hover {
    background: oklch(40% 0.160 29);
    border-color: oklch(34% 0.160 29);
    transform: translateY(-1px);
  }

  .dot-btn {
    min-width: 30px;
  }

  .rest-btn {
    flex-direction: row;
    gap: 5px;
    padding: 4px 12px;
    min-width: unset;
  }

  .btn-sublabel {
    font-size: 10px;
    font-family: 'JetBrains Mono', monospace;
    letter-spacing: 0.04em;
    opacity: 0.75;
  }

  .clef-btn {
    min-width: 34px;
  }

  .tool-select {
    background: oklch(97% 0.010 83 / 0.55);
    border: 1px solid oklch(78% 0.018 83 / 0.65);
    border-radius: 8px;
    color: var(--ink);
    font-family: 'Crimson Pro', serif;
    font-size: 13px;
    height: 32px;
    padding: 0 8px;
    outline: none;
    cursor: pointer;
    transition: border-color 130ms, background 130ms;
  }

  .tool-select:focus {
    border-color: oklch(44.2% 0.158 29.4 / 0.7);
    background: oklch(97% 0.010 83 / 0.9);
    box-shadow: 0 0 0 2px oklch(44.2% 0.158 29.4 / 0.15);
  }

  .tool-input {
    background: oklch(97% 0.010 83 / 0.55);
    border: 1px solid oklch(78% 0.018 83 / 0.65);
    border-radius: 8px;
    color: var(--ink);
    font-family: 'JetBrains Mono', monospace;
    font-size: 12px;
    height: 32px;
    padding: 0 8px;
    text-align: center;
    outline: none;
    transition: border-color 130ms, background 130ms;
  }

  .tool-input:focus {
    border-color: oklch(44.2% 0.158 29.4 / 0.7);
    background: oklch(97% 0.010 83 / 0.9);
    box-shadow: 0 0 0 2px oklch(44.2% 0.158 29.4 / 0.15);
  }

  .settings-toggle {
    background: none;
    border: none;
    cursor: pointer;
    color: var(--muted);
    padding: 4px 8px;
    border-radius: 6px;
    flex-shrink: 0;
    transition: background 120ms, opacity 120ms;
  }
  .settings-toggle:hover {
    background: oklch(90% 0.015 83 / 0.5);
    opacity: 1;
  }

  .del-hint {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .kbd {
    font-size: 11px;
    font-family: 'JetBrains Mono', monospace;
    background: oklch(90% 0.018 83 / 0.7);
    border: 1px solid oklch(75% 0.020 70 / 0.6);
    border-bottom-width: 2px;
    padding: 2px 8px;
    border-radius: 5px;
    color: var(--ink);
  }

  @media (max-width: 700px) {
    .toolbar-row {
      padding: 8px 10px;
      gap: 6px;
      row-gap: 8px;
    }
    .icon-btn {
      min-width: 38px;
      min-height: 38px;
    }
    .group-label {
      display: none;
    }
    .divider {
      margin: 0 1px;
    }
  }
</style>
