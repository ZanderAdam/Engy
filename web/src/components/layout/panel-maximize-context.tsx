'use client';

import { createContext, useContext } from 'react';
import type { ShortcutId } from '@/lib/shortcuts';

export interface PanelMaximizeValue {
  maximized: boolean;
  toggle: () => void;
  shortcut: ShortcutId;
}

export const PanelMaximizeContext = createContext<PanelMaximizeValue | null>(null);

export function usePanelMaximize(): PanelMaximizeValue | null {
  return useContext(PanelMaximizeContext);
}

export const ShowCenterContext = createContext<(() => void) | null>(null);

export function useShowCenter(): (() => void) | null {
  return useContext(ShowCenterContext);
}
