<script lang="ts">
  import type { Duration } from '$lib/music';

  interface Props {
    kind: Duration | 'rest' | 'tie' | 'triplet' | 'dot';
    size?: number;
  }

  let { kind, size = 20 }: Props = $props();

  const filled = $derived(kind === '4' || kind === '8' || kind === '16');
  const stem = $derived(kind === '2' || kind === '4' || kind === '8' || kind === '16');
</script>

<svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" class="note-icon">
  {#if kind === 'rest'}
    <path d="M10 3.5 L14.5 8.5 L11 12.5 L14.5 16.5 C11.5 15.5 10 17 12.5 20.5 C8 18 8.6 14.2 11.2 14.6 L8.6 11.6 L12 8 Z" fill="currentColor" />
  {:else if kind === 'tie'}
    <path d="M3 10 C7 17, 17 17, 21 10 C17 14.5, 7 14.5, 3 10 Z" fill="currentColor" />
  {:else if kind === 'triplet'}
    <text x="12" y="16.5" text-anchor="middle" font-size="13" font-weight="700" font-style="italic" fill="currentColor" font-family="Georgia, serif">3</text>
    <path d="M3 9 V5.5 H9 M15 5.5 H21 V9" fill="none" stroke="currentColor" stroke-width="1.4" />
  {:else if kind === 'dot'}
    <ellipse cx="8.5" cy="16" rx="4.4" ry="3.2" transform="rotate(-20 8.5 16)" fill="currentColor" opacity="0.35" />
    <circle cx="17" cy="15" r="2.4" fill="currentColor" />
  {:else}
    <ellipse
      cx={kind === '1' ? 12 : 9.5}
      cy="17"
      rx={kind === '1' ? 5.4 : 4.4}
      ry="3.3"
      transform={`rotate(-20 ${kind === '1' ? 12 : 9.5} 17)`}
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      stroke-width={filled ? 0 : 1.7}
    />
    {#if stem}
      <line x1="13.4" y1="16" x2="13.4" y2="3" stroke="currentColor" stroke-width="1.6" />
    {/if}
    {#if kind === '8' || kind === '16'}
      <path d="M13.4 3 C14 6.5, 19 7, 17.6 12 C17.5 8.8, 15.5 8.2, 13.4 7.6 Z" fill="currentColor" />
    {/if}
    {#if kind === '16'}
      <path d="M13.4 7.2 C14 10.5, 19 11, 17.6 16 C17.5 12.8, 15.5 12.2, 13.4 11.6 Z" fill="currentColor" />
    {/if}
  {/if}
</svg>

<style>
  .note-icon {
    display: block;
    flex: none;
  }
</style>
