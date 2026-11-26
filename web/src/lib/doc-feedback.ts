import {
  REPLY_HINT,
  renderThreadComments,
  threadIdLine,
  type FeedbackComment,
} from '@/lib/comment-feedback';

interface DocThread {
  resolved: boolean;
  deletedAt?: Date | string | null;
  metadata?: Record<string, unknown> | null;
  comments: Array<FeedbackComment & { deletedAt?: Date | string | null }>;
}

interface FormatCommentsOptions {
  threads: Map<string, DocThread>;
  /** Current file text; without it a thread falls back to the line stored in its anchor. */
  markdown?: string;
  filePath?: string;
}

export function formatCommentsForExport({
  threads,
  markdown,
  filePath,
}: FormatCommentsOptions): string {
  const lines: string[] = [];

  for (const [threadId, thread] of threads) {
    if (thread.deletedAt || thread.resolved) continue;
    const quoted = renderThreadComments(thread.comments.filter((c) => !c.deletedAt));
    if (quoted.length === 0) continue;

    const anchor = thread.metadata?.anchor as (QuoteInText & { line?: number }) | undefined;
    const exact = anchor?.exact;
    const lineNum = exact && markdown ? findLineNumber(markdown, anchor) : anchor?.line;
    if (exact && lineNum) {
      lines.push(`Line ${lineNum}: "${exact}"`);
    } else if (exact) {
      lines.push(`"${exact}"`);
    }

    lines.push(threadIdLine(threadId));
    lines.push(...quoted);
    lines.push('');
  }

  if (lines.length === 0) return '';
  const header = filePath ? [`# Comments on ${filePath}`, REPLY_HINT, ''] : [];
  return [...header, ...lines].join('\n').trim();
}

function bodyStartLine(mdLines: string[]): number {
  if (mdLines[0] !== '---') return 0;
  const close = mdLines.indexOf('---', 1);
  return close === -1 ? 0 : close + 1;
}

export interface QuoteInText {
  exact: string;
  prefix?: string;
  suffix?: string;
}

function firstLineContaining(mdLines: string[], start: number, needle: string): number | null {
  for (let i = start; i < mdLines.length; i++) {
    if (mdLines[i].includes(needle)) return i + 1;
  }
  return null;
}

// The quote's context picks the right line when the same text appears more than once.
function searchNeedles({ exact, prefix = '', suffix = '' }: QuoteInText): string[] {
  const needles = [prefix + exact + suffix, prefix + exact, exact + suffix, exact];
  const firstChunk = exact.split('\n')[0].trim();
  if (firstChunk) needles.push(firstChunk);
  return [...new Set(needles)];
}

export function findLineNumber(markdown: string, quote: QuoteInText): number | null {
  if (!quote.exact.trim()) return null;
  const mdLines = markdown.split('\n');
  const start = bodyStartLine(mdLines);
  for (const needle of searchNeedles(quote)) {
    const line = firstLineContaining(mdLines, start, needle);
    if (line) return line;
  }
  return null;
}
