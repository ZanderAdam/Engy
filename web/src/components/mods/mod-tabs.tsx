'use client';

import { useEffect, useState } from 'react';
import { RiArrowDownSLine, RiErrorWarningLine } from '@remixicon/react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { VLink } from '@/components/tabs/virtual-link';
import { useVirtualPathname, useVirtualSearchParams } from '@/components/tabs/tab-context';
import { activeModId, projectHref } from '@/components/layout/header/sections';
import { useShortcut } from '@/lib/shortcuts';
import { cn } from '@/lib/utils';
import { ModIcon } from './mod-icon';
import { ModMenuItems } from './mod-menu-items';
import { useProjectMods } from './use-project-mods';

interface ModTabsProps {
  workspaceId: number;
  projectId: number;
  basePath: string;
}

// A clipped tab must not take the keyboard focus.
function useClippedInert(count: number) {
  const [row, setRow] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!row) return;
    const apply = () => {
      const tabs = Array.from(row.children) as HTMLElement[];
      for (const tab of tabs) tab.inert = tab.offsetTop > tabs[0].offsetTop;
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(row);
    return () => observer.disconnect();
  }, [row, count]);
  return setRow;
}

export function ModTabs({ workspaceId, projectId, basePath }: ModTabsProps) {
  const { mods, errors } = useProjectMods(workspaceId, projectId);
  const pathname = useVirtualPathname();
  const search = useVirtualSearchParams();
  const [menuOpen, setMenuOpen] = useState(false);
  const hasEntries = mods.length > 0 || errors.length > 0;
  useShortcut('goMods', () => setMenuOpen(true), hasEntries);
  const activeId = activeModId(pathname, basePath);
  const rowRef = useClippedInert(mods.length);

  if (!hasEntries) return <div className="flex-1" />;

  return (
    <>
      {/* A tab that does not fit wraps to a second line, which is clipped. */}
      <div ref={rowRef} className="flex h-9 min-w-0 flex-1 flex-wrap overflow-clip">
        {mods.map((mod) => (
          <VLink
            key={mod.id}
            href={projectHref({ pathname, basePath, search }, `mods/${mod.id}`)}
            className={cn(
              'relative flex h-9 items-center gap-1.5 px-3 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground',
              mod.id === activeId &&
                'text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-foreground',
            )}
          >
            <ModIcon icon={mod.icon} className="size-3.5" />
            {mod.label}
          </VLink>
        ))}
      </div>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger className="flex shrink-0 items-center gap-1 px-3 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground">
          {errors.length > 0 && (
            <RiErrorWarningLine aria-label="Mod errors" className="size-3.5 text-amber-500" />
          )}
          Mods
          <RiArrowDownSLine className="size-3.5" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-[12rem] w-auto">
          <ModMenuItems basePath={basePath} mods={mods} errors={errors} />
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
