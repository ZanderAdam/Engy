import { describe, expect, it } from 'vitest';
import {
  doubleTapView,
  dragThreshold,
  fitView,
  pinchView,
  toScreen,
  toWorld,
  zoomAt,
} from './viewport';

const limits = { min: 0.1, max: 10 };
const view = { x: 30, y: -10, scale: 2 };

describe('viewport', () => {
  describe('zoomAt', () => {
    it('[FR-MEDIA-100] should keep the media point under the pointer', () => {
      const pointer = { x: 120, y: 80 };
      const zoomed = zoomAt(view, pointer, 1.5, limits);
      expect(zoomed.scale).toBe(3);
      expect(toScreen(zoomed, toWorld(view, pointer))).toEqual(pointer);
    });

    it('[FR-MEDIA-100] should stop at the scale limits and still keep the point', () => {
      const pointer = { x: 50, y: 50 };
      const zoomed = zoomAt(view, pointer, 100, limits);
      expect(zoomed.scale).toBe(limits.max);
      expect(toScreen(zoomed, toWorld(view, pointer))).toEqual(pointer);
      expect(zoomAt(view, pointer, 0.001, limits).scale).toBe(limits.min);
    });
  });

  describe('fitView', () => {
    it('[FR-MEDIA-100] should fit and centre the content in the container', () => {
      const fitted = fitView({ width: 1000, height: 500 }, { width: 520, height: 520 }, 10);
      expect(fitted).toEqual({ x: 10, y: 135, scale: 0.5 });
    });

    it('[FR-MEDIA-100] should scale small content up', () => {
      expect(fitView({ width: 10, height: 10 }, { width: 100, height: 100 }, 0).scale).toBe(10);
    });
  });

  describe('doubleTapView', () => {
    it('[FR-MEDIA-185] should zoom in at the point from fit, and go back', () => {
      const fitted = { x: 0, y: 0, scale: 0.5 };
      const point = { x: 100, y: 40 };
      const closer = doubleTapView(fitted, fitted, point, limits);
      expect(closer.scale).toBe(1.25);
      expect(toScreen(closer, toWorld(fitted, point))).toEqual(point);
      expect(doubleTapView(closer, fitted, point, limits)).toEqual(fitted);
    });
  });

  describe('dragThreshold', () => {
    it('[FR-MEDIA-100] should ask a finger to move further than a mouse', () => {
      expect(dragThreshold('mouse')).toBe(4);
      expect(dragThreshold('touch')).toBe(8);
    });
  });

  describe('pinchView', () => {
    it('[FR-MEDIA-100] should zoom by the spread and follow the middle of two fingers', () => {
      const next = pinchView(
        { x: 0, y: 0, scale: 1 },
        [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
        ],
        [
          { x: 0, y: 10 },
          { x: 20, y: 10 },
        ],
        limits,
      );
      expect(next.scale).toBe(2);
      expect(toScreen(next, { x: 5, y: 0 })).toEqual({ x: 10, y: 10 });
    });
  });
});
