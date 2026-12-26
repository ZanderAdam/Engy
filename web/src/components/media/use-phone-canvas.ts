'use client';

import { useCallback, useLayoutEffect, useMemo } from 'react';
import { clampView, widthView } from './gallery-layout';
import type { Viewport, Size } from './viewport';

export const PHONE_COLUMNS = 2;

interface PhoneCanvas {
  enabled: boolean;
  layout: Size;
  size: Size | null;
  view: Viewport;
  bottomSpace: number;
  setView: (update: Viewport | ((view: Viewport) => Viewport)) => void;
}

/** On a phone the gallery scrolls: it starts at the top, as wide as the screen. */
export function usePhoneCanvas(canvas: PhoneCanvas) {
  const { enabled, layout, size, view, bottomSpace, setView } = canvas;
  const containerWidth = size?.width ?? 0;
  const containerHeight = size?.height ?? 0;
  const { width, height } = layout;
  const start = useMemo(() => widthView(width, containerWidth), [width, containerWidth]);
  const reset = useCallback(() => setView(start), [setView, start]);

  useLayoutEffect(() => {
    if (enabled && containerWidth) reset();
  }, [enabled, containerWidth, reset]);

  useLayoutEffect(() => {
    if (!enabled || !containerWidth || !height) return;
    const container = { width: containerWidth, height: containerHeight };
    // An update function, so that it runs after a reset of the same commit.
    setView((current) => clampView(current, { width, height }, container, bottomSpace));
  }, [enabled, view, width, height, containerWidth, containerHeight, bottomSpace, setView]);

  return { reset, startScale: start.scale };
}
