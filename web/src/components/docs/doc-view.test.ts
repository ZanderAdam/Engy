import { describe, expect, it } from 'vitest';
import { fileView } from './doc-view';

describe('fileView', () => {
  it('[FR-MEDIA-150] should open images and videos in the viewer', () => {
    const paths = ['a.png', 'shots/b.JPG', 'c.svg', 'd.webp', 'clip.mp4', 'clip.webm', 'e.mov'];

    expect(paths.map(fileView)).toEqual(paths.map(() => 'media'));
  });

  it('should keep other files out of the viewer', () => {
    expect(['notes.md', 'main.ts', 'LICENSE', 'app.zip'].map(fileView)).toEqual([
      'markdown',
      'text',
      'text',
      'binary',
    ]);
  });
});
