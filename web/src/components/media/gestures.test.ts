import { describe, expect, it } from 'vitest';
import { isDoubleTap, keepStroke, swipeStep } from './gestures';

const tap = (x: number, y: number, time: number) => ({ at: { x, y }, time });

describe('swipe', () => {
  it('[FR-MEDIA-180] should step by the direction of a fast horizontal swipe', () => {
    expect(swipeStep(tap(300, 100, 0), tap(100, 120, 200))).toBe(1);
    expect(swipeStep(tap(100, 100, 0), tap(300, 90, 200))).toBe(-1);
  });

  it('[FR-MEDIA-180] should ignore a short, steep or slow drag', () => {
    expect(swipeStep(tap(100, 100, 0), tap(140, 100, 200))).toBe(0);
    expect(swipeStep(tap(100, 100, 0), tap(200, 200, 200))).toBe(0);
    expect(swipeStep(tap(100, 100, 0), tap(300, 100, 900))).toBe(0);
  });
});

describe('double tap', () => {
  it('[FR-MEDIA-185] should match two quick taps at one place only', () => {
    expect(isDoubleTap(tap(50, 50, 1000), tap(60, 55, 1200))).toBe(true);
    expect(isDoubleTap(tap(50, 50, 1000), tap(60, 55, 1500))).toBe(false);
    expect(isDoubleTap(tap(50, 50, 1000), tap(150, 50, 1100))).toBe(false);
    expect(isDoubleTap(null, tap(50, 50, 1000))).toBe(false);
  });
});

describe('stroke under a second finger', () => {
  it('[FR-MEDIA-170] should drop a stroke that is young or short', () => {
    expect(keepStroke(100, 40)).toBe(false);
    expect(keepStroke(500, 4)).toBe(false);
    expect(keepStroke(500, 40)).toBe(true);
  });
});
