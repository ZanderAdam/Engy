'use client';

import { useEffect, useRef } from 'react';
import { useOptionalTab } from '@/components/tabs/tab-context';
import { isEditableTarget } from './editable-target';
import type { Direction } from './gallery-selection';

const ARROWS: Record<string, Direction> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
};

interface GalleryKeys {
  onSelectAll: () => void;
  onClear: () => void;
  onMove: (direction: Direction) => void;
  onOpen: () => void;
}

export function useGalleryKeys(keys: GalleryKeys, enabled: boolean): void {
  const isTabActive = useOptionalTab()?.isActive ?? true;
  const latest = useRef(keys);
  useEffect(() => {
    latest.current = keys;
  });

  useEffect(() => {
    if (!enabled || !isTabActive) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || isEditableTarget(event.target)) return;
      const onControl =
        event.target instanceof Element &&
        !!event.target.closest('button, a, [role="dialog"], [role="menu"]');

      if (event.ctrlKey || event.metaKey) {
        if (event.key.toLowerCase() !== 'a') return;
        latest.current.onSelectAll();
      } else if (event.key === 'Escape') {
        latest.current.onClear();
      } else if (event.key in ARROWS) {
        latest.current.onMove(ARROWS[event.key]);
      } else if (event.key === 'Enter' && !onControl) {
        latest.current.onOpen();
      } else {
        return;
      }
      event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled, isTabActive]);
}
