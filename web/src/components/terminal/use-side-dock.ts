'use client';

import { useEffect, useRef, useState } from 'react';

export function useSideDock() {
  const [collapsed, setCollapsed] = useState(true);
  const queuedAction = useRef<(() => void) | null>(null);

  // On mobile the dock mounts only once expanded, so its event listeners exist
  // only after this effect's commit.
  useEffect(() => {
    if (collapsed) return;
    queuedAction.current?.();
    queuedAction.current = null;
  }, [collapsed]);

  const runInDock = (action: () => void) => {
    if (!collapsed) {
      action();
      return;
    }
    queuedAction.current = action;
    setCollapsed(false);
  };

  return { collapsed, setCollapsed, runInDock };
}
