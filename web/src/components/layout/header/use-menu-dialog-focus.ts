'use client';

import { useRef } from 'react';

export function useMenuDialogFocus() {
  const keepFocusOnClose = useRef(false);

  function openFromMenu(open: () => void) {
    keepFocusOnClose.current = true;
    open();
  }

  // The menu would move focus back to its trigger on close and pull it out of the dialog it opened.
  function onCloseAutoFocus(event: Event) {
    if (!keepFocusOnClose.current) return;
    keepFocusOnClose.current = false;
    event.preventDefault();
  }

  return { openFromMenu, onCloseAutoFocus };
}
