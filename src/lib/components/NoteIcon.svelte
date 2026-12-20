<script lang="ts">
  import type { Duration } from '$lib/music';

  type Kind = Duration | 'rest' | 'tie' | 'triplet' | 'dot' | 'sharp' | 'flat' | 'natural';

  interface Props {
    kind: Kind;
    size?: number;
  }

  let { kind, size = 20 }: Props = $props();

  /**
   * Engraved glyphs from the Bravura music font (SMuFL code points). `y` is the
   * baseline in the 24-unit box; `scale` sets the font size (one em = four staff spaces).
   */
  const GLYPHS: Record<Kind, { text: string; y: number; scale: number; faint?: string }> = {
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
    natural: { text: '\uE261', y: 12, scale: 24 }, // accidentalNatural
  };

  const glyph = $derived(GLYPHS[kind]);
</script>

<svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" class="note-icon">
  <text x="12" y={glyph.y} text-anchor="middle" font-size={glyph.scale} fill="currentColor"
    >{#if glyph.faint}<tspan opacity="0.4">{glyph.faint}</tspan>{/if}{glyph.text}</text
  >
</svg>

<style>
  .note-icon {
    display: block;
    flex: none;
    overflow: visible;
    font-family: Bravura, serif;
  }
</style>
