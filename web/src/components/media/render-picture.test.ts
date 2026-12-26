// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { formatMediaFeedback, numberThreads, type MediaThread } from '@/lib/media-feedback';
import { TERMINAL_IMAGE_MAX_BYTES } from '@/lib/terminal-image';
import { pinsFor } from './mark-drawing';
import {
  groupByTime,
  isBlankFrame,
  planPicture,
  renderPicture,
  shrinkPlan,
} from './render-picture';

describe('picture size plan', () => {
  it('[FR-MEDIA-300] should bring a large image to 2000 px on its longest side', () => {
    expect(planPicture({ width: 4000, height: 2000 })).toEqual({
      width: 2000,
      height: 1000,
      smooth: true,
    });
  });

  it('[FR-MEDIA-300] should upscale a small image by a whole factor without smoothing', () => {
    expect(planPicture({ width: 100, height: 60 })).toEqual({
      width: 700,
      height: 420,
      smooth: false,
    });
  });

  it('[FR-MEDIA-300] should keep a middle size as it is', () => {
    expect(planPicture({ width: 900, height: 700 })).toEqual({
      width: 900,
      height: 700,
      smooth: true,
    });
  });

  it('[FR-MEDIA-320] should shrink by a quarter', () => {
    expect(shrinkPlan({ width: 2000, height: 1000, smooth: true })).toEqual({
      width: 1500,
      height: 750,
      smooth: true,
    });
  });
});

describe('video time groups', () => {
  it('[FR-MEDIA-330] should make one group for each tenth of a second, in time order', () => {
    const mark = (id: string, time: number) => ({
      id,
      kind: 'pen' as const,
      color: '#ffffff',
      size: 0.01,
      points: [{ x: 0, y: 0 }],
      time,
    });
    const groups = groupByTime(
      [mark('late', 3.21), mark('early', 1)],
      [{ threadId: 't', number: 1, point: { x: 0, y: 0 }, time: 3.18 }],
    );
    expect(groups.map((g) => [g.label, g.time, g.marks.length, g.pins.length])).toEqual([
      [1, 1, 1, 0],
      [3.2, 3.21, 1, 1],
    ]);
  });
});

describe('video frame', () => {
  it('[FR-MEDIA-330] should know a frame that was not decoded', () => {
    expect(isBlankFrame(new Uint8ClampedArray(16))).toBe(true);
    expect(isBlankFrame(new Uint8ClampedArray([0, 0, 0, 255]))).toBe(false);
  });
});

/** jsdom draws nothing, so the context only records the text. */
function fakeCanvas() {
  const texts: string[] = [];
  const context = new Proxy(
    { fillText: (text: string) => texts.push(text) } as Record<string, unknown>,
    { get: (target, key: string) => target[key] ?? (() => {}) },
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
  return texts;
}

const source = {} as CanvasImageSource;

describe('renderPicture', () => {
  it('[FR-MEDIA-320] should shrink the picture until it is under the upload limit', async () => {
    fakeCanvas();
    const sizes: number[] = [];
    const encode = async (canvas: HTMLCanvasElement) => {
      sizes.push(canvas.width);
      return { size: canvas.width * canvas.height * 4 } as Blob;
    };

    const size = { width: 2000, height: 2000 };
    const blob = await renderPicture({ source, size, marks: [], pins: [], encode });

    expect(sizes).toEqual([2000, 1500, 1125]);
    expect(blob.size).toBeLessThanOrEqual(TERMINAL_IMAGE_MAX_BYTES);
  });

  it('[FR-MEDIA-310] should draw the same pin numbers as the text names', async () => {
    const texts = fakeCanvas();
    const thread = (id: string, createdAt: string): MediaThread => ({
      id,
      documentPath: 'media:///repo/a.png',
      resolved: false,
      point: { x: 0.5, y: 0.5 },
      comments: [{ id, text: `about ${id}`, userId: 'local-user', sentAt: null, createdAt }],
    });
    const threads = [thread('late', '2026-01-02'), thread('early', '2026-01-01')];
    const pins = pinsFor(threads, numberThreads(threads));
    const encode = async () => new Blob();

    await renderPicture({ source, size: { width: 900, height: 900 }, marks: [], pins, encode });
    const text = formatMediaFeedback([{ path: '/repo/a.png', pictures: [], threads }]);

    const named = new Map(
      [...text.matchAll(/Pin (\d+): about (\w+)/g)].map((match) => [match[2], match[1]]),
    );
    expect(pins.map((pin) => named.get(pin.threadId))).toEqual(texts);
    expect(named.get('early')).toBe('1');
  });
});
