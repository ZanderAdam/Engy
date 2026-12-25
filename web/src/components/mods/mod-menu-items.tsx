'use client';

import { RiCheckLine, RiErrorWarningLine } from '@remixicon/react';
import { DropdownMenuItem, DropdownMenuLabel } from '@/components/ui/dropdown-menu';
import {
  useVirtualNavigate,
  useVirtualPathname,
  useVirtualSearchParams,
} from '@/components/tabs/tab-context';
import { activeModId, projectHref } from '@/components/layout/header/sections';
import { ModIcon } from './mod-icon';
import type { ModError, ModInfo } from './types';

interface ModMenuItemsProps {
  basePath: string;
  mods: ModInfo[];
  errors: ModError[];
  onSelect?: () => void;
}

export function ModMenuItems({ basePath, mods, errors, onSelect }: ModMenuItemsProps) {
  const pathname = useVirtualPathname();
  const search = useVirtualSearchParams();
  const navigate = useVirtualNavigate();
  const activeId = activeModId(pathname, basePath);

  return (
    <>
      {mods.map((mod) => (
        <DropdownMenuItem
          key={mod.id}
          aria-current={mod.id === activeId || undefined}
          onSelect={() => {
            navigate.push(projectHref({ pathname, basePath, search }, `mods/${mod.id}`));
            onSelect?.();
          }}
        >
          <ModIcon icon={mod.icon} className="size-3" />
          <span>{mod.label}</span>
          {mod.id === activeId && <RiCheckLine className="ml-auto size-3" />}
        </DropdownMenuItem>
      ))}
      {errors.length > 0 && <DropdownMenuLabel>Mods that did not load</DropdownMenuLabel>}
      {errors.map((error) => (
        // An item, so that the arrow keys reach it.
        <DropdownMenuItem
          key={`${error.sourcePath}:${error.message}`}
          onSelect={(event) => event.preventDefault()}
          className="max-w-[min(24rem,calc(100vw-2rem))] items-start"
        >
          <RiErrorWarningLine className="size-3.5 shrink-0 text-amber-500" />
          <p className="min-w-0 break-all whitespace-normal">
            {error.sourcePath}: <span className="text-muted-foreground">{error.message}</span>
          </p>
        </DropdownMenuItem>
      ))}
    </>
  );
}
