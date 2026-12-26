import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyMarkEdit, type MarkEdit, type MediaMark } from '@/lib/media';
import { createMarkQueue, inverseEdit, withQueuedEdits } from './mark-queue';

const mark = (id: string): MediaMark => ({
  id,
  kind: 'pen',
  color: '#ff0000',
  size: 0.01,
  points: [{ x: 0, y: 0 }],
});
const add = (id: string): MarkEdit => ({ add: [mark(id)], remove: [] });
const ids = (marks: MediaMark[]) => marks.map((entry) => entry.id);

function setup() {
  const server = new Map<string, MediaMark[]>();
  const cache = new Map<string, MediaMark[]>();
  let failure: Error | null = null;
  const onError = vi.fn();
  const queue = createMarkQueue({
    save: async (documentPath, edit) => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (failure) throw failure;
      const next = applyMarkEdit(server.get(documentPath) ?? [], edit);
      server.set(documentPath, next);
      return next;
    },
    onSaved: (documentPath, marks) => cache.set(documentPath, marks),
    onError,
    isRefusal: (error) => (error as Error).message === 'refused',
  });
  const shown = (path: string) =>
    ids(withQueuedEdits(path, cache.get(path) ?? [], queue.getEdits()));
  const saved = (path: string) => ids(server.get(path) ?? []);
  return { queue, onError, shown, saved, fail: (error: Error | null) => (failure = error) };
}

describe('drawing saves', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('[FR-MEDIA-120] should keep strokes drawn during a slow save', async () => {
    const { queue, shown, saved } = setup();
    queue.push('a', add('a1'));
    await vi.advanceTimersByTimeAsync(50);
    queue.push('b', add('b1'));
    queue.push('a', add('a2'));
    await vi.advanceTimersByTimeAsync(60);
    expect(shown('a')).toEqual(['a1', 'a2']);
    expect(shown('b')).toEqual(['b1']);

    queue.push('b', add('b2'));
    await vi.advanceTimersByTimeAsync(1000);

    expect(saved('a')).toEqual(['a1', 'a2']);
    expect(saved('b')).toEqual(['b1', 'b2']);
    expect(shown('b')).toEqual(['b1', 'b2']);
  });

  it('[FR-MEDIA-120] should keep a failed stroke, report it once and save it later', async () => {
    const { queue, shown, saved, onError, fail } = setup();
    fail(new Error('offline'));
    queue.push('a', add('a1'));
    await vi.advanceTimersByTimeAsync(5500);
    expect(shown('a')).toEqual(['a1']);
    expect(saved('a')).toEqual([]);
    expect(onError).toHaveBeenCalledOnce();

    fail(null);
    await vi.advanceTimersByTimeAsync(6000);
    expect(saved('a')).toEqual(['a1']);
    expect(queue.getEdits()).toEqual([]);
  });

  it('[FR-MEDIA-340] should reject a flush while a stroke is not saved', async () => {
    const { queue, fail } = setup();
    fail(new Error('offline'));
    queue.push('a', add('a1'));
    const flushed = expect(queue.flush()).rejects.toThrow('offline');
    await vi.advanceTimersByTimeAsync(200);
    await flushed;
  });

  it('[FR-MEDIA-120] should drop an edit that the server refuses', async () => {
    const { queue, shown, onError, fail } = setup();
    fail(new Error('refused'));
    queue.push('a', add('a1'));
    await vi.advanceTimersByTimeAsync(200);
    expect(shown('a')).toEqual([]);
    expect(onError).toHaveBeenCalledWith(expect.any(Error), false);
  });

  it('[FR-MEDIA-120] should take back an added mark and a clear', () => {
    const before = [mark('1'), mark('2')];
    for (const edit of [add('3'), { add: [], remove: ['1', '2'] }]) {
      const after = applyMarkEdit(before, edit);
      expect(ids(applyMarkEdit(after, inverseEdit(before, edit)))).toEqual(['1', '2']);
    }
  });
});
