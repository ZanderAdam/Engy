import { describe, it, expect } from 'vitest';
import { anchorForRange } from './snapshot';
import type { PmNode } from './types';

function paragraphDoc(text: string): PmNode {
  const toOffset = (pos: number) => Math.min(Math.max(pos - 1, 0), text.length);
  return {
    textBetween: (from: number, to: number) => text.slice(toOffset(from), toOffset(to)),
    resolve: () => ({ start: () => 1, end: () => text.length + 1 }),
  } as unknown as PmNode;
}

describe('anchorForRange', () => {
  const doc = paragraphDoc('Tokens expire after one hour.');
  const fileText = '---\ntitle: Auth\n---\n# Auth\n\nTokens expire after one hour.\n';

  it('[FR-EDITOR-170] should quote the range with its context and its line in the file', () => {
    expect(anchorForRange(doc, 8, 14, fileText)).toEqual({
      exact: 'expire',
      prefix: 'Tokens ',
      suffix: ' after one hour.',
      line: 6,
    });
  });

  it('[FR-EDITOR-170] should not match the quote inside the frontmatter', () => {
    const authDoc = paragraphDoc('Auth');
    expect(anchorForRange(authDoc, 1, 5, '---\ntitle: Auth\n---\n# Auth\n')?.line).toBe(4);
  });

  it('[FR-EDITOR-170] should leave out the line when no file text is given', () => {
    expect(anchorForRange(doc, 8, 14)).not.toHaveProperty('line');
  });

  it('[FR-EDITOR-170] should return null for an empty range', () => {
    expect(anchorForRange(doc, 8, 8, fileText)).toBeNull();
  });
});
