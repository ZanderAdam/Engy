import { MEDIA_PREVIEW_EDGE } from '@/lib/media';
import { readAll, type ServedFile } from '../lib/serve-range';

const MAX_SOURCE_BYTES = 50 * 1024 * 1024;
const MAX_RESIZES = 3;

let running = 0;
const waiting: (() => void)[] = [];

async function withSlot<T>(work: () => Promise<T>): Promise<T> {
  if (running < MAX_RESIZES) running++;
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

async function resize(source: Buffer): Promise<Buffer> {
  // Loaded on first use, so server start does not load the native library.
  const { default: sharp } = await import('sharp');
  return sharp(source)
    .rotate()
    .resize(MEDIA_PREVIEW_EDGE, MEDIA_PREVIEW_EDGE, { fit: 'inside', withoutEnlargement: true })
    .webp()
    .toBuffer();
}

/** A small WebP of the image, or null when the caller must send the original. */
export async function makePreview(
  file: ServedFile,
  isCancelled: () => boolean = () => false,
): Promise<Buffer | null> {
  if (file.size > MAX_SOURCE_BYTES) return null;
  return withSlot(async () => {
    if (isCancelled()) return null;
    const source = await readAll(file);
    try {
      return await resize(source);
    } catch (err) {
      console.warn('[media] No preview, sending the original:', (err as Error).message);
      return null;
    }
  });
}
