import { describe, it, expect } from 'vitest';
import { resolveDocLink } from './resolve-doc-link';

describe('resolveDocLink', () => {
  describe('relative links', () => {
    it('[FR-EDITOR-280] should resolve ./ against the current file directory', () => {
      expect(resolveDocLink('docs/a.md', './notes.md')).toBe('docs/notes.md');
    });

    it('should resolve a bare name against the current file directory', () => {
      expect(resolveDocLink('docs/a.md', 'notes.md')).toBe('docs/notes.md');
    });

    it('should resolve ../ to the parent directory', () => {
      expect(resolveDocLink('docs/guides/a.md', '../b.md')).toBe('docs/b.md');
    });

    it('should resolve against the root for a top-level file', () => {
      expect(resolveDocLink('a.md', 'sub/b.md')).toBe('sub/b.md');
    });

    it('should drop the anchor and query and decode the path', () => {
      expect(resolveDocLink('docs/a.md', 'my%20notes.md#intro')).toBe('docs/my notes.md');
    });

    it('should return null when the link escapes the root', () => {
      expect(resolveDocLink('docs/a.md', '../../x.md')).toBeNull();
    });
  });

  describe('other links', () => {
    it.each(['https://example.com/a.md', 'mailto:a@b.c', '/w/x/docs', '#top', ''])(
      'should return null for %s',
      (href) => {
        expect(resolveDocLink('docs/a.md', href)).toBeNull();
      },
    );
  });
});
