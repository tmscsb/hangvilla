import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { genId } from '$lib/music';

export interface ImportedSourcePage {
  id: string;
  assetId: string;
  width: number;
  height: number;
  pageNumber: number;
  blob: Blob;
}

export interface ImportedSource {
  name: string;
  type: 'image' | 'pdf';
  pages: ImportedSourcePage[];
}

const MAX_IMAGE_SIDE = 2800;
const MAX_PDF_PAGES = 60;

function canvasBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not create a local page image')), 'image/png');
  });
}

async function importImage(file: File): Promise<ImportedSource> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error('This image format is not supported by your browser');
  }

  try {
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas is not available');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const id = genId();
    return {
      name: file.name,
      type: 'image',
      pages: [{
        id,
        assetId: `trace-${id}`,
        width: canvas.width,
        height: canvas.height,
        pageNumber: 1,
        blob: await canvasBlob(canvas),
      }],
    };
  } finally {
    bitmap.close();
  }
}

async function importPdf(file: File): Promise<ImportedSource> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const data = new Uint8Array(await file.arrayBuffer());
  const loadingTask = pdfjs.getDocument({ data });
  const pdfDocument = await loadingTask.promise;
  if (pdfDocument.numPages > MAX_PDF_PAGES) {
    const pageCount = pdfDocument.numPages;
    await loadingTask.destroy();
    throw new Error(`This PDF has ${pageCount} pages. The local editor supports up to ${MAX_PDF_PAGES}.`);
  }

  const pages: ImportedSourcePage[] = [];
  try {
    for (let pageNumber = 1; pageNumber <= pdfDocument.numPages; pageNumber++) {
      const page = await pdfDocument.getPage(pageNumber);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(3, 2200 / Math.max(1, base.width));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.ceil(viewport.width));
      canvas.height = Math.max(1, Math.ceil(viewport.height));
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Canvas is not available');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas, canvasContext: context, viewport }).promise;
      page.cleanup();
      const id = genId();
      pages.push({
        id,
        assetId: `trace-${id}`,
        width: canvas.width,
        height: canvas.height,
        pageNumber,
        blob: await canvasBlob(canvas),
      });
    }
  } finally {
    await loadingTask.destroy();
  }

  return { name: file.name, type: 'pdf', pages };
}

export async function importSourceFile(file: File): Promise<ImportedSource> {
  const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  if (isPdf) return importPdf(file);
  if (!file.type.startsWith('image/')) throw new Error('Choose a PNG, JPEG, WebP, or PDF file');
  return importImage(file);
}
