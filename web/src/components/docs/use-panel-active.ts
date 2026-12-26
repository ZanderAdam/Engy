'use client';

import { useEffect, useState } from 'react';
import type { DockviewPanelApi } from 'dockview';

/** True for the one panel that has the focus. A split view shows more than one. */
export function usePanelActive(api: DockviewPanelApi): boolean {
  const [isActive, setActive] = useState(api.isActive);

  useEffect(() => {
    const subscription = api.onDidActiveChange((event) => setActive(event.isActive));
    return () => subscription.dispose();
  }, [api]);

  return isActive;
}
