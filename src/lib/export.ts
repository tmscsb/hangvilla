import { clampTempo } from './score';
import { keyAt, sameTime, staffLabel, type Sheet } from './music';
import { contentMeasureCount } from './editor';
import { sheetToMusicXml, type PartNameStyle } from './musicxml';
import { createScoreDisplay, drawPage } from './engraving';
import { PAGE_DIMS_MM, normalizePageLayout, pageWidthPx, type PageLayout } from './page-layout';
import { sheetWithoutParts } from './parts';
import { buildPlaybackTimeline } from './playback-timeline';

export type ExportFormat = 'pdf' | 'png' | 'svg' | 'midi' | 'musicxml';

const EXPORT_BG = '#ffffff';
const MIDI_TICKS_PER_QUARTER = 480;

export interface ExportOptions {
  format: ExportFormat;
  title: string;
  composer?: string;
  /** Voice names before the staves. */
  partNames?: PartNameStyle;
  /** Parts left out (keys from partKey), e.g. to print only the women's parts. */
  hiddenParts?: string[];
}

/** The score without trailing empty bars (at least one bar). */
export function trimmedSheet(sheet: Sheet): Sheet {
  const count = Math.max(1, contentMeasureCount(sheet));
  return { ...sheet, staves: sheet.staves.map(staff => ({ ...staff, measures: staff.measures.slice(0, count) })) };
}

function pageLayoutOf(sheet: Sheet): PageLayout {
  return normalizePageLayout(sheet.page);
}

/** Engrave the score offscreen, laid out as on the page on screen, and return the page SVGs. */
async function renderScoreSvgs(sheet: Sheet, opts: Omit<ExportOptions, 'format'>, paged: boolean): Promise<SVGSVGElement[]> {
  const layout = pageLayoutOf(sheet);
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;left:-20000px;top:0;width:${pageWidthPx(layout.paper)}px;background:#fff;`;
  document.body.appendChild(host);
  try {
    const display = await createScoreDisplay(host, 'page', paged ? { paper: layout.paper } : {});
    await drawPage(display, trimmedSheet(sheet), layout, { title: opts.title, composer: opts.composer, partNames: opts.partNames });
    const svgs = Array.from(host.querySelectorAll('svg')).map(svg => svg.cloneNode(true) as SVGSVGElement);
    if (!svgs.length) throw new Error('Nothing to export');
    for (const svg of svgs) {
      svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      if (!svg.getAttribute('viewBox')) {
        const width = parseFloat(svg.getAttribute('width') || '0');
        const height = parseFloat(svg.getAttribute('height') || '0');
        if (width && height) svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
      }
      const background = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      background.setAttribute('width', '100%');
      background.setAttribute('height', '100%');
      background.setAttribute('fill', EXPORT_BG);
      svg.insertBefore(background, svg.firstChild);
    }
    return svgs;
  } finally {
    host.remove();
  }
}

function serializeSvg(svg: SVGSVGElement): string {
  return '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(svg);
}

async function svgToPngBlob(svg: SVGSVGElement, scale = 2): Promise<{ blob: Blob; width: number; height: number }> {
  const width = parseFloat(svg.getAttribute('width') || '800');
  const height = parseFloat(svg.getAttribute('height') || '1100');
  const url = URL.createObjectURL(new Blob([serializeSvg(svg)], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = await loadImage(url);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = EXPORT_BG;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob: Blob = await new Promise((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error('PNG encoding failed')), 'image/png'));
    return { blob, width, height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not draw the score image'));
    img.src = src;
  });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** Save a file through the browser's download. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A title as a file name: no path characters, dashes for spaces, lower case. */
export function sanitizeFilename(s: string): string {
  return s.replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, '-').toLowerCase() || 'sheet';
}

export async function exportSheet(whole: Sheet, opts: ExportOptions): Promise<void> {
  const sheet = sheetWithoutParts(whole, opts.hiddenParts ?? []);
  const base = sanitizeFilename(opts.title || sheet.title);

  if (opts.format === 'musicxml') {
    const xml = sheetToMusicXml(trimmedSheet(sheet), { title: opts.title, composer: opts.composer, partNames: opts.partNames });
    downloadBlob(new Blob([xml], { type: 'application/vnd.recordare.musicxml+xml' }), `${base}.musicxml`);
    return;
  }

  if (opts.format === 'midi') {
    downloadBlob(new Blob([buildMidiBytes(sheet, opts.title || sheet.title)], { type: 'audio/midi' }), `${base}.mid`);
    return;
  }

  if (opts.format === 'svg' || opts.format === 'png') {
    const [svg] = await renderScoreSvgs(sheet, opts, false);
    if (opts.format === 'svg') {
      downloadBlob(new Blob([serializeSvg(svg)], { type: 'image/svg+xml' }), `${base}.svg`);
    } else {
      downloadBlob((await svgToPngBlob(svg, 2)).blob, `${base}.png`);
    }
    return;
  }

  const pages = await renderScoreSvgs(sheet, opts, true);
  const { jsPDF } = await import('jspdf');
  const { paper } = pageLayoutOf(sheet);
  const [pageW, pageH] = PAGE_DIMS_MM[paper];
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: paper, compress: true });
  for (let index = 0; index < pages.length; index++) {
    const { blob, width, height } = await svgToPngBlob(pages[index], 3);
    if (index > 0) pdf.addPage(paper, 'portrait');
    const ratio = width / height;
    let w = pageW;
    let h = w / ratio;
    if (h > pageH) {
      h = pageH;
      w = h * ratio;
    }
    pdf.addImage(await blobToDataUrl(blob), 'PNG', (pageW - w) / 2, 0, w, h);
  }
  pdf.save(`${base}.pdf`);
}

// ─────────────────────────────────────────────── MIDI (format 1, one track per staff)

export function buildMidiBytes(sheet: Sheet, title: string): Uint8Array<ArrayBuffer> {
  const tracks: number[][] = [];
  const tempoTrack: number[] = [];
  let last = 0;
  const write = (track: number[], tick: number, data: number[]) => {
    track.push(...varLen(Math.max(0, tick - last)), ...data);
    last = tick;
  };
  write(tempoTrack, 0, metaText(0x03, title));
  // Tempo, time and key where they change, in the order the bars are played (a repeat goes back to those of its start).
  const timeline = buildPlaybackTimeline(sheet);
  timeline.bars.forEach(({ measureIndex, start, tempo, time }, position) => {
    const before = timeline.bars[position - 1];
    const tick = Math.round(start * MIDI_TICKS_PER_QUARTER);
    const key = keyAt(sheet, measureIndex);
    if (tempo !== before?.tempo) write(tempoTrack, tick, [0xff, 0x51, 0x03, ...u24(Math.round(60_000_000 / clampTempo(tempo)))]);
    if (time && !(before && sameTime(time, before.time))) write(tempoTrack, tick, [0xff, 0x58, 0x04, time[0], Math.round(Math.log2(time[1])), 24, 8]);
    if (!before || key !== keyAt(sheet, before.measureIndex)) write(tempoTrack, tick, [0xff, 0x59, 0x02, key < 0 ? 0x100 + key : key, 0x00]);
  });
  write(tempoTrack, last, [0xff, 0x2f, 0x00]);
  tracks.push(tempoTrack);

  sheet.staves.forEach((staff, staffIndex) => {
    const channel = staffIndex % 16 === 9 ? 10 : staffIndex % 16;
    const track: number[] = [];
    last = 0;
    write(track, 0, metaText(0x03, staffLabel(staff, staffIndex)));
    write(track, 0, [0xc0 | channel, 52]); // choir aahs
    const events = timeline.notes
      .filter(note => note.staffId === staff.id)
      .flatMap(note => {
        const start = Math.round(note.beat * MIDI_TICKS_PER_QUARTER);
        const end = start + Math.max(1, Math.round(note.beats * (note.held ?? 1) * MIDI_TICKS_PER_QUARTER) - 1);
        return [
          { tick: start, on: true, midi: note.midi, velocity: clamp(84 * (note.loudness ?? 1), 1, 127) },
          { tick: end, on: false, midi: note.midi, velocity: 0 },
        ];
      })
      .sort((a, b) => a.tick - b.tick || Number(a.on) - Number(b.on));
    for (const event of events) {
      write(track, event.tick, [(event.on ? 0x90 : 0x80) | channel, clamp(event.midi, 0, 127), event.velocity]);
    }
    write(track, last, [0xff, 0x2f, 0x00]);
    tracks.push(track);
  });

  const bytes = [...ascii('MThd'), ...u32(6), ...u16(1), ...u16(tracks.length), ...u16(MIDI_TICKS_PER_QUARTER)];
  for (const track of tracks) bytes.push(...ascii('MTrk'), ...u32(track.length), ...track);
  return new Uint8Array(bytes);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(Number.isFinite(value) ? value : min)));
}

function ascii(value: string): number[] {
  return [...value].map(char => char.charCodeAt(0) & 0xff);
}

function metaText(type: number, value: string): number[] {
  const bytes = [...new TextEncoder().encode(value)];
  return [0xff, type, ...varLen(bytes.length), ...bytes];
}

function u16(value: number): number[] {
  return [(value >> 8) & 0xff, value & 0xff];
}

function u24(value: number): number[] {
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

function u32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

function varLen(value: number): number[] {
  let buffer = value & 0x7f;
  const bytes: number[] = [];
  while ((value >>= 7) > 0) {
    buffer <<= 8;
    buffer |= (value & 0x7f) | 0x80;
  }
  while (true) {
    bytes.push(buffer & 0xff);
    if (buffer & 0x80) buffer >>= 8;
    else break;
  }
  return bytes;
}

/** The score laid out on its printed pages, as SVGs. */
export function renderPrintPages(sheet: Sheet, opts: Omit<ExportOptions, 'format'>): Promise<SVGSVGElement[]> {
  return renderScoreSvgs(sheetWithoutParts(sheet, opts.hiddenParts ?? []), opts, true);
}

/** An object URL showing one page (revoke it when done). */
export function svgObjectUrl(svg: SVGSVGElement): string {
  return URL.createObjectURL(new Blob([serializeSvg(svg)], { type: 'image/svg+xml;charset=utf-8' }));
}

const PRINT_HOLDER_ID = 'print-pages';

/**
 * Print through the browser's print dialog: the engraved pages (vector, so sharp),
 * one per sheet of paper. The pages stay in the document, hidden on screen, until
 * `clearPrintPages`, since a phone may read them after print() has returned.
 */
export async function printSheet(sheet: Sheet, opts: Omit<ExportOptions, 'format'>): Promise<void> {
  const pages = await renderPrintPages(sheet, opts);
  clearPrintPages();
  const [pageW, pageH] = PAGE_DIMS_MM[pageLayoutOf(sheet).paper];
  const holder = document.createElement('div');
  holder.id = PRINT_HOLDER_ID;
  const style = document.createElement('style');
  // A hair under the paper height, so rounding never spills a blank page.
  style.textContent = `@page { size: ${pageW}mm ${pageH}mm; margin: 0; } #${PRINT_HOLDER_ID} svg { width: ${pageW}mm; height: ${pageH - 0.6}mm; }`;
  holder.appendChild(style);
  for (const svg of pages) {
    svg.removeAttribute('width');
    svg.removeAttribute('height');
    svg.setAttribute('preserveAspectRatio', 'xMidYMin meet');
    const page = document.createElement('div');
    page.className = 'print-page';
    page.appendChild(svg);
    holder.appendChild(page);
  }
  document.body.appendChild(holder);
  await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
  window.print();
}

export function clearPrintPages(): void {
  document.getElementById(PRINT_HOLDER_ID)?.remove();
}

