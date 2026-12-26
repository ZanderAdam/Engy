import { describe, expect, it, vi } from 'vitest';
import type { ServedFile } from '../lib/serve-range';
import { makePreview } from './preview';

function file(size: number, read: ServedFile['read']): ServedFile {
  return { size, mtimeMs: 1, read, close: async () => {} };
}

describe('media preview', () => {
  it('[FR-MEDIA-060] should not read a source over 50 MB', async () => {
    const read = vi.fn();

    expect(await makePreview(file(50 * 1024 * 1024 + 1, read))).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it('[FR-MEDIA-060] should skip a preview that nobody waits for', async () => {
    const read = vi.fn();

    expect(await makePreview(file(1, read), () => true)).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it('[FR-MEDIA-060] should resize at most 3 images at once', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let active = 0;
    let peak = 0;
    const slow = () =>
      file(1, async () => {
        peak = Math.max(peak, ++active);
        await new Promise((resolve) => setTimeout(resolve, 20));
        active--;
        return Buffer.from('x');
      });

    await Promise.all(Array.from({ length: 8 }, () => makePreview(slow())));

    expect(peak).toBe(3);
  });
});
