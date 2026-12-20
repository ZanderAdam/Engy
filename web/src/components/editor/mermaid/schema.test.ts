// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { BlockNoteEditor } from '@blocknote/core';
import { mermaidSchema } from './schema';
import { parseMarkdownWithMermaid } from './markdown-bridge';

describe('read-only markdown view', () => {
  describe('parseMarkdownWithMermaid', () => {
    it('[FR-EDITOR-410] [FR-QUESTION-170] should turn a mermaid fence into a diagram block', () => {
      const editor = BlockNoteEditor.create({ schema: mermaidSchema });

      const blocks = parseMarkdownWithMermaid(
        editor,
        'Why this matters.\n\n```mermaid\nflowchart TD\n  A --> B\n```',
      );

      expect(blocks.map((block) => block.type)).toEqual(['paragraph', 'mermaid']);
      expect(blocks[1].props).toMatchObject({ code: 'flowchart TD\n  A --> B' });
    });
  });
});
