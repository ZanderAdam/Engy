import { applyMarkEdit, type MarkEdit, type MediaMark } from '@/lib/media';

const RETRY_MS = 5000;

interface QueuedEdit {
  documentPath: string;
  edit: MarkEdit;
}

interface MarkQueueOptions {
  save: (documentPath: string, edit: MarkEdit) => Promise<MediaMark[]>;
  /** Runs while the edit is still in the queue, so that no moment is without the mark. */
  onSaved: (documentPath: string, marks: MediaMark[]) => void;
  onError: (error: unknown, willRetry: boolean) => void;
  /** The server refused the edit, and will refuse it again. */
  isRefusal: (error: unknown) => boolean;
}

/** Saves drawing edits in order. An edit leaves the queue only when the server has it. */
export function createMarkQueue({ save, onSaved, onError, isRefusal }: MarkQueueOptions) {
  let edits: readonly QueuedEdit[] = [];
  let running: Promise<void> | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let failing = false;
  const listeners = new Set<() => void>();

  const setEdits = (next: readonly QueuedEdit[]) => {
    edits = next;
    for (const listener of listeners) listener();
  };

  const saveAll = async () => {
    while (edits.length > 0) {
      const [current] = edits;
      try {
        onSaved(current.documentPath, await save(current.documentPath, current.edit));
        failing = false;
      } catch (error) {
        const refused = isRefusal(error);
        if (refused || !failing) onError(error, !refused);
        if (!refused) {
          failing = true;
          retry = setTimeout(() => void flush().catch(() => {}), RETRY_MS);
          throw error;
        }
      }
      setEdits(edits.filter((entry) => entry !== current));
    }
  };

  /** Rejects when an edit could not be saved. The edit stays, and is tried again. */
  const flush = (): Promise<void> => {
    clearTimeout(retry);
    running ??= saveAll().finally(() => {
      running = null;
    });
    return running;
  };

  return {
    push(documentPath: string, edit: MarkEdit) {
      setEdits([...edits, { documentPath, edit }]);
      void flush().catch(() => {});
    },
    flush,
    getEdits: () => edits,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function withQueuedEdits(
  documentPath: string,
  stored: MediaMark[],
  edits: readonly QueuedEdit[],
): MediaMark[] {
  return edits
    .filter((entry) => entry.documentPath === documentPath)
    .reduce((marks, entry) => applyMarkEdit(marks, entry.edit), stored);
}

/** The edit that takes `edit` back. */
export function inverseEdit(before: MediaMark[], { add, remove }: MarkEdit): MarkEdit {
  return {
    add: before.filter((mark) => remove.includes(mark.id)),
    remove: add.map((mark) => mark.id),
  };
}
