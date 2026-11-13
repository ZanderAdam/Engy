import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { PageSkeleton } from './page-skeleton';

describe('PageSkeleton', () => {
  describe('render', () => {
    it('should announce the loading state with the given label', () => {
      const html = renderToStaticMarkup(createElement(PageSkeleton, { label: 'Loading project' }));

      expect(html).toContain('role="status"');
      expect(html).toContain('aria-busy="true"');
      expect(html).toContain('Loading project');
    });

    it('should render placeholder blocks instead of bare text', () => {
      const html = renderToStaticMarkup(createElement(PageSkeleton, { label: 'Loading project' }));

      expect(html.match(/animate-pulse/g)?.length).toBeGreaterThan(1);
    });
  });
});
