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

function canvasBlob(canvas: HTMLCanvasElement, type: 'image/png' | 'image/jpeg' = 'image/png'): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      blob => blob ? resolve(blob) : reject(new Error('Could not create a local page image')),
      type,
      type === 'image/jpeg' ? 0.9 : undefined,
    );
  });
}

async function importImage(file: File): Promise<ImportedSource> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('This image format is not supported by your browser. Try a JPEG or PNG.');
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
        // Photos compress far better as JPEG than PNG.
        blob: await canvasBlob(canvas, 'image/jpeg'),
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

/**
 * Re-render a stored page image rotated by a quarter turn.
 * `direction` 1 = clockwise, -1 = counter-clockwise.
 */
export async function rotatePageBlob(
  blob: Blob,
  direction: 1 | -1,
): Promise<{ blob: Blob; width: number; height: number }> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    throw new Error('Could not read the page image to rotate it');
  }
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.height;
    canvas.height = bitmap.width;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas is not available');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.translate(canvas.width / 2, canvas.height / 2);
    context.rotate((direction * Math.PI) / 2);
    context.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
    const type = blob.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    return { blob: await canvasBlob(canvas, type), width: canvas.width, height: canvas.height };
  } finally {
    bitmap.close();
  }
}

export async function importSourceFile(file: File): Promise<ImportedSource> {
  const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  if (isPdf) return importPdf(file);
  const looksLikeImage = file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|heic|heif|avif)$/i.test(file.name);
  if (!looksLikeImage) throw new Error('Choose a photo (PNG, JPEG, WebP) or a PDF file');
  return importImage(file);
}
