export interface DocRange {
  from: number;
  to: number;
}

interface TapBlock {
  isTextblock: boolean;
  type: { spec: { code?: boolean } };
  content: { size: number };
  textBetween(from: number, to: number, blockSeparator?: string, leafText?: string): string;
}

interface TapDoc {
  resolve(pos: number): { parent: TapBlock; parentOffset: number; start(): number };
}

const WORD_CHAR = /[\p{L}\p{N}_'’-]/u;
const LEAF_PLACEHOLDER = '￼';

export function wordRangeAt(doc: TapDoc, pos: number): DocRange | null {
  const resolved = doc.resolve(pos);
  const block = resolved.parent;
  if (!block.isTextblock || block.type.spec.code) return null;

  const text = block.textBetween(0, block.content.size, undefined, LEAF_PLACEHOLDER);
  let start = resolved.parentOffset;
  let end = start;
  while (start > 0 && WORD_CHAR.test(text[start - 1])) start--;
  while (end < text.length && WORD_CHAR.test(text[end])) end++;
  if (start === end) return null;

  const blockStart = resolved.start();
  return { from: blockStart + start, to: blockStart + end };
}

export type PickStep = "start" | "end" | "picked";

interface TapPick {
  anchor: DocRange | null;
  step: PickStep;
}

export const EMPTY_PICK: TapPick = { anchor: null, step: "start" };

export function applyTap(pick: TapPick, word: DocRange): { next: TapPick; selection: DocRange } {
  if (pick.anchor) {
    return { next: { anchor: null, step: "picked" }, selection: spanRange(pick.anchor, word) };
  }
  return { next: { anchor: word, step: "end" }, selection: word };
}

export function spanRange(a: DocRange, b: DocRange): DocRange {
  return { from: Math.min(a.from, b.from), to: Math.max(a.to, b.to) };
}
