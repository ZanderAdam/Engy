// @vitest-environment jsdom
import { afterEach, beforeAll, describe, it, expect, vi } from 'vitest';
import { preparePreviewHtml, routePreviewLinks } from './html-preview';

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

function scriptNonces(html: string): string[] {
  return [...parse(html).querySelectorAll('script')].map((s) => s.getAttribute('nonce') ?? '');
}

describe('html-preview', () => {
  describe('preparePreviewHtml', () => {
    it('[FR-EDITOR-350] should add the nonce to inline and external script tags', () => {
      const html = '<script>run()</script><SCRIPT src="https://cdn.example/lib.js"></SCRIPT>';
      const scripts = [...parse(preparePreviewHtml(html, 'abc')).querySelectorAll('script')];
      expect(scripts.map((s) => s.getAttribute('nonce'))).toEqual(['abc', 'abc', 'abc']);
      expect(scripts[2].getAttribute('src')).toBe('https://cdn.example/lib.js');
    });

    it('[FR-EDITOR-350] should leave a "<script" inside a script string intact', () => {
      const html = '<script>const tag = "<script>";</script>';
      const prepared = preparePreviewHtml(html, 'abc');
      expect(prepared).toContain('const tag = "<script>";');
      expect(scriptNonces(prepared)).toEqual(['abc', 'abc']);
    });

    it('[FR-EDITOR-360] should run the link router first and keep link hrefs as written', () => {
      const prepared = parse(preparePreviewHtml('<a href="#bottom">down</a>', 'abc'));
      expect(prepared.querySelector('script')?.textContent).toContain('addEventListener');
      expect(prepared.querySelector('a')?.getAttribute('href')).toBe('#bottom');
    });

    it('[FR-EDITOR-380] should put a script and network policy first in the head', () => {
      const html = '<head><meta http-equiv="Content-Security-Policy" content="script-src *"></head>';
      const head = parse(preparePreviewHtml(html, 'abc')).head;
      const policy = head.firstElementChild;
      expect(policy?.getAttribute('http-equiv')).toBe('Content-Security-Policy');
      const content = policy?.getAttribute('content') ?? '';
      expect(content).toContain("default-src 'none'");
      expect(content).toContain(
        "script-src 'unsafe-inline' https://cdn.jsdelivr.net https://unpkg.com https://cdnjs.cloudflare.com",
      );
      expect(head.children[1]?.tagName).toBe('SCRIPT');
    });

    it('should keep the doctype and the page content', () => {
      const html = '<!DOCTYPE html><html><head><title>R</title></head><body><h1>Hi</h1></body></html>';
      const prepared = preparePreviewHtml(html, 'abc');
      expect(prepared.startsWith('<!DOCTYPE html>')).toBe(true);
      expect(prepared).toContain('<title>R</title>');
      expect(prepared).toContain('<h1>Hi</h1>');
    });

    it('should return the html unchanged when the page has no nonce', () => {
      expect(preparePreviewHtml('<script>run()</script>', undefined)).toBe('<script>run()</script>');
    });
  });

  describe('routePreviewLinks', () => {
    beforeAll(() => routePreviewLinks());

    afterEach(() => {
      document.body.innerHTML = '';
      location.hash = '';
      vi.restoreAllMocks();
    });

    function click(href: string, onElement?: (event: MouseEvent) => void): MouseEvent {
      document.body.innerHTML = `<a href="${href}"><span>go</span></a>`;
      if (onElement) document.querySelector('a')!.addEventListener('click', onElement);
      const event = new MouseEvent('click', { bubbles: true, cancelable: true });
      document.querySelector('span')!.dispatchEvent(event);
      return event;
    }

    it('[FR-EDITOR-360] should open absolute http, https and protocol-relative links in a new tab', () => {
      const open = vi.spyOn(window, 'open').mockReturnValue(null);
      for (const href of ['https://example.com/a', ' HTTP://example.com/b', '//example.org/c']) {
        expect(click(href).defaultPrevented).toBe(true);
      }
      expect(open.mock.calls).toEqual([
        ['https://example.com/a', '_blank', 'noopener'],
        ['http://example.com/b', '_blank', 'noopener'],
        ['http://example.org/c', '_blank', 'noopener'],
      ]);
    });

    it('[FR-EDITOR-370] should scroll to an in-page anchor inside the frame', () => {
      const open = vi.spyOn(window, 'open').mockReturnValue(null);
      expect(click(' #bottom').defaultPrevented).toBe(true);
      expect(location.hash).toBe('#bottom');
      expect(open).not.toHaveBeenCalled();
    });

    it('should leave a click alone when the page already handled it', () => {
      const open = vi.spyOn(window, 'open').mockReturnValue(null);
      click('https://example.com', (event) => event.preventDefault());
      expect(open).not.toHaveBeenCalled();
    });

    it('should leave relative and mailto links to the browser', () => {
      const open = vi.spyOn(window, 'open').mockReturnValue(null);
      expect(click('other.html').defaultPrevented).toBe(false);
      expect(click('mailto:x@example.com').defaultPrevented).toBe(false);
      expect(open).not.toHaveBeenCalled();
    });
  });
});
