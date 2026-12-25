<script lang="ts">
  import { HINT_HIGHEST_STEP, HINT_LOWEST_STEP, type KeyHint } from '$lib/key-hint';

  interface Props {
    hint: KeyHint;
    width: number;
    height: number;
    /** Light lines and notehead, for black keys. */
    inverted?: boolean;
  }

  let { hint, width, height, inverted = false }: Props = $props();

  // Every key uses the same vertical scale, so neighbouring hints read as a staircase.
  const halfGap = $derived(height / (HINT_HIGHEST_STEP - HINT_LOWEST_STEP + 2));
  const gap = $derived(halfGap * 2);
  const y = (step: number) => (HINT_HIGHEST_STEP - step + 1) * halfGap;
  const rx = $derived(gap * 0.62);
  const ry = $derived(gap * 0.46);
  const accidentalWidth = $derived(hint.accidental ? gap * 1.3 : 0);
  const cx = $derived(width / 2 + accidentalWidth / 2);
  const ledgerHalf = $derived(Math.min(width / 2 - 0.5, rx + gap * 0.45));
</script>

<svg class={['hv-staff-hint', { inverted }]} {width} {height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
  {#each [0, 2, 4, 6, 8] as step (step)}
    <line class="line" x1="0.5" x2={width - 0.5} y1={y(step)} y2={y(step)} />
  {/each}
  {#each hint.ledgers as step (step)}
    <line class="ledger" x1={cx - ledgerHalf} x2={cx + ledgerHalf} y1={y(step)} y2={y(step)} />
  {/each}
  {#if hint.accidental}
    <text class="accidental" x={cx - rx - 0.6} y={y(hint.step)} font-size={gap * 2.3}>{hint.accidental}</text>
  {/if}
  <ellipse class="head" {cx} cy={y(hint.step)} {rx} {ry} transform={`rotate(-20 ${cx} ${y(hint.step)})`} />
</svg>

<style>
  .hv-staff-hint {
    display: block;
    overflow: visible;
    pointer-events: none;
  }

  .line {
    stroke: oklch(58% 0.015 83);
    stroke-width: 0.7;
  }

  .ledger {
    stroke: oklch(35% 0.02 83);
    stroke-width: 0.9;
  }

  .head,
  .accidental {
    fill: oklch(28% 0.02 83);
  }

  .accidental {
    dominant-baseline: central;
    text-anchor: end;
    font-family: 'Bravura Text', 'Noto Music', serif;
  }

  .inverted .line {
    stroke: oklch(100% 0 0 / 0.45);
  }

  .inverted .ledger {
    stroke: oklch(100% 0 0 / 0.75);
  }

  .inverted .head,
  .inverted .accidental {
    fill: oklch(100% 0 0 / 0.92);
  }
</style>
