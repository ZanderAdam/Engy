import { findLineNumber } from "@/lib/doc-feedback";
import type { CommentStore } from "../thread-store";
import type { PmNode, ThreadAnchor } from "./types";

const CONTEXT_CHARS = 50;

export function anchorForRange(
  doc: PmNode,
  from: number,
  to: number,
  fileText?: string,
): ThreadAnchor | null {
  const exact = doc.textBetween(from, to);
  if (!exact) return null;

  const blockStart = doc.resolve(from).start();
  const blockEnd = doc.resolve(to).end();
  const quote = {
    exact,
    prefix: doc.textBetween(Math.max(blockStart, from - CONTEXT_CHARS), from),
    suffix: doc.textBetween(to, Math.min(blockEnd, to + CONTEXT_CHARS)),
  };
  const line = fileText ? findLineNumber(fileText, quote) : null;

  return line ? { ...quote, line } : quote;
}

/**
 * Walk the ProseMirror document, find all active "comment" marks, and persist
 * their text anchors into thread.metadata. Called before each save so anchors
 * stay current as the user edits.
 */
export function snapshotAnchors(doc: PmNode, threadStore: CommentStore, fileText?: string): void {
  const ranges = new Map<string, { from: number; to: number }>();

  doc.descendants((node, pos) => {
    if (!node.isText) return;
    for (const mark of node.marks) {
      if (mark.type.name !== "comment") continue;
      const threadId = mark.attrs.threadId as string | undefined;
      if (!threadId) continue;

      const nodeEnd = pos + node.nodeSize;
      const existing = ranges.get(threadId);
      ranges.set(threadId, {
        from: existing ? Math.min(existing.from, pos) : pos,
        to: existing ? Math.max(existing.to, nodeEnd) : nodeEnd,
      });
    }
  });

  for (const [threadId, { from, to }] of ranges) {
    const anchor = anchorForRange(doc, from, to, fileText);
    // Store nested so it satisfies the generic Record<string, unknown> signature
    if (anchor) threadStore.setThreadMetadata(threadId, { anchor });
  }
}
