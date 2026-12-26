import { describe, expect, it } from 'vitest';
import { layoutGallery } from './gallery-layout';
import {
  clickSelection,
  EMPTY_SELECTION,
  isOpenTap,
  moveSelection,
  selectAll,
  selectedInOrder,
  selectOnly,
} from './gallery-selection';

const order = ['a.png', 'b.png', 'c.png', 'd.png'];
const plain = { toggle: false, range: false };
const toggle = { toggle: true, range: false };
const range = { toggle: false, range: true };

describe('gallery selection', () => {
  describe('clickSelection', () => {
    it('should select one item on a plain click', () => {
      const selection = clickSelection(selectOnly('a.png'), order, 'c.png', plain);

      expect(selectedInOrder(selection, order)).toEqual(['c.png']);
    });

    it('should add and remove with the toggle key', () => {
      const added = clickSelection(selectOnly('a.png'), order, 'c.png', toggle);
      const removed = clickSelection(added, order, 'a.png', toggle);

      expect(selectedInOrder(added, order)).toEqual(['a.png', 'c.png']);
      expect(selectedInOrder(removed, order)).toEqual(['c.png']);
    });

    it('should select a range in list order in both directions', () => {
      const down = clickSelection(selectOnly('b.png'), order, 'd.png', range);
      const up = clickSelection(down, order, 'a.png', range);

      expect(selectedInOrder(down, order)).toEqual(['b.png', 'c.png', 'd.png']);
      expect(selectedInOrder(up, order)).toEqual(['a.png', 'b.png']);
    });

    it('should select one item for a range without a start', () => {
      const selection = clickSelection(EMPTY_SELECTION, order, 'c.png', range);

      expect(selectedInOrder(selection, order)).toEqual(['c.png']);
    });
  });

  it('[FR-MEDIA-250] should open on a second touch tap, not with a mouse or in multi-select', () => {
    const selection = selectOnly('a.png');

    expect(isOpenTap(selection, 'a.png', { touch: true, multi: false })).toBe(true);
    expect(isOpenTap(selection, 'b.png', { touch: true, multi: false })).toBe(false);
    expect(isOpenTap(selection, 'a.png', { touch: false, multi: false })).toBe(false);
    expect(isOpenTap(selection, 'a.png', { touch: true, multi: true })).toBe(false);
  });

  it('should select all and drop paths that left the list', () => {
    expect(selectedInOrder(selectAll(order), ['b.png', 'd.png'])).toEqual(['b.png', 'd.png']);
  });

  describe('moveSelection', () => {
    const files = order.map((path) => ({ path, mtime: 1 }));
    const { items } = layoutGallery(files, { width: 500, height: 600 });
    const move = (from: string, direction: 'left' | 'right' | 'up' | 'down') =>
      moveSelection(selectOnly(from), items, direction).focus;

    it('should move along the list with left and right', () => {
      expect(move('b.png', 'right')).toBe('c.png');
      expect(move('b.png', 'left')).toBe('a.png');
    });

    it('should move between rows with up and down', () => {
      expect(move('b.png', 'down')).toBe('d.png');
      expect(move('d.png', 'up')).toBe('b.png');
    });

    it('should stay on the edge item', () => {
      expect(move('a.png', 'left')).toBe('a.png');
      expect(move('a.png', 'up')).toBe('a.png');
    });

    it('should start on the first item without a selection', () => {
      expect(moveSelection(EMPTY_SELECTION, items, 'down').focus).toBe('a.png');
    });
  });
});
