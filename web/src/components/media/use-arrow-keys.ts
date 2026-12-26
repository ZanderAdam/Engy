'use client';

import { useContext, useEffect } from 'react';
import { useOptionalTab } from '@/components/tabs/tab-context';
import { isEditableTarget } from './editable-target';
import { MediaPaneActive } from './media-pane-active';

export function useArrowKeys(onStep: (step: number) => void) {
  const isTabActive = useOptionalTab()?.isActive ?? true;
  const enabled = useContext(MediaPaneActive);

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
