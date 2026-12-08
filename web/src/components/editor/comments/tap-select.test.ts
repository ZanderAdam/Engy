/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, afterEach } from 'vitest';
import { BlockNoteEditor } from '@blocknote/core';
import { CommentsExtension } from '@blocknote/core/comments';
import { DefaultThreadStoreAuth, InMemoryThreadStore } from '../thread-store';
import { applyTap, EMPTY_PICK, spanRange, wordRangeAt } from './tap-select';

type Editor = ReturnType<typeof BlockNoteEditor.create>;

let editor: Editor | null = null;

afterEach(() => {
  editor?.unmount();
  editor = null;
});

function createEditor(markdown: string, extensions: Parameters<typeof BlockNoteEditor.create>[0] = {}) {
  editor = BlockNoteEditor.create(extensions);
  editor.mount(document.createElement('div'));
  editor.replaceBlocks(editor.document, editor.tryParseMarkdownToBlocks(markdown));
  return editor;
}

const tiptap = (e: Editor) => (e as any)._tiptapEditor;

function positionOf(e: Editor, text: string, offset = 0): number {
  let found = -1;
  tiptap(e).state.doc.descendants((node: { isText: boolean; text?: string }, pos: number) => {
    if (found >= 0 || !node.isText) return;
    const index = node.text!.indexOf(text);
    if (index >= 0) found = pos + index + offset;
  });
  if (found < 0) throw new Error(`"${text}" not found in the document`);
  return found;
}

function textOf(e: Editor, range: { from: number; to: number } | null): string | null {
  return range ? tiptap(e).state.doc.textBetween(range.from, range.to) : null;
}

describe('tap selection', () => {
  describe('wordRangeAt', () => {
    it('[FR-EDITOR-340] should expand a tap inside a word to the whole word', () => {
      const e = createEditor('Tokens expire after one hour.');
      const doc = tiptap(e).state.doc;
      expect(textOf(e, wordRangeAt(doc, positionOf(e, 'expire', 3)))).toBe('expire');
    });

    it('[FR-EDITOR-340] should pick the word when the tap lands on its first or last letter', () => {
      const e = createEditor('Tokens expire after one hour.');
      const doc = tiptap(e).state.doc;
      expect(textOf(e, wordRangeAt(doc, positionOf(e, 'after')))).toBe('after');
      expect(textOf(e, wordRangeAt(doc, positionOf(e, 'after', 5)))).toBe('after');
    });

    it('[FR-EDITOR-340] should keep apostrophes and hyphens inside a word', () => {
      const e = createEditor("The agent's follow-up note.");
      const doc = tiptap(e).state.doc;
      expect(textOf(e, wordRangeAt(doc, positionOf(e, 'agent', 2)))).toBe("agent's");
      expect(textOf(e, wordRangeAt(doc, positionOf(e, 'follow', 2)))).toBe('follow-up');
    });

    it('[FR-EDITOR-340] should pick a word across bold and link formatting', () => {
      const e = createEditor('See **bold**text and [the docs](https://example.com) here.');
      const doc = tiptap(e).state.doc;
      expect(textOf(e, wordRangeAt(doc, positionOf(e, 'bold', 1)))).toBe('boldtext');
      expect(textOf(e, wordRangeAt(doc, positionOf(e, 'docs', 1)))).toBe('docs');
    });

    it('[FR-EDITOR-340] should return null when the tap lands between punctuation and space', () => {
      const e = createEditor('One, two.');
      const doc = tiptap(e).state.doc;
      expect(wordRangeAt(doc, positionOf(e, ', ', 1))).toBeNull();
    });

    it('[FR-EDITOR-340] should return null inside a code block', () => {
      const e = createEditor('Intro\n\n```ts\nconst value = 1;\n```\n');
      const doc = tiptap(e).state.doc;
      expect(wordRangeAt(doc, positionOf(e, 'value', 2))).toBeNull();
    });
  });

  describe('spanRange', () => {
    it('[FR-EDITOR-340] should cover both words whichever is tapped first', () => {
      const e = createEditor('Tokens expire after one hour.');
      const doc = tiptap(e).state.doc;
      const first = wordRangeAt(doc, positionOf(e, 'expire', 1))!;
      const last = wordRangeAt(doc, positionOf(e, 'one', 1))!;
      expect(textOf(e, spanRange(first, last))).toBe('expire after one');
      expect(textOf(e, spanRange(last, first))).toBe('expire after one');
    });

    it('[FR-EDITOR-340] should span words in different blocks', () => {
      const e = createEditor('First block here.\n\nSecond block there.');
      const doc = tiptap(e).state.doc;
      const first = wordRangeAt(doc, positionOf(e, 'here', 1))!;
      const last = wordRangeAt(doc, positionOf(e, 'Second', 1))!;
      expect(textOf(e, spanRange(first, last))).toBe('here.Second');
    });
  });

  describe('applyTap', () => {
    const first = { from: 2, to: 8 };
    const second = { from: 15, to: 20 };
    const third = { from: 30, to: 34 };

    it('[FR-EDITOR-340] should select the first tapped word and wait for the last word', () => {
      const { next, selection } = applyTap(EMPTY_PICK, first);
      expect(selection).toEqual(first);
      expect(next).toEqual({ anchor: first, step: 'end' });
    });

    it('[FR-EDITOR-340] should span both words on the second tap', () => {
      const afterFirst = applyTap(EMPTY_PICK, first).next;
      const { next, selection } = applyTap(afterFirst, second);
      expect(selection).toEqual({ from: 2, to: 20 });
      expect(next).toEqual({ anchor: null, step: 'picked' });
    });

    it('[FR-EDITOR-340] should start a new pick on the tap after a finished pick', () => {
      const picked = applyTap(applyTap(EMPTY_PICK, first).next, second).next;
      const { next, selection } = applyTap(picked, third);
      expect(selection).toEqual(third);
      expect(next).toEqual({ anchor: third, step: 'end' });
    });
  });

  describe('commenting on a tapped range in a read-only editor', () => {
    it('[FR-EDITOR-340] should anchor the new thread to the tapped range', async () => {
      const threadStore = new InMemoryThreadStore('local-user', new DefaultThreadStoreAuth('local-user', 'editor'));
      const e = createEditor('Tokens expire after one hour.', {
        extensions: [
          CommentsExtension({
            threadStore,
            resolveUsers: async (ids: string[]) => ids.map((id) => ({ id, username: id, avatarUrl: '' })),
          }),
        ],
      });
      e.isEditable = false;
      const doc = tiptap(e).state.doc;
      const range = spanRange(
        wordRangeAt(doc, positionOf(e, 'expire', 1))!,
        wordRangeAt(doc, positionOf(e, 'after', 1))!,
      );

      tiptap(e).commands.setTextSelection(range);
      const comments = e.getExtension(CommentsExtension)!;
      comments.startPendingComment();
      await comments.createThread({
        initialComment: { body: [{ type: 'paragraph', content: 'Too short' }] },
      });

      const marked: string[] = [];
      tiptap(e).state.doc.descendants(
        (node: { isText: boolean; text?: string; marks: Array<{ type: { name: string } }> }) => {
          if (node.isText && node.marks.some((mark) => mark.type.name === 'comment')) {
            marked.push(node.text!);
          }
        },
      );
      expect(marked.join('')).toBe('expire after');
      expect(threadStore.getThreads().size).toBe(1);
    });
  });
});
