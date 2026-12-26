'use client';

import { createContext, useContext } from 'react';

/** False for media in a dock panel that does not have the focus. It must leave the keys alone. */
export const MediaPaneActive = createContext(true);

/** False for media that stays mounted in a hidden tab. */
export const MediaPaneVisible = createContext(true);

/** Hides the floating terminal button while the bar is on screen. */
export function useBottomBarMark(): { 'data-bottom-bar'?: '' } {
  return useContext(MediaPaneVisible) ? { 'data-bottom-bar': '' } : {};
}
