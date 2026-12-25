'use client';

import { RiRefreshLine } from '@remixicon/react';
import { Button } from '@/components/ui/button';
import type { ModTarget } from './target';

interface ModBarProps {
  name: string;
  target: ModTarget | null;
  onReload: () => void;
  children?: React.ReactNode;
}

export function ModBar({ name, target, onReload, children }: ModBarProps) {
  return (
    <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-2 text-xs">
      <span className="max-w-[35%] truncate font-semibold">{name}</span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground" title={target?.title}>
        {target ? `Sends to: ${target.title}` : 'No agent terminal'}
      </span>
      {children}
      <Button variant="ghost" size="icon-sm" onClick={onReload} aria-label="Reload" title="Reload">
        <RiRefreshLine className="size-3.5" />
      </Button>
    </div>
  );
}
