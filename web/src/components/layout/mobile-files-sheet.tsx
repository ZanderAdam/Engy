'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { RiArrowLeftSLine } from '@remixicon/react';
import { Button } from '@/components/ui/button';
import { useOptionalTab } from '@/components/tabs/tab-context';
import { cn } from '@/lib/utils';
import { FilesDrawerContext } from './files-drawer-context';
import { useMobileOverlay } from './mobile-overlay-context';

declare global {
  interface Window {
    CloseWatcher?: new () => { onclose: (() => void) | null; destroy: () => void };
  }
}

// Not a Radix Sheet: that unmounts its content on close, which would drop the
// tree's open folders, filter and scroll position after every pick.
export function MobileFilesSheet({ children }: { children: React.ReactNode }) {
  const { overlay, closeFiles, setFilesAvailable } = useMobileOverlay();
  const isTabActive = useOptionalTab()?.isActive ?? true;
  const isOpen = overlay === 'files' && isTabActive;
  const [hasOpened, setHasOpened] = useState(false);
  if (isOpen && !hasOpened) setHasOpened(true);

  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setFilesAvailable(true);
    return () => {
      setFilesAvailable(false);
      closeFiles();
    };
  }, [setFilesAvailable, closeFiles]);

  useEffect(() => {
    if (!isOpen) return;
    const previousFocus = document.activeElement;
    panelRef.current?.focus();
    return () => {
      if (previousFocus instanceof HTMLElement) previousFocus.focus({ preventScroll: true });
    };
  }, [isOpen]);

  // Lets the Android back gesture close the drawer instead of leaving the page.
  useEffect(() => {
    if (!isOpen || !window.CloseWatcher) return;
    const watcher = new window.CloseWatcher();
    watcher.onclose = closeFiles;
    return () => watcher.destroy();
  }, [isOpen, closeFiles]);

  if (!hasOpened) return null;

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      inert={!isOpen}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented) closeFiles();
      }}
      className={cn(
        'fixed inset-0 z-50 flex flex-col bg-background outline-none',
        'duration-200 ease-in-out starting:-translate-x-full',
        // A visibility transition on open keeps the panel unfocusable for its first frame.
        isOpen
          ? 'transition-[translate]'
          : 'invisible -translate-x-full transition-[translate,visibility]',
      )}
    >
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-border px-2">
        <Button variant="ghost" size="icon" onClick={closeFiles} aria-label="Close files">
          <RiArrowLeftSLine className="size-4" />
        </Button>
        <h2 id={titleId} className="text-xs tracking-widest text-muted-foreground">
          FILES
        </h2>
        <div className="size-8" aria-hidden />
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <FilesDrawerContext.Provider value={closeFiles}>{children}</FilesDrawerContext.Provider>
      </div>
    </div>,
    document.body,
  );
}
