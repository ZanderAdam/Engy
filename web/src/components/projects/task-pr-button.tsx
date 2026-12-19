'use client';

import { RiGitPullRequestLine } from '@remixicon/react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import type { SessionPr } from '@/server/tasks/session-prs';

const CHIP_CLASS =
  'flex shrink-0 cursor-pointer items-center gap-0.5 p-0.5 text-[10px] leading-none text-muted-foreground transition-colors hover:text-foreground';

function prLabel(pr: SessionPr): string {
  const name = `${pr.repoFullName}#${pr.number}`;
  return pr.title ? `${name} ${pr.title}` : name;
}

export function TaskPrButton({ prs }: { prs: SessionPr[] }) {
  if (prs.length === 0) return null;

  if (prs.length === 1) {
    const pr = prs[0];
    return (
      <TooltipProvider delayDuration={300}>
        <Tooltip>
          <TooltipTrigger asChild>
            <a
              href={pr.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Open pull request ${prLabel(pr)}`}
              className={CHIP_CLASS}
              onClick={(e) => e.stopPropagation()}
            >
              <RiGitPullRequestLine className="size-3.5" />#{pr.number}
            </a>
          </TooltipTrigger>
          <TooltipContent side="top" className="text-xs">
            {prLabel(pr)}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    );
  }

  return (
    <TooltipProvider delayDuration={300}>
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={`Open pull request (${prs.length} pull requests)`}
                className={CHIP_CLASS}
                onClick={(e) => e.stopPropagation()}
              >
                <RiGitPullRequestLine className="size-3.5" />
                {prs.length}
              </button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="top" className="text-xs">
            {prs.length} pull requests
          </TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="start" onClick={(e) => e.stopPropagation()}>
          {prs.map((pr) => (
            <DropdownMenuItem key={pr.url} asChild>
              <a href={pr.url} target="_blank" rel="noopener noreferrer">
                <RiGitPullRequestLine className="size-4" />
                <span className="flex max-w-80 min-w-0 gap-1">
                  <span className="max-w-40 shrink-0 truncate">{pr.repoFullName}</span>
                  <span className="shrink-0">#{pr.number}</span>
                  {pr.title && <span className="truncate">{pr.title}</span>}
                </span>
              </a>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </TooltipProvider>
  );
}
