// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MediaThread } from '@/lib/media-feedback';
import { GalleryPanel } from './gallery-panel';

vi.mock('./use-send-media', () => ({
  useSendMedia: () => ({ send: vi.fn(), sending: false, target: null }),
}));

function thread(path: string, text: string): MediaThread {
  return {
    id: path,
    documentPath: `media:///d/${path}`,
    resolved: false,
    comments: [{ id: text, userId: 'me', text }],
  } as MediaThread;
}

describe('GalleryPanel', () => {
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));

  afterEach(() => act(() => root.render(null)));

  function render(compact: boolean) {
    const done = () => Promise.resolve(true);
    act(() =>
      root.render(
        createElement(GalleryPanel, {
          compact,
          items: [{ dir: '/d', path: 'a.png', version: 1 }],
          threads: [thread('a.png', 'too dark'), thread('b.png', 'too small')],
          actions: { add: done, reply: done, resolve: done, unresolve: done, remove: done },
          openComments: 1,
          onOpen: () => {},
          onExpand: () => {},
          onClear: () => {},
        }),
      ),
    );
  }

  const composer = () =>
    container.querySelector('textarea[aria-label="Comment on the whole file"]');

  it('[FR-MEDIA-210] should show the comments of the one selected item and a box for more', () => {
    render(false);

    expect(container.textContent).toContain('too dark');
    expect(container.textContent).not.toContain('too small');
    expect(composer()).not.toBeNull();
  });

  it('should keep the comment box when the layout changes to a phone', () => {
    render(false);
    const before = composer();

    render(true);

    expect(composer()).toBe(before);
  });
});
