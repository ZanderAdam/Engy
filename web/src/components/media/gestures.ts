import { distance, type Point } from './viewport';

const SWIPE_MIN_PX = 60;
const SWIPE_MAX_MS = 600;
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_PX = 30;
const PINCH_WINDOW_MS = 150;
const STROKE_MIN_PX = 8;

export interface Tap {
  at: Point;
  time: number;
}

/** 1 goes to the next file, -1 to the previous one, 0 is not a swipe. */
export function swipeStep(from: Tap, to: Tap): -1 | 0 | 1 {
  const dx = to.at.x - from.at.x;
  const dy = to.at.y - from.at.y;
  if (to.time - from.time > SWIPE_MAX_MS) return 0;
  if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy) * 2) return 0;
  return dx < 0 ? 1 : -1;
}

export function isDoubleTap(previous: Tap | null, next: Tap): boolean {
  if (!previous) return false;
  return (
    next.time - previous.time <= DOUBLE_TAP_MS && distance(previous.at, next.at) <= DOUBLE_TAP_PX
  );
}

/** When a second finger lands, a young or short stroke was the start of a pinch. */
export function keepStroke(ageMs: number, lengthPx: number): boolean {
  return ageMs > PINCH_WINDOW_MS && lengthPx > STROKE_MIN_PX;
}
