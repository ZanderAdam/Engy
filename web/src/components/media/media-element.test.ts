// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MediaElement } from './media-element';
import { render } from './test-render';

let intersect: (isIntersecting: boolean) => void = () => {};

class FakeIntersectionObserver {
  constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) {
    intersect = (isIntersecting) => callback([{ isIntersecting }]);
  }
  observe() {}
  disconnect() {}
}

const props: ComponentProps<typeof MediaElement> = {
  url: '/file?v=1',
  kind: 'video',
  name: 'a.mp4',
  style: {},
  onSize: () => {},
  onVideo: () => {},
};

beforeAll(() => vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver));
afterAll(() => vi.unstubAllGlobals());

let unmount: (() => void) | undefined;
let pause: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
});
afterEach(() => {
  unmount?.();
  pause.mockRestore();
});

describe('MediaElement', () => {
  it('[FR-MEDIA-130] should pause the video when its panel is hidden', () => {
    unmount = render(createElement(MediaElement, props)).unmount;

    act(() => intersect(true));
    expect(pause).not.toHaveBeenCalled();
    act(() => intersect(false));
    expect(pause).toHaveBeenCalledOnce();
  });

  it('should load again for a new version after a failure', () => {
    const view = render(createElement(MediaElement, props));
    unmount = view.unmount;
    act(() => {
      view.container.querySelector('video')!.dispatchEvent(new Event('error'));
    });
    expect(view.container.textContent).toContain('Failed to load video');

    view.rerender(createElement(MediaElement, { ...props, url: '/file?v=2' }));

    expect(view.container.querySelector('video')?.getAttribute('src')).toContain('v=2');
  });
});
