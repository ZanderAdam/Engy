// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MediaViewer } from './media-viewer';
import { render } from './test-render';

const screen = vi.hoisted(() => ({ compact: false }));

vi.mock('./use-element-size', () => ({
  useElementSize: () => [null, () => {}],
  useIsCompact: () => screen.compact,
}));
vi.mock('./use-media-session', () => ({
  useMediaSession: () => ({ ready: false, renew: async () => true }),
}));
vi.mock('./use-media-marks', () => ({
  useMediaMarks: () => ({ marks: [], ready: true, add() {}, undo() {}, clear() {} }),
}));
vi.mock('./use-send-media', () => ({
  useSendMedia: () => ({ send: async () => true, sending: false }),
}));
vi.mock('./use-media-comments', () => {
  const thread = {
    id: 't',
    documentPath: 'media:///repo/a.png',
    resolved: false,
    comments: [{ id: 'c', text: 'look', userId: 'local-user', sentAt: null, createdAt: null }],
  };
  return { useMediaComments: () => ({ threads: [thread] }) };
});

class FakeResizeObserver {
  observe() {}
  disconnect() {}
}

beforeAll(() => vi.stubGlobal('ResizeObserver', FakeResizeObserver));
afterAll(() => vi.unstubAllGlobals());

let unmount: (() => void) | undefined;
afterEach(() => {
  unmount?.();
  screen.compact = false;
});

const viewer = (props: Partial<ComponentProps<typeof MediaViewer>> = {}) =>
  createElement(MediaViewer, { media: { dir: '/repo', path: 'a.png' }, ...props });

function open(element = viewer()) {
  const view = render(element);
  unmount = view.unmount;
  const button = (label: string) =>
    view.container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  const click = (label: string) => act(() => button(label).click());
  return { ...view, button, click };
}

function type(field: HTMLTextAreaElement, text: string) {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    setter.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('MediaViewer', () => {
  it('[FR-MEDIA-110] should keep a half-typed reply when the comments close', () => {
    const view = open();
    const reply = () =>
      view.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Reply"]')!;
    type(reply(), 'half');

    view.click('Comments');
    view.click('Comments');

    expect(reply().value).toBe('half');
  });

  it('[FR-MEDIA-110] should keep a half-typed reply when the layout turns compact', () => {
    const view = open();
    const reply = () =>
      view.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Reply"]')!;
    type(reply(), 'half');

    screen.compact = true;
    view.rerender(viewer());

    expect(reply().value).toBe('half');
  });

  it('[FR-MEDIA-120] should keep the tool and colour for a viewer that replaces this one', () => {
    const first = open();
    first.click('Pen');
    first.click('Green');
    first.unmount();

    const second = open(viewer({ media: { dir: '/repo', path: 'b.png' } }));

    expect(second.button('Pen').getAttribute('aria-pressed')).toBe('true');
    expect(second.button('Green').getAttribute('aria-pressed')).toBe('true');
  });

  it('[FR-MEDIA-160] should show the tools at the bottom only in the compact layout', () => {
    const wide = open();
    expect(wide.button('More')).toBeNull();
    wide.unmount();

    screen.compact = true;
    const phone = open();

    expect(phone.button('More')).not.toBeNull();
    const bars = phone.container.firstElementChild!.children;
    expect(bars[bars.length - 1].textContent).toContain('Send');
  });
});
