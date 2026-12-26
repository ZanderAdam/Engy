// @vitest-environment jsdom
import { act, createElement, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocDockManager, type DocDockHandle } from './doc-dock-manager';
import type { DocScope } from './types';

const MENU_BUTTON = '[aria-label="Document tab actions"]';

describe('DocDockActions', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  function mountDock(isMobile: boolean) {
    vi.stubGlobal('matchMedia', () => ({
      matches: isMobile,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const dock = createRef<DocDockHandle>();
    act(() =>
      root.render(
        createElement(DocDockManager, {
          ref: dock,
          scope: { groupKey: 'doc-dock-actions-test' } as DocScope,
          repos: [],
          panelComponent: () => null,
          initialFile: null,
          onActiveFileChange: () => {},
          onOutlineChange: () => {},
        }),
      ),
    );
    for (const file of ['a.md', 'b.md', 'c.md', 'b.md']) act(() => dock.current?.openDoc(file));
    return dock;
  }

  function openTabs() {
    return [...container.querySelectorAll('.dv-tab')].map((tab) => tab.textContent);
  }

  function pressEnter(element: Element | null | undefined) {
    if (!element) throw new Error('Element to press was not found');
    act(() => {
      element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
  }

  function chooseAction(label: string) {
    pressEnter(container.querySelector(MENU_BUTTON));
    const items = [...document.querySelectorAll('[role="menuitem"]')];
    pressEnter(items.find((item) => item.textContent === label));
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    localStorage.clear();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it.each([
    ['Close', ['a.md', 'c.md']],
    ['Close others', ['b.md']],
    ['Close tabs to the right', ['a.md', 'b.md']],
    ['Close all tabs', []],
  ])('[FR-EDITOR-420] should apply "%s" to the active document on mobile', (label, remaining) => {
    mountDock(true);
    chooseAction(label);
    expect(openTabs()).toEqual(remaining);
  });

  it('[FR-EDITOR-420] should not show the menu on desktop', () => {
    mountDock(false);
    expect(openTabs()).toEqual(['a.md', 'b.md', 'c.md']);
    expect(container.querySelector(MENU_BUTTON)).toBeNull();
  });

  it('[FR-MEDIA-200] should open a gallery next to the documents and close it with its x', () => {
    const dock = mountDock(false);
    act(() => dock.current?.openDoc('shots/'));
    expect(openTabs()).toEqual(['a.md', 'b.md', 'c.md', 'shots']);

    const buttons = container.querySelectorAll<HTMLButtonElement>('[aria-label="Close document"]');
    act(() => buttons[buttons.length - 1].click());

    expect(openTabs()).toEqual(['a.md', 'b.md', 'c.md']);
  });

  it('[FR-MEDIA-200] should close the gallery of a deleted folder', () => {
    const dock = mountDock(false);
    act(() => dock.current?.openDoc('art/shots/'));
    act(() => dock.current?.closeDocsUnder('art'));

    expect(openTabs()).toEqual(['a.md', 'b.md', 'c.md']);
  });
});
