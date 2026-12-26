import { describe, expect, it } from 'vitest';
import {
  CELL_SIZE,
  clampView,
  itemsWithOriginal,
  layoutGallery,
  nearestToCenter,
  viewShowing,
  visibleItems,
  widthView,
} from './gallery-layout';

function files(...paths: string[]) {
  return paths.map((path) => ({ path, mtime: 1 }));
}

const many = files(...Array.from({ length: 100 }, (_, i) => `shot-${i}.png`));

describe('gallery layout', () => {
  describe('layoutGallery', () => {
    it('[FR-MEDIA-200] should group by subfolder with the folder itself first', () => {
      const layout = layoutGallery(files('b/2.png', 'z.png', 'a/1.png', 'a/3.png'), {
        width: 800,
        height: 600,
      });

      expect(layout.groups.map(({ folder, count }) => [folder, count])).toEqual([
        ['', 1],
        ['a', 2],
        ['b', 1],
      ]);
      expect(layout.items.map((item) => item.path)).toEqual([
        'z.png',
        'a/1.png',
        'a/3.png',
        'b/2.png',
      ]);
    });

    it('should order numbered names by their number', () => {
      const layout = layoutGallery(files('10.png', '2.png'), { width: 800, height: 600 });

      expect(layout.items.map((item) => item.path)).toEqual(['2.png', '10.png']);
    });

    it('should use more columns for a wide container than for a tall one', () => {
      const wide = layoutGallery(many, { width: 1600, height: 600 });
      const tall = layoutGallery(many, { width: 400, height: 900 });

      expect(wide.width).toBeGreaterThan(tall.width);
      expect(wide.width / wide.height).toBeCloseTo(1600 / 600, 0);
    });

    it('should be empty without files', () => {
      expect(layoutGallery([], { width: 800, height: 600 })).toEqual({
        items: [],
        groups: [],
        width: 0,
        height: 0,
      });
    });
  });

  describe('visibleItems', () => {
    const layout = layoutGallery(many, { width: 800, height: 800 });
    const container = { width: 500, height: 500 };

    it('should return only the items in the container', () => {
      const visible = visibleItems(layout, { x: 0, y: 0, scale: 1 }, container, 0);

      expect(visible.length).toBeGreaterThan(0);
      expect(visible.length).toBeLessThan(layout.items.length);
      expect(visible.every((item) => item.x < 500 && item.y < 500)).toBe(true);
    });

    it('should return every item when the whole canvas fits', () => {
      const scale = 500 / Math.max(layout.width, layout.height);

      expect(visibleItems(layout, { x: 0, y: 0, scale }, container, 0)).toHaveLength(100);
    });

    it('should follow the pan', () => {
      const visible = visibleItems(layout, { x: 0, y: -layout.height, scale: 1 }, container, 0);

      expect(visible).toHaveLength(0);
    });
  });

  describe('viewShowing', () => {
    const item = { path: 'a.png', mtime: 1, x: 1000, y: 0, width: CELL_SIZE, height: CELL_SIZE };
    const container = { width: 500, height: 500 };

    it('should pan by the smallest amount that shows the item', () => {
      expect(viewShowing(item, { x: 0, y: 0, scale: 1 }, container)).toEqual({
        x: 500 - 1000 - CELL_SIZE,
        y: 0,
        scale: 1,
      });
    });

    it('should keep the view when the item is already in it', () => {
      const view = { x: -900, y: 0, scale: 1 };

      expect(viewShowing(item, view, container)).toBe(view);
    });
  });

  describe('phone view', () => {
    const phone = { width: 390, height: 700 };
    const layout = layoutGallery(many, phone, 2);
    const start = widthView(layout.width, phone.width);

    it('[FR-MEDIA-240] should fill the width with two columns and start at the top', () => {
      expect(new Set(layout.items.map((item) => item.x)).size).toBe(2);
      expect(layout.width * start.scale).toBeCloseTo(phone.width - 16);
      expect(start.y).toBe(8);
    });

    it('should not move the start view', () => {
      expect(clampView(start, layout, phone, 0)).toEqual(start);
    });

    it('should stop the drag at the edges', () => {
      const above = clampView({ ...start, x: 100, y: 500 }, layout, phone, 0);
      const below = clampView({ ...start, y: -1e6 }, layout, phone, 100);

      expect(above).toEqual(start);
      expect(below.y).toBeCloseTo(phone.height - layout.height * start.scale - 100 - 8);
    });

    it('should pick the items in the middle of the container', () => {
      const [first] = nearestToCenter(layout.items, start, phone, 1);

      expect(first.y * start.scale).toBeLessThan(phone.height);
      expect(first.y).toBeGreaterThan(layout.items[0].y);
    });
  });

  describe('itemsWithOriginal', () => {
    const size = { width: 390, height: 700 };
    const images = layoutGallery(many, size, 2).items;
    const originals = (scale: number, pixelRatio: number, limit = 4) =>
      itemsWithOriginal(images, { view: { x: 0, y: 0, scale }, size, pixelRatio, limit });

    it.each([
      ['a phone at the start view', 0.75, 3, 0],
      ['a phone after a small zoom', 1, 3, 4],
      ['a desktop at 100%', 1, 1, 0],
      ['a dense desktop screen at 150%', 1.5, 2, 4],
      ['a desktop at 300%', 3, 1, 4],
    ])('[FR-MEDIA-270] should count the pixels of the screen: %s', (_, scale, ratio, count) => {
      expect(originals(scale, ratio)).toHaveLength(count);
    });

    it('[FR-MEDIA-270] should pick the images nearest to the middle', () => {
      const [first] = originals(1, 3, 1);

      expect(Math.abs(first.y + first.height / 2 - size.height / 2)).toBeLessThan(first.height);
    });
  });
});
