import type { Sheet } from './music';

export type ExportFormat = 'pdf' | 'png' | 'svg';
export type PaperSize = 'a4' | 'letter';

const PAGE_DIMS_MM: Record<PaperSize, [number, number]> = {
  a4: [210, 297],
  letter: [215.9, 279.4],
};

const EXPORT_BG = '#ffffff';
const BRAVURA_FONT_URL = '/fonts/Bravura.woff2';

interface ExportOptions {
  format: ExportFormat;
  paper: PaperSize;
  title: string;
  composer?: string;
  scale?: number;
}

let bravuraFontCssPromise: Promise<string> | null = null;

/**
 * Build composite SVG from rendered staff SVGs in the DOM.
 * Clones every rendered staff <svg> from the current page, stacks them vertically.
 */
async function buildCompositeSvg(opts: ExportOptions): Promise<SVGSVGElement> {
  const staffSvgs = Array.from(document.querySelectorAll<SVGSVGElement>('.staff-card svg[role="img"]'));
  if (staffSvgs.length === 0) throw new Error('No staves to export');

  const PADDING_X = 48;
  const PADDING_TOP = 70;
  const PADDING_BETWEEN = 30;
  const PADDING_BOTTOM = 40;
  const TITLE_HEIGHT = 36;
  const SUBTITLE_HEIGHT = opts.composer ? 24 : 0;

  let maxW = 0;
  let totalH = PADDING_TOP + TITLE_HEIGHT + SUBTITLE_HEIGHT;

  const staffData = staffSvgs.map(s => {
    const w = parseFloat(s.getAttribute('width') || '0') || s.getBoundingClientRect().width;
    const h = parseFloat(s.getAttribute('height') || '0') || s.getBoundingClientRect().height;
    return { svg: s, w, h };
  });

  for (const { w, h } of staffData) {
    maxW = Math.max(maxW, w);
    totalH += h + PADDING_BETWEEN;
  }
  totalH += PADDING_BOTTOM - PADDING_BETWEEN;

  const docW = maxW + PADDING_X * 2;
  const docH = totalH;

  const NS = 'http://www.w3.org/2000/svg';
  const out = document.createElementNS(NS, 'svg');
  out.setAttribute('xmlns', NS);
  out.setAttribute('width', String(docW));
  out.setAttribute('height', String(docH));
  out.setAttribute('viewBox', `0 0 ${docW} ${docH}`);

  const fontCss = await getBravuraFontCss();
  if (fontCss) {
    const defs = document.createElementNS(NS, 'defs');
    const style = document.createElementNS(NS, 'style');
    style.textContent = fontCss;
    defs.appendChild(style);
    out.appendChild(defs);
  }

  // Cream paper background
  const bg = document.createElementNS(NS, 'rect');
  bg.setAttribute('width', String(docW));
  bg.setAttribute('height', String(docH));
  bg.setAttribute('fill', EXPORT_BG);
  out.appendChild(bg);

  // Title
  const title = document.createElementNS(NS, 'text');
  title.setAttribute('x', String(docW / 2));
  title.setAttribute('y', String(PADDING_TOP));
  title.setAttribute('text-anchor', 'middle');
  title.setAttribute('font-family', "'Crimson Pro', Georgia, serif");
  title.setAttribute('font-size', '28');
  title.setAttribute('font-weight', '600');
  title.setAttribute('fill', '#2a2118');
  title.textContent = opts.title;
  out.appendChild(title);

  if (opts.composer) {
    const sub = document.createElementNS(NS, 'text');
    sub.setAttribute('x', String(docW / 2));
    sub.setAttribute('y', String(PADDING_TOP + TITLE_HEIGHT - 4));
    sub.setAttribute('text-anchor', 'middle');
    sub.setAttribute('font-family', "'Crimson Pro', Georgia, serif");
    sub.setAttribute('font-size', '16');
    sub.setAttribute('font-style', 'italic');
    sub.setAttribute('fill', '#5e544a');
    sub.textContent = opts.composer;
    out.appendChild(sub);
  }

  // Stack staves
  let y = PADDING_TOP + TITLE_HEIGHT + SUBTITLE_HEIGHT;
  for (const { svg, h } of staffData) {
    const g = document.createElementNS(NS, 'g');
    g.setAttribute('transform', `translate(${PADDING_X}, ${y})`);
    // Clone child nodes, inline computed colours so currentColor resolves
    for (const child of Array.from(svg.children)) {
      if (shouldOmitFromExport(child)) continue;
      const clone = child.cloneNode(true) as Element;
      removeExportOnlyElements(clone);
      inlineColors(clone, '#2a2118');
      g.appendChild(clone);
    }
    out.appendChild(g);
    y += h + PADDING_BETWEEN;
  }

  return out;
}

function getBravuraFontCss(): Promise<string> {
  bravuraFontCssPromise ??= fetch(BRAVURA_FONT_URL)
    .then((res) => {
      if (!res.ok) throw new Error(`Could not load Bravura font (${res.status})`);
      return res.blob();
    })
    .then(blobToDataUrl)
    .then((dataUrl) => `
      @font-face {
        font-family: 'Bravura';
        src: url('${dataUrl}') format('woff2');
        font-weight: normal;
        font-style: normal;
        font-display: block;
      }
    `)
    .catch((err) => {
      console.warn('Export will continue without embedded Bravura font:', err);
      return '';
    });
  return bravuraFontCssPromise;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error('Could not read font data'));
    reader.readAsDataURL(blob);
  });
}

function inlineColors(el: Element, ink: string): void {
  const replaceVar = (v: string | null) => {
    if (!v) return v;
    if (v.includes('var(--accent)')) return ink;
    if (v.includes('var(--ink)') || v.includes('var(--staff-line)') || v === 'currentColor') return ink;
    if (v.includes('var(--surface)') || v.includes('var(--paper)')) return EXPORT_BG;
    return v;
  };
  for (const attr of ['fill', 'stroke']) {
    const v = el.getAttribute(attr);
    const r = replaceVar(v);
    if (r !== v && r !== null) el.setAttribute(attr, r);
  }
  for (const child of Array.from(el.children)) inlineColors(child, ink);
}

function shouldOmitFromExport(el: Element): boolean {
  return exportOnlyClasses.some(cls => el.classList?.contains(cls));
}

const exportOnlyClasses = [
  'cursor-blink',
  'measure-hit',
  'note-hit',
  'selection-halo',
  'sheet-preview',
];

function removeExportOnlyElements(el: Element): void {
  for (const cls of exportOnlyClasses) {
    for (const match of Array.from(el.querySelectorAll(`.${cls}`))) {
      match.remove();
    }
  }
}

function serializeSvg(svg: SVGSVGElement): string {
  const xml = new XMLSerializer().serializeToString(svg);
  return '<?xml version="1.0" encoding="UTF-8"?>\n' + xml;
}

async function svgToPngBlob(svg: SVGSVGElement, scale = 2): Promise<{ blob: Blob; width: number; height: number }> {
  const w = parseFloat(svg.getAttribute('width') || '800');
  const h = parseFloat(svg.getAttribute('height') || '1100');
  const xml = serializeSvg(svg);
  const svgBlob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);

  try {
    const img = await loadImage(url);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = EXPORT_BG;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob: Blob = await new Promise(res => canvas.toBlob(b => res(b!), 'image/png', 1.0));
    return { blob, width: w, height: h };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = (e) => reject(new Error('SVG image load failed: ' + e));
    img.src = src;
  });
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function sanitizeFilename(s: string): string {
  return s.replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, '-').toLowerCase() || 'sheet';
}

export async function exportSheet(sheet: Sheet, opts: ExportOptions): Promise<void> {
  const svg = await buildCompositeSvg(opts);
  const base = sanitizeFilename(opts.title || sheet.title);

  if (opts.format === 'svg') {
    const xml = serializeSvg(svg);
    downloadBlob(new Blob([xml], { type: 'image/svg+xml' }), `${base}.svg`);
    return;
  }

  if (opts.format === 'png') {
    const { blob } = await svgToPngBlob(svg, 2);
    downloadBlob(blob, `${base}.png`);
    return;
  }

  // PDF
  const { jsPDF } = await import('jspdf');
  const { blob: pngBlob, width: svgW, height: svgH } = await svgToPngBlob(svg, 2);
  const pngDataUrl: string = await new Promise(res => {
    const r = new FileReader();
    r.onload = () => res(r.result as string);
    r.readAsDataURL(pngBlob);
  });

  const [pageW, pageH] = PAGE_DIMS_MM[opts.paper];
  const portrait = svgH >= svgW;
  const pdf = new jsPDF({
    orientation: portrait ? 'portrait' : 'landscape',
    unit: 'mm',
    format: opts.paper,
  });
  const [pW, pH] = portrait ? [pageW, pageH] : [pageH, pageW];
  const margin = 12;
  const availW = pW - margin * 2;
  const availH = pH - margin * 2;
  const ratio = svgW / svgH;
  let imgW = availW;
  let imgH = imgW / ratio;
  if (imgH > availH) {
    imgH = availH;
    imgW = imgH * ratio;
  }
  const x = (pW - imgW) / 2;
  const y = margin;
  pdf.addImage(pngDataUrl, 'PNG', x, y, imgW, imgH);
  pdf.save(`${base}.pdf`);
}
