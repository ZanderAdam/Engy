export interface DebouncedSave {
  schedule: () => void;
  cancel: () => void;
  flushPending: () => void;
  readonly pending: boolean;
}

export function createDebouncedSave(save: () => void, delayMs: number): DebouncedSave {
  let timer: ReturnType<typeof setTimeout> | null = null;

  function cancel() {
    if (timer) clearTimeout(timer);
    timer = null;
  }

  return {
    schedule() {
      cancel();
      timer = setTimeout(() => {
        timer = null;
        save();
      }, delayMs);
    },
    cancel,
    flushPending() {
      if (!timer) return;
      cancel();
      save();
    },
    get pending() {
      return timer !== null;
    },
  };
}
