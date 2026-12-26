'use client';

import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { dragThreshold } from './viewport';

const LONG_PRESS_MS = 500;

/** Calls back when one finger rests for a while. Returns a function that cancels it. */
export function watchPress(
  start: Pick<PointerEvent, 'clientX' | 'clientY' | 'pointerId' | 'pointerType'>,
  onLongPress: () => void,
): () => void {
  // On the window: a pinch captures the fingers, so their events skip the pressed item.
  const listeners = new AbortController();
  const options = { capture: true, signal: listeners.signal };
  const stop = () => {
    clearTimeout(timer);
    listeners.abort();
  };
  const timer = setTimeout(() => {
    stop();
    onLongPress();
  }, LONG_PRESS_MS);
  const onMove = (event: PointerEvent) => {
    const moved = Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY);
    if (event.pointerId !== start.pointerId || moved >= dragThreshold(start.pointerType)) stop();
  };

  window.addEventListener('pointermove', onMove, options);
  for (const type of ['pointerdown', 'pointerup', 'pointercancel']) {
    window.addEventListener(type, stop, options);
  }
  return stop;
}

/** Long press for touch and pen. `consume` tells the click handler to ignore the release. */
export function useLongPress(onLongPress: () => void) {
  const stop = useRef<() => void>(undefined);
  const fired = useRef(false);
  const touch = useRef(false);

  const cancel = useCallback(() => stop.current?.(), []);
  useEffect(() => cancel, [cancel]);

  return {
    isTouch: () => touch.current,
    consume: () => {
      const wasFired = fired.current;
      fired.current = false;
      return wasFired;
    },
    onPointerDown: (event: ReactPointerEvent) => {
      cancel();
      fired.current = false;
      touch.current = event.pointerType !== 'mouse';
      if (!touch.current || !event.isPrimary) return;
      stop.current = watchPress(event, () => {
        fired.current = true;
        onLongPress();
      });
    },
  };
}
