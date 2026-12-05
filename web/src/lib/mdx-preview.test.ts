// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { mdxToPreviewHtml } from './mdx-preview';

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

describe('mdx-preview', () => {
  describe('mdxToPreviewHtml', () => {
    it('[FR-EDITOR-390] should compile MDX into a module that renders it with Preact', async () => {
      const doc = parse(await mdxToPreviewHtml('# Hi\n\nexport const n = 2\n\nTwo is {n}.'));
      const moduleCode = doc.querySelector('script[type="module"]')?.textContent ?? '';
      expect(moduleCode).toContain('from "preact/jsx-runtime"');
      expect(moduleCode).toContain('export default function MDXContent');
      expect(moduleCode).toContain("document.getElementById('mdx-root')");
      expect(doc.getElementById('mdx-root')).not.toBeNull();
    });

    it('[FR-EDITOR-390] should map preact and react imports to pinned jsdelivr modules', async () => {
      const doc = parse(await mdxToPreviewHtml('# Hi'));
      const map = JSON.parse(doc.querySelector('script[type="importmap"]')?.textContent ?? '{}');
      for (const specifier of [
        'preact',
        'preact/hooks',
        'preact/jsx-runtime',
        'react',
        'react-dom',
      ]) {
        expect(map.imports[specifier]).toMatch(
          /^https:\/\/cdn\.jsdelivr\.net\/npm\/preact@\d+\.\d+\.\d+\//,
        );
      }
      expect(map.imports.react).toBe(map.imports['react-dom']);
      expect(map.imports.react).toContain('/compat/');
    });

    it('should support GitHub-flavoured tables', async () => {
      const moduleCode = parse(await mdxToPreviewHtml('| a |\n| - |\n| 1 |')).querySelector(
        'script[type="module"]',
      )?.textContent;
      expect(moduleCode).toContain('"table"');
    });

    it('should keep a "</script>" in the doc from closing the module script', async () => {
      const doc = parse(await mdxToPreviewHtml('Text with `</script><p id="escaped">` in code.'));
      expect(doc.getElementById('escaped')).toBeNull();
      expect(doc.querySelector('script[type="module"]')?.textContent).toContain('render');
    });

    it('should escape "<!--" so a regex that holds it still parses', async () => {
      const moduleCode = parse(await mdxToPreviewHtml('export const r = /<!--/u')).querySelector(
        'script[type="module"]',
      )?.textContent;
      expect(moduleCode).toContain('/\\x3C!--/u');
      expect(moduleCode).not.toContain('<!--');
    });

    it('[FR-EDITOR-390] should show module load errors and blocked hosts in the page', async () => {
      const doc = parse(await mdxToPreviewHtml('# Hi'));
      const classic = [...doc.querySelectorAll('script:not([type])')].map((s) => s.textContent);
      expect(classic.join('')).toContain("addEventListener('error'");
      expect(classic.join('')).toContain(
        'Scripts can load only from cdn.jsdelivr.net, unpkg.com, cdnjs.cloudflare.com.',
      );
    });

    it('should not report a 1:1 position for errors that carry their own range', async () => {
      await expect(mdxToPreviewHtml('# Hi\n\n<div>\n\nText')).rejects.toThrow(
        /^Expected a closing tag for `<div>` \(3:1-3:6\)$/,
      );
    });

    it('[FR-EDITOR-390] should reject invalid MDX with the line and column', async () => {
      await expect(mdxToPreviewHtml('# Hi\n\n<Box')).rejects.toThrow(
        /^3:5: Unexpected end of file/,
      );
    });
  });
});
