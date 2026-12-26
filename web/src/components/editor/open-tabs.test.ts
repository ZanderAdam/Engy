import { describe, it, expect } from 'vitest';
import {
  canGoBack,
  canGoForward,
  closeOtherTabs,
  closeTab,
  closeTabsToRight,
  emptyTabsState,
  navigateBack,
  navigateForward,
  openTab,
  type TabsState,
  replaceActiveTab,
} from './open-tabs';

function open(paths: string[]): TabsState {
  return paths.reduce((state, p) => openTab(state, p), emptyTabsState);
}

describe('open-tabs', () => {
  describe('openTab', () => {
    it('should add a tab and make it active', () => {
      const state = openTab(emptyTabsState, 'a.ts');
      expect(state.tabs).toEqual(['a.ts']);
      expect(state.active).toBe('a.ts');
      expect(state.history).toEqual(['a.ts']);
      expect(state.historyIndex).toBe(0);
    });

    it('should not duplicate an already-open tab but re-activate it', () => {
      const state = openTab(open(['a.ts', 'b.ts']), 'a.ts');
      expect(state.tabs).toEqual(['a.ts', 'b.ts']);
      expect(state.active).toBe('a.ts');
    });

    it('should collapse consecutive navigations to the same file in history', () => {
      const state = openTab(openTab(emptyTabsState, 'a.ts'), 'a.ts');
      expect(state.history).toEqual(['a.ts']);
      expect(state.historyIndex).toBe(0);
    });

    it('should truncate forward history when opening after navigating back', () => {
      const back = navigateBack(open(['a.ts', 'b.ts', 'c.ts']));
      const state = openTab(back, 'd.ts');
      expect(state.history).toEqual(['a.ts', 'b.ts', 'd.ts']);
      expect(state.historyIndex).toBe(2);
      expect(state.active).toBe('d.ts');
    });
  });

  describe('closeTab', () => {
    it('should be a no-op for an unopened path', () => {
      const state = open(['a.ts']);
      expect(closeTab(state, 'missing.ts')).toBe(state);
    });

    it('should focus the right neighbour when closing the active tab', () => {
      const state = closeTab(open(['a.ts', 'b.ts', 'c.ts']), 'c.ts');
      // c was active; no right neighbour, so fall back to the left.
      expect(state.active).toBe('b.ts');
      expect(state.tabs).toEqual(['a.ts', 'b.ts']);
    });

    it('should pick the new right neighbour when closing a middle active tab', () => {
      let state = open(['a.ts', 'b.ts', 'c.ts']);
      state = openTab(state, 'b.ts');
      state = closeTab(state, 'b.ts');
      expect(state.active).toBe('c.ts');
    });

    it('should keep active untouched when closing a different tab', () => {
      const state = closeTab(open(['a.ts', 'b.ts']), 'a.ts');
      expect(state.active).toBe('b.ts');
      expect(state.tabs).toEqual(['b.ts']);
    });

    it('should clear active when the last tab is closed', () => {
      const state = closeTab(open(['a.ts']), 'a.ts');
      expect(state.active).toBeNull();
      expect(state.tabs).toEqual([]);
    });

    it('should prune closed files from history', () => {
      const state = closeTab(open(['a.ts', 'b.ts', 'c.ts']), 'b.ts');
      expect(state.history).not.toContain('b.ts');
    });

    it('should keep historyIndex pointing at the active tab after closing the active one', () => {
      const state = closeTab(open(['a.ts', 'b.ts', 'c.ts']), 'c.ts');
      expect(state.history[state.historyIndex]).toBe(state.active);
    });
  });

  describe('navigation', () => {
    it('should report no back/forward on a fresh state', () => {
      expect(canGoBack(emptyTabsState)).toBe(false);
      expect(canGoForward(emptyTabsState)).toBe(false);
    });

    it('should go back and forward across history', () => {
      const state = open(['a.ts', 'b.ts', 'c.ts']);
      expect(canGoBack(state)).toBe(true);
      expect(canGoForward(state)).toBe(false);

      const back = navigateBack(state);
      expect(back.active).toBe('b.ts');
      expect(canGoForward(back)).toBe(true);

      const fwd = navigateForward(back);
      expect(fwd.active).toBe('c.ts');
    });

    it('should skip closed tabs when navigating back', () => {
      let state = open(['a.ts', 'b.ts', 'c.ts']);
      state = closeTab(state, 'b.ts'); // active becomes c.ts
      const back = navigateBack(state);
      expect(back.active).toBe('a.ts');
    });

    it('should be a no-op at history boundaries', () => {
      const state = open(['a.ts']);
      expect(navigateBack(state)).toBe(state);
      expect(navigateForward(state)).toBe(state);
    });
  });

  describe('closeOtherTabs', () => {
    it('[FR-EDITOR-180] should keep only the anchor tab and make it active', () => {
      const state = closeOtherTabs(open(['a.ts', 'b.ts', 'c.ts']), 'b.ts');
      expect(state.tabs).toEqual(['b.ts']);
      expect(state.active).toBe('b.ts');
      expect(state.history).toEqual(['b.ts']);
      expect(state.historyIndex).toBe(0);
    });

    it('[FR-EDITOR-180] should return the same state when the anchor is the only tab', () => {
      const state = open(['a.ts']);
      expect(closeOtherTabs(state, 'a.ts')).toBe(state);
    });

    it('[FR-EDITOR-180] should return the same state for an unknown anchor', () => {
      const state = open(['a.ts', 'b.ts']);
      expect(closeOtherTabs(state, 'x.ts')).toBe(state);
    });
  });

  describe('closeTabsToRight', () => {
    it('[FR-EDITOR-180] should drop tabs after the anchor and keep a surviving active tab', () => {
      const state = closeTabsToRight(openTab(open(['a.ts', 'b.ts', 'c.ts']), 'a.ts'), 'b.ts');
      expect(state.tabs).toEqual(['a.ts', 'b.ts']);
      expect(state.active).toBe('a.ts');
      expect(state.history).not.toContain('c.ts');
      expect(state.history[state.historyIndex]).toBe('a.ts');
    });

    it('[FR-EDITOR-180] should move focus to the anchor when the active tab is closed', () => {
      const state = closeTabsToRight(open(['a.ts', 'b.ts', 'c.ts']), 'a.ts');
      expect(state.tabs).toEqual(['a.ts']);
      expect(state.active).toBe('a.ts');
    });

    it('[FR-EDITOR-180] should return the same state when the anchor is the last tab', () => {
      const state = open(['a.ts', 'b.ts']);
      expect(closeTabsToRight(state, 'b.ts')).toBe(state);
    });
  });
});

describe('replaceActiveTab', () => {
  const two = openTab(openTab(emptyTabsState, 'a.png'), 'b.png');

  it('should put the file in the place of the active tab', () => {
    const next = replaceActiveTab(two, 'c.png');

    expect(next.tabs).toEqual(['a.png', 'c.png']);
    expect(next.active).toBe('c.png');
    expect(next.history).toEqual(['a.png', 'c.png']);
  });

  it('should move to the tab of an open file and close the active one', () => {
    const next = replaceActiveTab(two, 'a.png');

    expect(next.tabs).toEqual(['a.png']);
    expect(next.active).toBe('a.png');
  });
});
