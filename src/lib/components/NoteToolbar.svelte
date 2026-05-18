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
        <span class="dot-mark">·</span>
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
      <span class="rest-mark">𝄺</span>
      <span class="btn-sublabel">Rest</span>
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
      <span class="group-label">Tempo</span>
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
      <span class="group-label">Add staff</span>
      <div class="flex items-center gap-1">
      <button
        class="icon-btn clef-btn wide"
        onclick={() => app.addStaff('treble')}
        title="Add treble staff"
      >
        <span class="clef-mark">𝄞</span>
        <span class="clef-label">Treble</span>
      </button>
      <button
        class="icon-btn clef-btn wide"
        onclick={() => app.addStaff('bass')}
        title="Add bass staff"
      >
        <span class="clef-mark bass">𝄢</span>
        <span class="clef-label">Bass</span>
      </button>
      </div>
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
    <span class="settings-label">
      <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.7"/>
        <path d="M19.4 15a7.7 7.7 0 00.1-1l2-1.5-2-3.5-2.4 1a7.4 7.4 0 00-1.8-1L15 6.4h-4L10.7 9a7.4 7.4 0 00-1.8 1l-2.4-1-2 3.5 2 1.5a7.7 7.7 0 00.1 2l-2 1.5 2 3.5 2.4-1a7.4 7.4 0 001.8 1l.3 2.6h4l.3-2.6a7.4 7.4 0 001.8-1l2.4 1 2-3.5-2.2-1.5z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>
      </svg>
      Settings
    </span>
  </button>
</div>

<style>
  .toolbar-row {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 9px 14px;
    flex-wrap: wrap;
    min-height: 56px;
    flex-shrink: 0;
    background: var(--bg);
    backdrop-filter: blur(20px);
    -webkit-backdrop-filter: blur(20px);
    border-bottom: 1px solid var(--line);
  }

  .tool-group {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 5px;
  }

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

  .dot-btn {
    min-width: 30px;
  }

  .rest-btn {
    flex-direction: row;
    gap: 5px;
    padding: 4px 14px;
    min-width: unset;
  }

  .dot-mark {
    font-size: 15px;
    font-weight: 700;
    line-height: 1;
  }

  .rest-mark,
  .clef-mark {
    font-family: Georgia, serif;
    font-size: 18px;
    line-height: 1;
  }

  .clef-mark {
    font-size: 21px;
  }

  .clef-mark.bass {
    font-size: 18px;
  }

  .btn-sublabel {
    font-family: Inter, ui-sans-serif, system-ui, sans-serif;
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0;
    opacity: 0.9;
  }

  .clef-btn {
    min-width: 34px;
  }

  .clef-btn.wide {
    flex-direction: row;
    min-width: 0;
    padding: 4px 14px;
  }

  .clef-label {
    font-family: Inter, ui-sans-serif, system-ui, sans-serif;
    font-size: 12px;
    font-weight: 700;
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

  .settings-toggle {
    background: none;
    border: none;
    cursor: pointer;
    color: var(--ink-2);
    padding: 6px 10px;
    border-radius: 6px;
    flex-shrink: 0;
    transition: background 120ms, opacity 120ms;
  }

  .settings-label {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-family: Inter, ui-sans-serif, system-ui, sans-serif;
    font-size: 13px;
    font-weight: 700;
    letter-spacing: 0;
  }
  .settings-toggle:hover {
    background: color-mix(in oklch, var(--surface-2) 55%, transparent);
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
    background: var(--surface-2);
    border: 1px solid var(--line);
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
    .clef-label,
    .settings-label {
      font-size: 0;
      gap: 0;
    }
    .settings-label svg {
      width: 16px;
      height: 16px;
    }
    .divider {
      margin: 0 1px;
    }
  }
</style>
