'use client';

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import { TRPCClientError } from '@trpc/client';
import { toast } from 'sonner';
import { useOnServerEvent } from '@/contexts/events-context';
import type { MarkEdit, MediaMark } from '@/lib/media';
import { trpc } from '@/lib/trpc';
import { createMarkQueue, inverseEdit, withQueuedEdits } from './mark-queue';

const NO_MARKS: MediaMark[] = [];

let utils: ReturnType<typeof trpc.useUtils> | null = null;

function connected() {
  if (!utils) throw new Error('No drawing was opened yet');
  return utils;
}

// One queue for the app: a save goes on when the user opens the next file.
const queue = createMarkQueue({
  save: async (documentPath, edit) => {
    const { marks } = await connected().client.media.editMarks.mutate({ documentPath, ...edit });
    return marks;
  },
  onSaved: (documentPath, marks) => {
    const { media } = connected();
    void media.marks.cancel({ documentPath });
    media.marks.setData({ documentPath }, [{ documentPath, marks }]);
  },
  onError: (error, willRetry) => {
    const reason = error instanceof Error ? error.message : String(error);
    toast.error(
      willRetry ? `Drawing not saved yet, trying again: ${reason}` : `Drawing not saved: ${reason}`,
    );
  },
  isRefusal: (error) => error instanceof TRPCClientError && error.data?.code === 'BAD_REQUEST',
});

/** What Undo takes back, for each file, since the page was loaded. */
const undoSteps = new Map<string, MarkEdit[]>();

/** Rejects when a drawing is not on the server. */
export function flushMediaMarks(): Promise<void> {
  return queue.flush();
}

/** Keeps each marks query up to date with the other tabs and devices. */
export function useMarksRefresh() {
  const { media } = trpc.useUtils();
  useOnServerEvent('MEDIA_MARKS_CHANGE', ({ documentPath }) => {
    void media.marks.invalidate(undefined, {
      predicate: ({ queryKey }) => {
        const input = (queryKey[1] as { input?: { documentPath: string; prefix?: boolean } }).input;
        if (!input) return false;
        return input.prefix
          ? documentPath.startsWith(input.documentPath)
          : documentPath === input.documentPath;
      },
    });
  });
}

export function useMediaMarks(documentPath: string) {
  const currentUtils = trpc.useUtils();
  useEffect(() => {
    utils = currentUtils;
  }, [currentUtils]);
  useMarksRefresh();

  const { data } = trpc.media.marks.useQuery({ documentPath });
  const edits = useSyncExternalStore(queue.subscribe, queue.getEdits, queue.getEdits);
  const stored = data?.[0]?.marks ?? NO_MARKS;
  const marks = useMemo(
    () => withQueuedEdits(documentPath, stored, edits),
    [documentPath, stored, edits],
  );

  const change = useCallback(
    (edit: MarkEdit) => {
      undoSteps.set(documentPath, [
        ...(undoSteps.get(documentPath) ?? []),
        inverseEdit(marks, edit),
      ]);
      queue.push(documentPath, edit);
    },
    [documentPath, marks],
  );

  return {
    marks,
    ready: data !== undefined,
    add: (mark: MediaMark) => change({ add: [mark], remove: [] }),
    /** Without a step of this page left, it removes the newest mark. */
    undo: () => {
      const steps = undoSteps.get(documentPath) ?? [];
      const step = steps.at(-1) ?? { add: [], remove: marks.slice(-1).map((mark) => mark.id) };
      undoSteps.set(documentPath, steps.slice(0, -1));
      queue.push(documentPath, step);
    },
    clear: () => change({ add: [], remove: marks.map((mark) => mark.id) }),
    canUndo: marks.length > 0 || !!undoSteps.get(documentPath)?.length,
  };
}
