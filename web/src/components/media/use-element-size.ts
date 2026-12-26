'use client';

import { useCallback, useRef, useState } from 'react';
import { useIsMobile } from '@/hooks/use-mobile';
import type { Size } from './viewport';

const COMPACT_WIDTH_PX = 560;

/** Width and height of the element. A hidden element keeps its last size. */
export function useElementSize(): [Size | null, (node: HTMLElement | null) => void] {
  const [size, setSize] = useState<Size | null>(null);
  const observer = useRef<ResizeObserver | null>(null);

  const ref = useCallback((node: HTMLElement | null) => {
    observer.current?.disconnect();
    if (!node) return;
    observer.current = new ResizeObserver(() => {
      const { clientWidth: width, clientHeight: height } = node;
      if (width && height) setSize({ width, height });
    });
    observer.current.observe(node);
  }, []);

  return [size, ref];
}

/** True on a phone, and in a pane that is as narrow as a phone. */
export function useIsCompact(size: Size | null): boolean {
  const isMobile = useIsMobile();
  return isMobile || (!!size && size.width < COMPACT_WIDTH_PX);
}
