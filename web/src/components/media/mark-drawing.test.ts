import { describe, expect, it } from 'vitest';
import type { MediaThread } from '@/lib/media-feedback';
import {
  arrowHead,
  boxRect,
  isShownAt,
  markPixels,
  markSize,
  pinAt,
  pinsFor,
  toFraction,
  toPixels,
} from './mark-drawing';

const size = { width: 800, height: 400 };

describe('mark geometry', () => {
  it('[FR-MEDIA-120] should map fractions to any drawn size and back', () => {
    const point = { x: 0.25, y: 0.5 };
    expect(toPixels(point, size)).toEqual({ x: 200, y: 200 });
    expect(toFraction({ x: 200, y: 200 }, size)).toEqual(point);
    expect(markPixels(0.01, size)).toBe(8);
  });

  it('[FR-MEDIA-120] should size a new mark by what the user sees, within limits', () => {
    expect(markSize('pen', size, 0.5)).toBe(0.01);
    expect(markSize('text', size, 0.5)).toBe(0.045);
    expect(markSize('pen', size, 100)).toBe(0.002);
  });

  it('[FR-MEDIA-120] should put the arrow wings behind the tip', () => {
    const [left, right] = arrowHead({ x: 0, y: 0 }, { x: 100, y: 0 }, 10);
    expect(left.x).toBeCloseTo(91.34, 1);
    expect(left.y).toBeCloseTo(-5);
    expect(right.y).toBeCloseTo(5);
  });

  it('[FR-MEDIA-120] should make a box from any two corners', () => {
    expect(boxRect({ x: 10, y: 20 }, { x: 4, y: 30 })).toEqual({
      x: 4,
      y: 20,
      width: 6,
      height: 10,
    });
  });
});

describe('time visibility', () => {
  it('[FR-MEDIA-130] should show a mark only within 0.15 s of the current time', () => {
    expect(isShownAt(3, 3.1)).toBe(true);
    expect(isShownAt(3, 3.2)).toBe(false);
    expect(isShownAt(undefined, undefined)).toBe(true);
  });

  it('[FR-MEDIA-130] should list only the pins of the current time', () => {
    const thread = (id: string, time: number): MediaThread => ({
      id,
      documentPath: 'media:///a.mp4',
      resolved: false,
      point: { x: 0.5, y: 0.5 },
      time,
      comments: [],
    });
    const numbers = new Map([
      ['a', 1],
      ['b', 2],
    ]);
    const pins = pinsFor([thread('a', 1), thread('b', 5)], numbers, 5);
    expect(pins.map((pin) => pin.number)).toEqual([2]);
    expect(pinAt(pins, { x: 405, y: 200 }, size, 11)?.threadId).toBe('b');
    expect(pinAt(pins, { x: 500, y: 200 }, size, 11)).toBeUndefined();
  });
});
