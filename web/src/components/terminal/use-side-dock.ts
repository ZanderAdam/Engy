'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * A collapsible dock that runs a terminal action once it can take one. With `waitForMount`,
 * the dock's terminals mount after it opens (the mobile sheet), so queued actions wait for
 * `markMounted`.
 */
export function useSideDock({ waitForMount = false }: { waitForMount?: boolean } = {}) {
  const [collapsed, setCollapsed] = useState(true);
  const queuedAction = useRef<(() => void) | null>(null);
  const mounted = useRef(false);

  const flush = useCallback(() => {
    queuedAction.current?.();
    queuedAction.current = null;
  }, []);

  useEffect(() => {
    if (collapsed) {
      mounted.current = false;
      return;
    }
    if (!waitForMount) flush();
  }, [collapsed, waitForMount, flush]);

  const markMounted = useCallback(() => {
    mounted.current = true;
    flush();
  }, [flush]);

  const runInDock = (action: () => void) => {
    if (!collapsed && (!waitForMount || mounted.current)) {
      action();
      return;
    }
    queuedAction.current = action;
    setCollapsed(false);
  };

  return { collapsed, setCollapsed, runInDock, markMounted };
}
