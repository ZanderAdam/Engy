'use client';

import { useCallback, useMemo } from 'react';
import { toast } from 'sonner';
import { useOnServerEvent } from '@/contexts/events-context';
import type { MediaPoint } from '@/lib/media';
import { toMediaThreads, type MediaThread } from '@/lib/media-feedback';
import { randomId } from '@/lib/random-id';
import { trpc } from '@/lib/trpc';

export interface NewMediaComment {
  documentPath: string;
  text: string;
  point?: MediaPoint;
  time?: number;
}

/** Each action resolves to false after a failure, so the caller can keep the typed text. */
export interface MediaCommentActions {
  add(comment: NewMediaComment): Promise<boolean>;
  reply(threadId: string, text: string): Promise<boolean>;
  resolve(threadId: string): Promise<boolean>;
  unresolve(threadId: string): Promise<boolean>;
  remove(threadId: string): Promise<boolean>;
}

async function attempt(action: Promise<unknown>): Promise<boolean> {
  try {
    await action;
    return true;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    toast.error(`Comment not saved: ${reason}`);
    return false;
  }
}

export function useMediaComments({
  documentPath,
  prefix = false,
}: {
  documentPath: string;
  prefix?: boolean;
}): MediaCommentActions & { threads: MediaThread[] } {
  const utils = trpc.useUtils();
  const exact = trpc.comment.listThreads.useQuery({ documentPath }, { enabled: !prefix });
  const under = trpc.comment.listThreadsByPrefix.useQuery(
    { documentPathPrefix: documentPath },
    { enabled: prefix },
  );
  const data = prefix ? under.data : exact.data;
  const threads = useMemo(() => toMediaThreads(data ?? []), [data]);

  const refresh = useCallback(() => {
    void utils.comment.listThreads.invalidate();
    void utils.comment.listThreadsByPrefix.invalidate();
  }, [utils]);

  useOnServerEvent('COMMENT_CHANGE', (payload) => {
    const matches = prefix
      ? payload.documentPath.startsWith(documentPath)
      : payload.documentPath === documentPath;
    if (matches) refresh();
  });

  const options = { onSuccess: refresh };
  const createThread = trpc.comment.createThread.useMutation(options);
  const addComment = trpc.comment.addComment.useMutation(options);
  const resolveThread = trpc.comment.resolveThread.useMutation(options);
  const unresolveThread = trpc.comment.unresolveThread.useMutation(options);
  const deleteThread = trpc.comment.deleteThread.useMutation(options);

  return {
    threads,
    add: ({ documentPath: target, text, point, time }) =>
      attempt(
        createThread.mutateAsync({
          documentPath: target,
          threadId: randomId(),
          initialComment: { id: randomId(), body: text },
          metadata: { type: 'media', point, time },
        }),
      ),
    reply: (threadId, text) =>
      attempt(addComment.mutateAsync({ threadId, commentId: randomId(), body: text })),
    resolve: (threadId) => attempt(resolveThread.mutateAsync({ threadId })),
    unresolve: (threadId) => attempt(unresolveThread.mutateAsync({ threadId })),
    remove: (threadId) => attempt(deleteThread.mutateAsync({ threadId })),
  };
}
