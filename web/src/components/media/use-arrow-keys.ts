'use client';

import { createContext, useContext, useEffect } from 'react';
import { useOptionalTab } from '@/components/tabs/tab-context';
import { isEditableTarget } from './editable-target';

/** Off for a viewer that shares the screen with another one and does not have the focus. */
export const ArrowKeysEnabled = createContext(true);

export function useArrowKeys(onStep: (step: number) => void) {
  const isTabActive = useOptionalTab()?.isActive ?? true;
  const enabled = useContext(ArrowKeysEnabled);

  useEffect(() => {
    if (!isTabActive || !enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      if (isEditableTarget(event.target)) return;
      if (event.key === 'ArrowLeft') onStep(-1);
      if (event.key === 'ArrowRight') onStep(1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isTabActive, enabled, onStep]);
}
