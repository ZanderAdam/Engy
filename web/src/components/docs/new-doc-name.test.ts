import { describe, it, expect } from 'vitest';
import { isPathInside, withMarkdownExtension } from './new-doc-name';

describe('withMarkdownExtension', () => {
  it('[FR-EDITOR-290] should add .md when the name has no extension', () => {
    expect(withMarkdownExtension('notes')).toBe('notes.md');
  });

  it('should keep a name that already ends in .md', () => {
    expect(withMarkdownExtension('guides/notes.md')).toBe('guides/notes.md');
  });

  it('should treat .MD as an existing extension', () => {
    expect(withMarkdownExtension('NOTES.MD')).toBe('NOTES.MD');
  });
});

describe('isPathInside', () => {
  it('[FR-EDITOR-290] should match a file under the directory', () => {
    expect(isPathInside('/ws/docs', '/ws/docs/sub/a.md')).toBe(true);
  });

  it('should not match a sibling directory with the same prefix', () => {
    expect(isPathInside('/ws/docs', '/ws/docs-old/a.md')).toBe(false);
  });
});
