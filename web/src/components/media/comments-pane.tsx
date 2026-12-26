'use client';

import type { ReactNode } from 'react';
import { RiCloseLine } from '@remixicon/react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

interface CommentsPaneProps {
  open: boolean;
  compact: boolean;
  onClose: () => void;
  children: ReactNode;
}

/** Hidden with CSS, never unmounted: a half-typed reply must survive. */
export function CommentsPane({ open, compact, onClose, children }: CommentsPaneProps) {
  return (
    <aside
      className={cn(
        'flex min-h-0 shrink-0 flex-col border-t border-border',
        compact
          ? 'h-1/2 min-h-[min(16rem,100%)]'
          : 'h-2/5 @2xl:h-auto @2xl:w-72 @2xl:border-t-0 @2xl:border-l',
        !open && 'hidden',
      )}
    >
      {compact && (
        <div className="flex shrink-0 items-center justify-between border-b border-border pl-2">
          <span className="text-xs font-medium">Comments</span>
          <Button
            variant="ghost"
            size="icon"
            className="size-10"
            aria-label="Close comments"
            onClick={onClose}
          >
            <RiCloseLine />
          </Button>
        </div>
      )}
      <div className="min-h-0 flex-1">{children}</div>
    </aside>
  );
}
