// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useScrollIntoView } from './use-scroll-into-view';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Probe({ message }: { message: string | null }) {
  const ref = useScrollIntoView<HTMLParagraphElement>(message);
  return message ? createElement('p', { ref }, message) : null;
}

describe('useScrollIntoView', () => {
  let container: HTMLDivElement;
  let root: Root;
  const scrollIntoView = vi.fn();

  beforeEach(() => {
    scrollIntoView.mockClear();
    Element.prototype.scrollIntoView = scrollIntoView;
    container = document.createElement('div');
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
  });

  describe('when the tracked value appears', () => {
    it('should scroll the element into view', () => {
      act(() => root.render(createElement(Probe, { message: null })));
      expect(scrollIntoView).not.toHaveBeenCalled();

      act(() => root.render(createElement(Probe, { message: 'Slug is already in use.' })));
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
    });
  });

  describe('when the tracked value stays the same', () => {
    it('should not scroll again', () => {
      act(() => root.render(createElement(Probe, { message: 'Slug is already in use.' })));
      act(() => root.render(createElement(Probe, { message: 'Slug is already in use.' })));
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
    });
  });
});
