/// <reference lib="webworker" />
import { enhanceGray, grayIntoRgba, rgbaToGray, type EnhanceOptions } from './page-enhance';
import { detectPage, type DetectOptions } from './page-detect';

type Request =
  | { id: number; kind: 'enhance'; blob: Blob; options: EnhanceOptions }
  | { id: number; kind: 'detect'; blob: Blob; options: DetectOptions };

self.onmessage = async (event: MessageEvent<Request>) => {
  const request = event.data;
  const reply = (message: object) => (self as unknown as Worker).postMessage({ id: request.id, ...message });
  try {
    const bitmap = await createImageBitmap(request.blob);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('No 2D canvas in this browser');
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const image = context.getImageData(0, 0, canvas.width, canvas.height);
    const gray = rgbaToGray(image.data);
    if (request.kind === 'detect') {
      reply({ result: detectPage(gray, canvas.width, canvas.height, request.options) });
      return;
    }
    grayIntoRgba(enhanceGray(gray, canvas.width, canvas.height, request.options), image.data);
    context.putImageData(image, 0, 0);
    // Black and white compresses far better (and stays crisp) as PNG.
    const result = await canvas.convertToBlob(request.options.mode === 'bw' ? { type: 'image/png' } : { type: 'image/jpeg', quality: 0.9 });
    reply({ result });
  } catch (error) {
    reply({ error: error instanceof Error ? error.message : String(error) });
  }
};
