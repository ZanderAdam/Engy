// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NonceProvider } from '@/contexts/nonce-context';
import { LivePageView } from './live-page-view';
import { FileContentPreview } from './file-content-preview';

describe('LivePageView', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  function render(
    content: string,
    options: { nonce?: string; onSave?: (next: string) => void; format?: 'html' | 'mdx' } = {},
  ) {
    const format = options.format ?? 'html';
    const view = createElement(LivePageView, {
      content,
      onSave: options.onSave ?? (() => {}),
      fileName: `report.${format}`,
      format,
    });
    act(() => root.render(createElement(NonceProvider, { nonce: options.nonce }, view)));
  }

  function settle(check: () => void) {
    return vi.waitFor(
      async () => {
        await act(async () => {});
        check();
      },
      { timeout: 5000 },
    );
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
    it('[FR-EDITOR-350] should render the page in a sandboxed iframe without same-origin access', () => {
      render('<h1>Report</h1>');
      expect(iframe()?.getAttribute('sandbox')).toBe(
        'allow-scripts allow-popups allow-popups-to-escape-sandbox',
      );
      expect(iframe()?.getAttribute('srcdoc')).toContain('<h1>Report</h1>');
    });

    it('[FR-EDITOR-360] should stamp the page nonce on the document scripts', () => {
      render('<script>draw()</script>', { nonce: 'n0nce' });
      const doc = new DOMParser().parseFromString(iframe()!.getAttribute('srcdoc')!, 'text/html');
      expect(doc.querySelector('script')?.getAttribute('nonce')).toBe('n0nce');
    });
  });

  describe('source toggle', () => {
    it('[FR-EDITOR-350] should switch to the editable source and back to the page', () => {
      render('<h1>Report</h1>');
      clickToggle('View source');
      expect(iframe()).toBeNull();
      expect(container.querySelector('textarea')?.value).toBe('<h1>Report</h1>');
      clickToggle('View page');
      expect(iframe()).not.toBeNull();
    });

    it('[FR-EDITOR-350] should save a source edit and show it in the page before the file reloads', () => {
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

  describe('mdx', () => {
    it('[FR-EDITOR-400] should render compiled MDX in the sandboxed frame', async () => {
      render('# Hello\n\nexport const n = 2\n\nTwo is {n}.', { format: 'mdx', nonce: 'n0nce' });
      await settle(() => expect(iframe()).not.toBeNull());
      const doc = new DOMParser().parseFromString(iframe()!.getAttribute('srcdoc')!, 'text/html');
      expect(iframe()?.getAttribute('sandbox')).not.toContain('allow-same-origin');
      expect(doc.querySelector('script[type="importmap"]')?.getAttribute('nonce')).toBe('n0nce');
      expect(doc.querySelector('script[type="module"]')?.textContent).toContain('MDXContent');
    });

    it('[FR-EDITOR-400] should show the compile error instead of the page', async () => {
      render('# Hello\n\n<Box', { format: 'mdx', nonce: 'n0nce' });
      await settle(() => expect(container.textContent).toContain('Failed to render report.mdx'));
      expect(container.textContent).toContain('3:5: Unexpected end of file');
      expect(iframe()).toBeNull();
    });
  });

  describe('FileContentPreview', () => {
    function renderPreview(livePages: boolean, fileName = 'report.html') {
      const props: ComponentProps<typeof FileContentPreview> = {
        kind: 'text',
        fileName,
        image: { isLoading: false, error: null },
        fileLoading: false,
        fileError: null,
        textContent: '<h1>Report</h1>',
        textKey: fileName,
        onSaveText: () => {},
        livePages,
        children: null,
      };
      act(() => root.render(createElement(FileContentPreview, props)));
    }

    it('[FR-EDITOR-350] should open an .html text file in the page view in docs', () => {
      renderPreview(true);
      expect(iframe()?.getAttribute('srcdoc')).toContain('<h1>Report</h1>');
    });

    it('[FR-EDITOR-350] should show .html as source text outside docs', () => {
      renderPreview(false);
      expect(iframe()).toBeNull();
      expect(container.querySelector('textarea')?.value).toBe('<h1>Report</h1>');
    });

    it('[FR-EDITOR-400] should show .mdx as source text outside docs', () => {
      renderPreview(false, 'guide.mdx');
      expect(iframe()).toBeNull();
      expect(container.querySelector('textarea')?.value).toBe('<h1>Report</h1>');
    });
  });
});
