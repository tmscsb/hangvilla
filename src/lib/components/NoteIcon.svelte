<script lang="ts">
  import type { Duration, Dynamic, Mark } from '$lib/music';

  type Kind = Duration | Mark | Dynamic | 'cresc' | 'dim' | 'slur' | 'repeatStart' | 'repeatEnd' | 'doubleBar' | 'rest' | 'tie' | 'triplet' | 'dot' | 'sharp' | 'flat' | 'natural';

  interface Props {
    kind: Kind;
    size?: number;
  }

  let { kind, size = 20 }: Props = $props();

  /**
   * Engraved glyphs from the Bravura music font (SMuFL code points). `y` is the
   * baseline in the 24-unit box; `scale` sets the font size (one em = four staff spaces).
   */
  const GLYPHS: Record<Exclude<Kind, 'slur' | 'cresc' | 'dim'>, { text: string; y: number; scale: number; faint?: string }> = {
    '1': { text: '\uECA2', y: 15.5, scale: 30 }, // metNoteWhole
    '2': { text: '\uECA3', y: 19.5, scale: 22 }, // metNoteHalfUp
    '4': { text: '\uECA5', y: 19.5, scale: 22 }, // metNoteQuarterUp
    '8': { text: '\uECA7', y: 19.5, scale: 22 }, // metNote8thUp
    '16': { text: '\uECA9', y: 19.5, scale: 22 }, // metNote16thUp
    rest: { text: '\uE4E5', y: 12, scale: 22 }, // restQuarter
    dot: { text: '\uECB7', y: 19.5, scale: 22, faint: '\uECA5' }, // a faint quarter note, then metAugmentationDot
    triplet: { text: '\uE883', y: 17, scale: 24 }, // tuplet3
    tie: { text: '\uE1FD', y: 2, scale: 40 }, // textTie
    sharp: { text: '\uE262', y: 12, scale: 24 }, // accidentalSharp
    flat: { text: '\uE260', y: 15, scale: 24 }, // accidentalFlat
    fermata: { text: '\uE4C0', y: 17, scale: 26 }, // fermataAbove
    breath: { text: '\uE4CE', y: 15, scale: 34 }, // breathMarkComma
    staccato: { text: '\uE4A2', y: 14, scale: 44, }, // articStaccatoAbove
    tenuto: { text: '\uE4A4', y: 13, scale: 40 }, // articTenutoAbove
    accent: { text: '\uE4A0', y: 16, scale: 32 }, // articAccentAbove
    ppp: { text: '\uE52A', y: 16, scale: 20 },
    pp: { text: '\uE52B', y: 16, scale: 22 },
    p: { text: '\uE520', y: 16, scale: 24 },
    mp: { text: '\uE52C', y: 16, scale: 22 },
    mf: { text: '\uE52D', y: 16, scale: 22 },
    f: { text: '\uE522', y: 16, scale: 24 },
    ff: { text: '\uE52F', y: 16, scale: 22 },
    fff: { text: '\uE530', y: 16, scale: 20 },
    repeatStart: { text: '\uE040', y: 20, scale: 17 }, // repeatLeft
    repeatEnd: { text: '\uE041', y: 20, scale: 17 }, // repeatRight
    doubleBar: { text: '\uE031', y: 20, scale: 17 }, // barlineDouble
    natural: { text: '\uE261', y: 12, scale: 24 }, // accidentalNatural
  };

  /** Drawn as lines: shapes a font has no fixed glyph for. */
  const LINES: Partial<Record<Kind, string>> = {
    slur: 'M3 16 Q12 5 21 16',
    cresc: 'M21 7 L3 12 L21 17',
    dim: 'M3 7 L21 12 L3 17',
  };

  const line = $derived(LINES[kind]);
  const glyph = $derived(GLYPHS[kind as keyof typeof GLYPHS]);
</script>

<svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" class="note-icon">
  {#if line}
    <path d={line} fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
  {:else}
  <text x="12" y={glyph.y} text-anchor="middle" font-size={glyph.scale} fill="currentColor"
    >{#if glyph.faint}<tspan opacity="0.4">{glyph.faint}</tspan>{/if}{glyph.text}</text
  >
  {/if}
</svg>

<style>
  .note-icon {
    display: block;
    flex: none;
    overflow: visible;
    pointer-events: none; /* a music glyph's own box is far taller than the sign, and would catch taps meant for the neighbours */
    font-family: Bravura, serif;
  }
</style>
