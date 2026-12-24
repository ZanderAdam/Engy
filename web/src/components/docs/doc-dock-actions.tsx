'use client';

import type { IDockviewHeaderActionsProps } from 'dockview';
import { RiMore2Line } from '@remixicon/react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useIsMobile } from '@/hooks/use-mobile';
import { closeGroupPanels } from './doc-tab-close';

export function DocDockActions({ activePanel, group, panels }: IDockviewHeaderActionsProps) {
  const isMobile = useIsMobile();
  if (!isMobile || !activePanel) return null;

  const isOnlyTab = panels.length <= 1;
  const isLast = panels[panels.length - 1]?.id === activePanel.id;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Document tab actions"
          className="flex h-full w-10 items-center justify-center border-l border-border text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <RiMore2Line className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48 [&_[role=menuitem]]:min-h-10">
        <DropdownMenuItem onSelect={() => activePanel.api.close()}>Close</DropdownMenuItem>
        <DropdownMenuItem
          disabled={isOnlyTab}
          onSelect={() => closeGroupPanels(group, activePanel.id, 'others')}
        >
          Close others
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={isLast}
          onSelect={() => closeGroupPanels(group, activePanel.id, 'right')}
        >
          Close tabs to the right
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={isOnlyTab}
          onSelect={() => closeGroupPanels(group, activePanel.id, 'all')}
        >
          Close all tabs
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
