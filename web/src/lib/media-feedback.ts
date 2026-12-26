import {
  LOCAL_USER_ID,
  REPLY_HINT,
  commentText,
  isPendingComment,
  renderThreadComments,
  threadIdLine,
} from '@/lib/comment-feedback';
import type { MediaPoint, MediaThreadMetadata } from '@/lib/media';

export interface MediaComment {
  id: string;
  text: string;
  userId: string | null;
  sentAt: string | null;
  createdAt: string | null;
}

export interface MediaThread {
  id: string;
  documentPath: string;
  resolved: boolean;
  point?: MediaPoint;
  time?: number;
  comments: MediaComment[];
}

interface StoredThread {
  id: string;
  documentPath: string;
  resolved: boolean | null;
  metadata?: unknown;
  comments: Array<{
    id: string;
    body: unknown;
    userId: string | null;
    sentAt: string | null;
    createdAt: string | null;
    deletedAt?: unknown;
  }>;
}

export function toMediaThreads(threads: StoredThread[]): MediaThread[] {
  return threads.flatMap((thread) => {
    const meta = (thread.metadata ?? {}) as Partial<MediaThreadMetadata>;
    const comments = thread.comments
      .filter((comment) => !comment.deletedAt)
      .map(({ id, body, userId, sentAt, createdAt }) => ({
        id,
        text: commentText(body),
        userId,
        sentAt,
        createdAt,
      }));
    if (comments.length === 0) return [];
    return [
      {
        id: thread.id,
        documentPath: thread.documentPath,
        resolved: thread.resolved ?? false,
        point: meta.point,
        time: meta.time,
        comments,
      },
    ];
  });
}

/** Pin numbers: open threads with a point, in creation order, counted per file. */
export function numberThreads(threads: MediaThread[]): Map<string, number> {
  const createdAt = (thread: MediaThread) => thread.comments[0]?.createdAt ?? '';
  const pins = threads
    .filter((thread) => !thread.resolved && thread.point)
    .sort((a, b) => createdAt(a).localeCompare(createdAt(b)));
  const perFile = new Map<string, number>();
  const numbers = new Map<string, number>();
  for (const thread of pins) {
    const next = (perFile.get(thread.documentPath) ?? 0) + 1;
    perFile.set(thread.documentPath, next);
    numbers.set(thread.id, next);
  }
  return numbers;
}

function isPending(comment: MediaComment, index: number): boolean {
  return isPendingComment(comment, index === 0);
}

export function pendingCommentIds(threads: MediaThread[]): string[] {
  return threads
    .filter((thread) => !thread.resolved)
    .flatMap((thread) => thread.comments.filter(isPending).map((comment) => comment.id));
}

export function formatSeconds(seconds: number): string {
  return `${seconds.toFixed(1)}s`;
}

export interface MediaFeedbackItem {
  /** Absolute path of the media file. */
  path: string;
  /** Natural size, to give pin places in pixels. */
  size?: { width: number; height: number };
  pictures: Array<{ path: string; time?: number }>;
  threads: MediaThread[];
}

function threadLabel(
  thread: MediaThread,
  number: number | undefined,
  size: MediaFeedbackItem['size'],
): string {
  let label = number === undefined ? 'Comment' : `Pin ${number}`;
  if (thread.time !== undefined) label += ` at ${formatSeconds(thread.time)}`;
  if (thread.point && size) {
    const x = Math.round(thread.point.x * size.width);
    const y = Math.round(thread.point.y * size.height);
    label += ` (at ${x},${y} px)`;
  }
  return label;
}

function threadLines(
  thread: MediaThread,
  number: number | undefined,
  size: MediaFeedbackItem['size'],
): string[] {
  const fresh = thread.comments.filter(isPending);
  if (fresh.length === 0) return [];
  const label = threadLabel(thread, number, size);
  const only = thread.comments.length === 1 ? thread.comments[0] : null;
  if (only && (!only.userId || only.userId === LOCAL_USER_ID)) {
    return [threadIdLine(thread.id), `${label}: ${only.text.replace(/\n/g, '\n  ')}`];
  }
  const quoted = renderThreadComments(
    thread.comments.map((comment, index) => ({
      userId: comment.userId,
      body: comment.text,
      context: !isPending(comment, index),
    })),
  );
  return [threadIdLine(thread.id), `${label}:`, ...quoted];
}

function itemBlock(item: MediaFeedbackItem): { lines: string[]; hasComments: boolean } {
  const numbers = numberThreads(item.threads);
  const comments = item.threads
    .filter((thread) => !thread.resolved)
    .sort((a, b) => (numbers.get(a.id) ?? Infinity) - (numbers.get(b.id) ?? Infinity))
    .flatMap((thread) => threadLines(thread, numbers.get(thread.id), item.size));
  const pictures = item.pictures.map(({ path, time }) => {
    const at = time === undefined ? '' : ` at ${formatSeconds(time)}`;
    return `Marked picture: ${path}${at}`;
  });
  return { lines: [item.path, ...pictures, ...comments], hasComments: comments.length > 0 };
}

/** The text never starts with `/` or `!`, which an agent terminal reads as a command. */
export function formatMediaFeedback(items: MediaFeedbackItem[]): string {
  const blocks = items.map(itemBlock);
  const header = [`# Feedback on ${items.length} ${items.length === 1 ? 'file' : 'files'}`];
  if (blocks.some((block) => block.hasComments)) header.push(REPLY_HINT);
  return [header, ...blocks.map((block) => block.lines)]
    .map((lines) => lines.join('\n'))
    .join('\n\n');
}
