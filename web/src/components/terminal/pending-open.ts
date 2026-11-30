export function createPendingOpen<Scope>(open: (scope: Scope) => void) {
  let restoredDock: object | null = null;
  let queued: Scope[] = [];

  return {
    request(scope: Scope, dock: object | null): void {
      if (dock && dock === restoredDock) open(scope);
      else queued.push(scope);
    },
    restored(dock: object): void {
      restoredDock = dock;
      const pending = queued;
      queued = [];
      for (const scope of pending) open(scope);
    },
  };
}
