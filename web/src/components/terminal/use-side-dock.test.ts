// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSideDock } from './use-side-dock';

describe('useSideDock', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let dock: ReturnType<typeof useSideDock>;

  function Probe({ onRender }: { onRender: (value: ReturnType<typeof useSideDock>) => void }) {
    onRender(useSideDock());
    return null;
  }

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    root = createRoot(container);
    act(() =>
      root.render(
        createElement(Probe, {
          onRender: (value) => {
            dock = value;
          },
        }),
      ),
    );
  });

  afterEach(() => act(() => root.unmount()));

  describe('runInDock', () => {
    it('[FR-TERMINAL-2090] should start collapsed', () => {
      expect(dock.collapsed).toBe(true);
    });

    it('[FR-TERMINAL-2090] should expand a collapsed dock and run the action after it expands', () => {
      const ranWhileCollapsed: boolean[] = [];
      const action = vi.fn(() => ranWhileCollapsed.push(dock.collapsed));

      act(() => dock.runInDock(action));

      expect(dock.collapsed).toBe(false);
      expect(action).toHaveBeenCalledOnce();
      expect(ranWhileCollapsed).toEqual([false]);
    });

    it('[FR-TERMINAL-2090] should run the action at once when the dock is open', () => {
      act(() => dock.setCollapsed(false));
      const action = vi.fn();

      act(() => dock.runInDock(action));

      expect(action).toHaveBeenCalledOnce();
    });

    it('[FR-TERMINAL-2090] should run a queued action only once', () => {
      const action = vi.fn();
      act(() => dock.runInDock(action));

      act(() => dock.setCollapsed(true));
      act(() => dock.setCollapsed(false));

      expect(action).toHaveBeenCalledOnce();
    });
  });

  describe('runInDock with waitForMount', () => {
    let mobileDock: ReturnType<typeof useSideDock>;

    beforeEach(() => {
      act(() =>
        root.render(
          createElement(function MobileProbe() {
            mobileDock = useSideDock({ waitForMount: true });
            return null;
          }),
        ),
      );
    });

    it('[FR-TERMINAL-2230] should hold the action until the dock reports its terminals mounted', () => {
      const action = vi.fn();

      act(() => mobileDock.runInDock(action));
      expect(mobileDock.collapsed).toBe(false);
      expect(action).not.toHaveBeenCalled();

      act(() => mobileDock.markMounted());
      expect(action).toHaveBeenCalledOnce();
    });

    it('[FR-TERMINAL-2230] should wait for a new mount after the dock closes', () => {
      act(() => mobileDock.runInDock(vi.fn()));
      act(() => mobileDock.markMounted());
      act(() => mobileDock.setCollapsed(true));
      const action = vi.fn();

      act(() => mobileDock.runInDock(action));
      expect(action).not.toHaveBeenCalled();
      act(() => mobileDock.markMounted());
      expect(action).toHaveBeenCalledOnce();
    });
  });
});
