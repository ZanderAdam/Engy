// @vitest-environment jsdom
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileTree } from '@/components/file-tree';
import { DocOutline } from '@/components/docs/doc-outline-view';
import { MobileFilesToggle } from './mobile-files-toggle';
import { TabContext, type TabContextValue } from '@/components/tabs/tab-context';
import { MobileOverlayProvider, useMobileOverlay } from './mobile-overlay-context';
import { ThreePanelLayout } from './three-panel-layout';

const FILES = ['guide/intro.md', 'guide/setup.md', 'notes/todo.md'].map((path) => ({
  path,
  mtime: 0,
}));
const scrollTo = vi.fn();

function FilesPage() {
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  return createElement(ThreePanelLayout, {
    isMobile: true,
    left: { defaultWidth: 256, minWidth: 180 },
    leftContent: createElement(
      'div',
      null,
      createElement(FileTree, { files: FILES, selectedFile, onSelectFile: setSelectedFile }),
      createElement(DocOutline, {
        outline: { headings: [{ id: 'h1', level: 1, text: 'First heading' }], scrollTo },
      }),
    ),
    centerContent: createElement(
      'div',
      null,
      createElement('output', { id: 'selected' }, selectedFile),
      createElement('button', { onClick: () => setSelectedFile('notes/todo.md') }, 'Open todo'),
    ),
  });
}

let mobileOverlay: ReturnType<typeof useMobileOverlay>;

function OverlayProbe({ onRender }: { onRender: (value: typeof mobileOverlay) => void }) {
  onRender(useMobileOverlay());
  return null;
}

function App({ showPage, isTabActive }: { showPage: boolean; isTabActive: boolean }) {
  return createElement(
    TabContext.Provider,
    { value: { tabId: 'tab', virtualPath: '/', isActive: isTabActive } as TabContextValue },
    createElement(
      MobileOverlayProvider,
      null,
      createElement(OverlayProbe, {
        onRender: (value) => {
          mobileOverlay = value;
        },
      }),
      createElement(MobileFilesToggle),
      showPage && createElement(FilesPage),
    ),
  );
}

describe('mobile files drawer', () => {
  let container: HTMLDivElement;
  let root: Root;

  function render(showPage = true, isTabActive = true) {
    act(() => root.render(createElement(App, { showPage, isTabActive })));
  }

  function toggle() {
    return document.querySelector<HTMLElement>('[aria-label="Toggle files"]');
  }

  function drawer() {
    return document.querySelector<HTMLElement>('[role="dialog"]');
  }

  function isDrawerOpen() {
    return !!drawer() && !drawer()!.hasAttribute('inert');
  }

  function findByText(text: string) {
    return [...document.querySelectorAll<HTMLElement>('span, button')].find(
      (el) => el.textContent === text,
    );
  }

  function tap(text: string) {
    const element = findByText(text);
    if (!element) throw new Error(`"${text}" was not found`);
    act(() => element.click());
  }

  function openDrawer() {
    act(() => toggle()!.click());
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
    scrollTo.mockClear();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    render();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('[FR-EDITOR-430] should stay open for a folder and close after a file pick', () => {
    openDrawer();
    tap('guide');
    expect(isDrawerOpen()).toBe(true);
    tap('intro.md');
    expect(isDrawerOpen()).toBe(false);
    expect(document.getElementById('selected')!.textContent).toBe('guide/intro.md');
  });

  it('[FR-EDITOR-430] should close when the active file is picked again', () => {
    openDrawer();
    tap('guide');
    tap('intro.md');
    openDrawer();
    tap('intro.md');
    expect(isDrawerOpen()).toBe(false);
  });

  it('[FR-EDITOR-430] should scroll to a picked heading and close', () => {
    openDrawer();
    tap('First heading');
    expect(scrollTo).toHaveBeenCalledWith('h1');
    expect(isDrawerOpen()).toBe(false);
  });

  it('[FR-EDITOR-440] should keep folders open and open the folder of the active file', () => {
    openDrawer();
    tap('guide');
    tap('intro.md');
    tap('Open todo');
    openDrawer();
    expect(findByText('setup.md')).toBeDefined();
    expect(findByText('todo.md')).toBeDefined();
  });

  it('[FR-EDITOR-440] should keep the filter after a pick', () => {
    openDrawer();
    const input = drawer()!.querySelector('input')!;
    act(() => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setValue.call(input, 'todo');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(findByText('guide')).toBeUndefined();
    act(() => mobileOverlay.closeFiles());
    openDrawer();
    expect(drawer()!.querySelector('input')!.value).toBe('todo');
  });

  it('[FR-EDITOR-450] should not close another open overlay', () => {
    act(() => mobileOverlay.openOverlay('terminal'));
    act(() => mobileOverlay.closeFiles());
    expect(mobileOverlay.overlay).toBe('terminal');
  });

  it('[FR-EDITOR-450] should hide while its Engy tab is in the background', () => {
    openDrawer();
    render(true, false);
    expect(isDrawerOpen()).toBe(false);
    render(true, true);
    expect(isDrawerOpen()).toBe(true);
  });

  it('[FR-EDITOR-450] should show the toggle only while the page has a files panel', () => {
    expect(toggle()).not.toBeNull();
    render(false);
    expect(toggle()).toBeNull();
  });

  it('[FR-EDITOR-450] should close on the Android back gesture', () => {
    const watchers: { onclose: (() => void) | null; destroy: () => void }[] = [];
    vi.stubGlobal(
      'CloseWatcher',
      class {
        onclose: (() => void) | null = null;
        destroy = vi.fn();
        constructor() {
          watchers.push(this);
        }
      },
    );
    openDrawer();
    expect(watchers).toHaveLength(1);
    act(() => watchers[0].onclose?.());
    expect(isDrawerOpen()).toBe(false);
    expect(watchers[0].destroy).toHaveBeenCalled();
  });

  it('[FR-EDITOR-450] should start closed after the user leaves and returns', () => {
    openDrawer();
    render(false);
    render(true);
    expect(isDrawerOpen()).toBe(false);
  });

  it('[FR-EDITOR-450] should close on Escape and on the back button', () => {
    openDrawer();
    act(() => {
      drawer()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(isDrawerOpen()).toBe(false);
    openDrawer();
    act(() => document.querySelector<HTMLElement>('[aria-label="Close files"]')!.click());
    expect(isDrawerOpen()).toBe(false);
  });
});
