import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NoDirectoryState } from './no-directory-state';

describe('NoDirectoryState', () => {
  describe('render', () => {
    it('should link back to the home page', () => {
      const html = renderToStaticMarkup(createElement(NoDirectoryState));

      expect(html).toContain('href="/"');
    });

    it('should explain what opening a directory gives', () => {
      const html = renderToStaticMarkup(createElement(NoDirectoryState));

      expect(html).toContain('files, diffs and terminal');
    });
  });
});
