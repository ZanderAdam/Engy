import { RiFolderOpenLine } from '@remixicon/react';
import { VLink } from '@/components/tabs/virtual-link';

export function NoDirectoryState() {
  return (
    <div className="flex flex-1 min-h-0 flex-col items-center justify-center gap-3">
      <RiFolderOpenLine className="size-10 text-muted-foreground/50" />
      <p className="text-sm text-muted-foreground">No directory selected.</p>
      <p className="text-xs text-muted-foreground">
        Choose a directory on the home page to browse its files, diffs and terminal.
      </p>
      <VLink href="/" className="text-xs text-primary underline">
        Go to home
      </VLink>
    </div>
  );
}
