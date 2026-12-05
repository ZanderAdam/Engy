// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NonceProvider } from '@/contexts/nonce-context';
import { HtmlFileView } from './html-file-view';
import { FileContentPreview } from './file-content-preview';

describe('HtmlFileView', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  function render(content: string, options: { nonce?: string; onSave?: (next: string) => void } = {}) {
    const view = createElement(HtmlFileView, {
      content,
      onSave: options.onSave ?? (() => {}),
      fileName: 'report.html',
    });
    act(() => root.render(createElement(NonceProvider, { nonce: options.nonce }, view)));
  }

  function iframe(): HTMLIFrameElement | null {
    return container.querySelector('iframe');
  }

  function clickToggle(label: string) {
    const button = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    if (!button) throw new Error(`No "${label}" button in: ${container.innerHTML}`);
    act(() => button.click());
  }

  function typeInto(textarea: HTMLTextAreaElement, value: string) {
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    act(() => {
      setValue.call(textarea, value);
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  describe('preview', () => {
    it('[FR-EDITOR-340] should render the page in a sandboxed iframe without same-origin access', () => {
      render('<h1>Report</h1>');
      expect(iframe()?.getAttribute('sandbox')).toBe(
        'allow-scripts allow-popups allow-popups-to-escape-sandbox',
      );
      expect(iframe()?.getAttribute('srcdoc')).toContain('<h1>Report</h1>');
    });

    it('[FR-EDITOR-350] should stamp the page nonce on the document scripts', () => {
      render('<script>draw()</script>', { nonce: 'n0nce' });
      const doc = new DOMParser().parseFromString(iframe()!.getAttribute('srcdoc')!, 'text/html');
      expect(doc.querySelector('script')?.getAttribute('nonce')).toBe('n0nce');
    });
  });

  describe('source toggle', () => {
    it('[FR-EDITOR-340] should switch to the editable source and back to the page', () => {
      render('<h1>Report</h1>');
      clickToggle('View source');
      expect(iframe()).toBeNull();
      expect(container.querySelector('textarea')?.value).toBe('<h1>Report</h1>');
      clickToggle('View page');
      expect(iframe()).not.toBeNull();
    });

    it('[FR-EDITOR-340] should save a source edit and show it in the page before the file reloads', () => {
      vi.useFakeTimers();
      const onSave = vi.fn();
      render('<h1>Old</h1>', { onSave });
      clickToggle('View source');
      typeInto(container.querySelector('textarea')!, '<h1>New</h1>');
      clickToggle('View page');
      expect(onSave).toHaveBeenCalledWith('<h1>New</h1>');
      expect(iframe()?.getAttribute('srcdoc')).toContain('<h1>New</h1>');
      clickToggle('View source');
      expect(container.querySelector('textarea')?.value).toBe('<h1>New</h1>');
    });
  });

  describe('FileContentPreview', () => {
    function renderPreview(renderHtml: boolean) {
      const props: ComponentProps<typeof FileContentPreview> = {
        kind: 'text',
        fileName: 'report.html',
        image: { isLoading: false, error: null },
        fileLoading: false,
        fileError: null,
        textContent: '<h1>Report</h1>',
        textKey: 'report.html',
        onSaveText: () => {},
        renderHtml,
        children: null,
      };
      act(() => root.render(createElement(FileContentPreview, props)));
    }

    it('[FR-EDITOR-340] should open an .html text file in the page view in docs', () => {
      renderPreview(true);
      expect(iframe()?.getAttribute('srcdoc')).toContain('<h1>Report</h1>');
    });

    it('[FR-EDITOR-340] should show .html as source text outside docs', () => {
      renderPreview(false);
      expect(iframe()).toBeNull();
      expect(container.querySelector('textarea')?.value).toBe('<h1>Report</h1>');
    });
  });
});
