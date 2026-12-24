'use client';

import { RiFolderLine } from '@remixicon/react';
import { Button } from '@/components/ui/button';
import { useMobileOverlay } from './mobile-overlay-context';

export function MobileFilesToggle() {
  const { overlay, openOverlay, closeFiles, filesAvailable } = useMobileOverlay();
  if (!filesAvailable) return null;
  const isOpen = overlay === 'files';

  return (
    <Button
      variant="outline"
      size="icon-sm"
      aria-pressed={isOpen}
      onClick={() => (isOpen ? closeFiles() : openOverlay('files'))}
      aria-label="Toggle files"
    >
      <RiFolderLine className="size-3.5" />
    </Button>
  );
}
