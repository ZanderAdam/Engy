'use client';

import { RiGitPullRequestLine } from '@remixicon/react';
import type { SessionPr } from '@/server/tasks/session-prs';

export function TaskPrLinks({ prs }: { prs: SessionPr[] }) {
  if (prs.length === 0) return null;

  return (
    <ul aria-label="Pull requests" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
      {prs.map((pr) => (
        <li key={pr.url} className="min-w-0">
          <a
            href={pr.url}
            target="_blank"
            rel="noopener noreferrer"
            title={pr.title ?? undefined}
            className="flex min-w-0 items-center gap-1 text-muted-foreground hover:text-foreground"
          >
            <RiGitPullRequestLine className="size-3.5 shrink-0" />
            <span className="truncate">
              {pr.repoFullName}#{pr.number}
            </span>
            {pr.title && <span className="max-w-80 min-w-0 flex-1 truncate">{pr.title}</span>}
          </a>
        </li>
      ))}
    </ul>
  );
}
