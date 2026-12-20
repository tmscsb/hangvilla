/// <reference lib="webworker" />
import { enhanceGray, grayIntoRgba, rgbaToGray, type EnhanceOptions } from './page-enhance';

interface Request { id: number; blob: Blob; options: EnhanceOptions }

self.onmessage = async (event: MessageEvent<Request>) => {
  const { id, blob, options } = event.data;
  try {
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('No 2D canvas in this browser');
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const image = context.getImageData(0, 0, canvas.width, canvas.height);
    grayIntoRgba(enhanceGray(rgbaToGray(image.data), canvas.width, canvas.height, options), image.data);
    context.putImageData(image, 0, 0);
    // Black and white compresses far better (and stays crisp) as PNG.
    const result = await canvas.convertToBlob(options.mode === 'bw' ? { type: 'image/png' } : { type: 'image/jpeg', quality: 0.9 });
    (self as unknown as Worker).postMessage({ id, blob: result });
  } catch (error) {
    (self as unknown as Worker).postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
