// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchPress } from './use-long-press';

const finger = { clientX: 100, clientY: 100, pointerId: 1, pointerType: 'touch' };

function pointer(type: string, at: Partial<typeof finger> = {}) {
  window.dispatchEvent(Object.assign(new Event(type), { ...finger, ...at }));
}

describe('long press', () => {
  const onLongPress = vi.fn();
  let cancel: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    onLongPress.mockReset();
    cancel = watchPress(finger, onLongPress);
  });

  afterEach(() => {
    cancel();
    vi.useRealTimers();
  });

  it('[FR-MEDIA-260] should fire after the finger rests', () => {
    pointer('pointermove', { clientX: 106 });
    vi.advanceTimersByTime(499);
    expect(onLongPress).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onLongPress).toHaveBeenCalledOnce();
  });

  it.each([
    ['a move', () => pointer('pointermove', { clientX: 130 })],
    ['a second finger', () => pointer('pointerdown', { pointerId: 2 })],
    ['a release', () => pointer('pointerup')],
  ])('[FR-MEDIA-260] should not fire after %s', (_name, interrupt) => {
    interrupt();
    vi.advanceTimersByTime(1000);

    expect(onLongPress).not.toHaveBeenCalled();
  });
});
