// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MobileOverlayProvider,
  useMobileOverlay,
} from '@/components/layout/mobile-overlay-context';
import type { DocDockHandle } from './doc-dock-manager';
import { useDocDockHandlers } from './use-doc-dock-handlers';

describe('useDocDockHandlers', () => {
  const openDoc = vi.fn();
  const dockRef = { current: { openDoc } as unknown as DocDockHandle };
  let root: ReturnType<typeof createRoot>;
  let handlers: ReturnType<typeof useDocDockHandlers>;
  let drawer: ReturnType<typeof useMobileOverlay>;

  function Probe({ onRender }: { onRender: (h: typeof handlers, d: typeof drawer) => void }) {
    onRender(useDocDockHandlers(dockRef), useMobileOverlay());
    return null;
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    openDoc.mockClear();
    root = createRoot(document.createElement('div'));
    const probe = createElement(Probe, {
      onRender: (h, d) => {
        handlers = h;
        drawer = d;
      },
    });
    act(() => root.render(createElement(MobileOverlayProvider, null, probe)));
    act(() => drawer.openOverlay('files'));
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  it('[FR-EDITOR-430] should open the picked file and close the files drawer', () => {
    act(() => handlers.onSelectFile('/docs/a.md'));
    expect(openDoc).toHaveBeenCalledWith('/docs/a.md');
    expect(drawer.overlay).toBeNull();
  });

  it('[FR-EDITOR-430] should keep the drawer open when no file is picked', () => {
    act(() => handlers.onSelectFile(''));
    expect(openDoc).not.toHaveBeenCalled();
    expect(drawer.overlay).toBe('files');
  });

  it('[FR-EDITOR-430] should leave another open overlay alone', () => {
    act(() => drawer.openOverlay('terminal'));
    act(() => handlers.onSelectFile('/docs/a.md'));
    expect(drawer.overlay).toBe('terminal');
  });
});
