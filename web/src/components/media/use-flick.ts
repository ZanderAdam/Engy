'use client';

import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import type { Viewport } from './viewport';

const DECAY_MS = 300;
const START_SPEED = 0.3;
const STOP_SPEED = 0.02;
const FRESH_MS = 80;

/** Keeps the canvas moving after a quick one-finger drag. */
export function useFlick(setView: (update: (view: Viewport) => Viewport) => void) {
  const frame = useRef(0);
  const last = useRef({ x: 0, y: 0, at: 0 });
  const velocity = useRef({ x: 0, y: 0 });
  const single = useRef(false);

  const stop = useCallback(() => cancelAnimationFrame(frame.current), []);
  useEffect(() => stop, [stop]);

  const glide = () => {
    let previous = performance.now();
    const step = (now: number) => {
      const elapsed = now - previous;
      previous = now;
      const { x, y } = velocity.current;
      setView((view) => ({ ...view, x: view.x + x * elapsed, y: view.y + y * elapsed }));
      const decay = Math.exp(-elapsed / DECAY_MS);
      velocity.current = { x: x * decay, y: y * decay };
      if (Math.hypot(x, y) > STOP_SPEED) frame.current = requestAnimationFrame(step);
    };
    frame.current = requestAnimationFrame(step);
  };

  return {
    onPointerDown: (event: ReactPointerEvent) => {
      stop();
      single.current = event.isPrimary && event.pointerType === 'touch';
      velocity.current = { x: 0, y: 0 };
      last.current = { x: event.clientX, y: event.clientY, at: event.timeStamp };
    },
    onPointerMove: (event: ReactPointerEvent) => {
      if (!single.current || !event.isPrimary) return;
      const elapsed = event.timeStamp - last.current.at;
      if (elapsed <= 0) return;
      velocity.current = {
        x: (event.clientX - last.current.x) / elapsed,
        y: (event.clientY - last.current.y) / elapsed,
      };
      last.current = { x: event.clientX, y: event.clientY, at: event.timeStamp };
    },
    onPointerUp: (event: ReactPointerEvent) => {
      const fresh = event.timeStamp - last.current.at < FRESH_MS;
      const fast = Math.hypot(velocity.current.x, velocity.current.y) > START_SPEED;
      if (single.current && fresh && fast) glide();
      single.current = false;
    },
  };
}
