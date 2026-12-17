// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ThreePanelLayout } from './three-panel-layout';
import { usePanelMaximize, useShowCenter } from './panel-maximize-context';
import { runShortcut } from '@/lib/shortcuts/dispatcher';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= NoopResizeObserver as unknown as typeof ResizeObserver;

const offsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!;

const RIGHT = { defaultWidth: 480, minWidth: 240, storageKey: 'test-terminal-width' };

function MaximizeProbe() {
  const maximize = usePanelMaximize();
  if (!maximize) return createElement('span', { id: 'no-maximize' });
  return createElement(
    'button',
    { id: 'maximize', onClick: maximize.toggle },
    maximize.maximized ? 'restore' : 'maximize',
  );
}

function CenterProbe() {
  const showCenter = useShowCenter();
  return createElement('button', { id: 'center', onClick: () => showCenter?.() });
}

function Layout({
  maximizable = true,
  withLeft = false,
}: {
  maximizable?: boolean;
  withLeft?: boolean;
}) {
  const [collapsed, setCollapsed] = useState(false);
  return createElement(
    'div',
    null,
    createElement('button', { id: 'collapse', onClick: () => setCollapsed(true) }),
    createElement(ThreePanelLayout, {
      right: RIGHT,
      left: withLeft ? { defaultWidth: 256, minWidth: 180 } : undefined,
      leftContent: createElement('nav', { id: 'left' }),
      rightCollapsed: collapsed,
      onRightCollapsedChange: setCollapsed,
      rightShortcut: 'toggleTerminal',
      rightMaximizeShortcut: maximizable ? 'toggleTerminalMaximize' : undefined,
      centerContent: createElement(CenterProbe),
      rightContent: createElement(MaximizeProbe),
    }),
  );
}

describe('ThreePanelLayout', () => {
  let container: HTMLDivElement;
  let root: Root;

  function render(maximizable = true, withLeft = false) {
    act(() => root.render(createElement(Layout, { maximizable, withLeft })));
  }

  function click(id: string) {
    act(() => document.getElementById(id)!.click());
  }

  function centerColumn(): HTMLElement {
    return document.getElementById('center')!.parentElement!;
  }

  function rightHost(): HTMLElement {
    return document.getElementById('maximize')!.parentElement!;
  }

  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get: () => 1200,
    });
    localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', offsetWidth);
    act(() => root.unmount());
    container.remove();
  });

  describe('maximize right panel', () => {
    it('[FR-TERMINAL-2340] should hide the center column and let the right panel fill the width', () => {
      render();
      expect(centerColumn().classList.contains('hidden')).toBe(false);
      expect(rightHost().style.width).toBe('480px');

      click('maximize');

      expect(centerColumn().classList.contains('hidden')).toBe(true);
      expect(rightHost().style.width).toBe('');
      expect(rightHost().className).toContain('flex-1');
      expect(document.querySelector('[role="separator"]')).toBeNull();
    });

    it('[FR-TERMINAL-2340] should restore the stored width when toggled back', () => {
      render();
      click('maximize');
      click('maximize');

      expect(centerColumn().classList.contains('hidden')).toBe(false);
      expect(rightHost().style.width).toBe('480px');
    });

    it('[FR-TERMINAL-2340] should toggle with the maximize shortcut', () => {
      render();
      act(() => {
        runShortcut('toggleTerminalMaximize');
      });
      expect(centerColumn().classList.contains('hidden')).toBe(true);
    });

    it('[FR-TERMINAL-2340] should show the center column while the right panel is collapsed', () => {
      render();
      click('maximize');
      click('collapse');

      expect(centerColumn().classList.contains('hidden')).toBe(false);
    });

    it('[FR-TERMINAL-2340] should expand a collapsed right panel maximized', () => {
      render();
      click('collapse');
      act(() => {
        runShortcut('toggleTerminalMaximize');
      });

      expect(centerColumn().classList.contains('hidden')).toBe(true);
      expect(rightHost().style.width).toBe('');
    });

    it('[FR-TERMINAL-2340] should show the center column when center content asks for it', () => {
      render();
      click('maximize');
      click('center');

      expect(centerColumn().classList.contains('hidden')).toBe(false);
      expect(rightHost().style.width).toBe('480px');
    });

    it('[FR-TERMINAL-2340] should keep the maximized state across a reload', () => {
      render();
      click('maximize');
      act(() => root.unmount());

      root = createRoot(container);
      render();

      expect(centerColumn().classList.contains('hidden')).toBe(true);
    });

    it('[FR-TERMINAL-2340] should hide the left panel too while maximized', () => {
      render(true, true);
      expect(document.getElementById('left')).not.toBeNull();

      click('maximize');

      expect(document.getElementById('left')).toBeNull();
    });

    it('should offer no maximize control when the layout does not opt in', () => {
      render(false);
      expect(document.getElementById('no-maximize')).not.toBeNull();
    });
  });
});
