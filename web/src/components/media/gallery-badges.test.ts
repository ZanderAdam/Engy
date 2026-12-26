import { describe, expect, it } from 'vitest';
import type { MediaThread } from '@/lib/media-feedback';
import { galleryBadges } from './gallery-badges';

function thread(id: string, documentPath: string, resolved = false): MediaThread {
  return { id, documentPath, resolved, comments: [] };
}

describe('galleryBadges', () => {
  it('[FR-MEDIA-220] should mark the files with open comments or drawings', () => {
    const { openCounts, drawn } = galleryBadges(
      [thread('1', 'media:///d/a.png'), thread('2', 'media:///d/b.png', true)],
      [{ documentPath: 'media:///d/c.png' }],
    );

    expect([...openCounts.keys()]).toEqual(['media:///d/a.png']);
    expect([...drawn]).toEqual(['media:///d/c.png']);
  });

  it('[FR-MEDIA-210] should not count resolved comments', () => {
    const path = 'media:///d/a.png';
    const { openCounts } = galleryBadges(
      [thread('1', path), thread('2', path), thread('3', path, true)],
      [],
    );

    expect(openCounts.get(path)).toBe(2);
  });
});
