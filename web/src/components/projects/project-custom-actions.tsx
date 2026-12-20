'use client';

import { useCallback, type ElementType } from 'react';
import {
  RiBugLine,
  RiErrorWarningLine,
  RiFlaskLine,
  RiHammerLine,
  RiPlayLine,
  RiRocketLine,
  RiTerminalBoxLine,
} from '@remixicon/react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useVirtualSearchParams } from '@/components/tabs/tab-context';
import { useSendToTerminal } from '@/components/terminal/use-send-to-terminal';
import { normalizeWtParam } from '@/components/terminal/group-key';
import { useProjectWorktreeMap } from '@/hooks/use-project-worktree-map';
import { useOnFileChange, useWatchPaths } from '@/contexts/events-context';
import type { CustomActionIcon } from '@/lib/custom-actions';
import { trpc } from '@/lib/trpc';
import { buildCustomActionScope } from './custom-action-scope';

const ACTION_ICONS: Record<CustomActionIcon, ElementType> = {
  play: RiPlayLine,
  build: RiHammerLine,
  test: RiFlaskLine,
  debug: RiBugLine,
  terminal: RiTerminalBoxLine,
  deploy: RiRocketLine,
};

interface ProjectCustomActionsProps {
  workspaceSlug: string;
  projectSlug: string;
  projectId: number;
  projectDir: string | null;
  combinedWorktrees: boolean;
}

export function ProjectCustomActions({
  workspaceSlug,
  projectSlug,
  projectId,
  projectDir,
  combinedWorktrees,
}: ProjectCustomActionsProps) {
  const searchParams = useVirtualSearchParams();
  const worktreeBranch = combinedWorktrees
    ? undefined
    : normalizeWtParam(searchParams.get('wt'));
  const { repoMap } = useProjectWorktreeMap({
    projectId: worktreeBranch ? projectId : undefined,
    combined: combinedWorktrees,
  });
  const { openNewTerminal } = useSendToTerminal();
  const { data, refetch } = trpc.project.customActions.useQuery(
    { projectId },
    { refetchOnWindowFocus: true },
  );
  const projectActionsFile = projectDir ? `${projectDir}/actions.json` : null;
  useWatchPaths(workspaceSlug, projectActionsFile ? [projectActionsFile] : []);
  useOnFileChange(
    useCallback(
      (changedPath: string) => {
        if (changedPath === projectActionsFile) void refetch();
      },
      [projectActionsFile, refetch],
    ),
  );

  if (!data || (data.actions.length === 0 && data.errors.length === 0)) return null;

  return (
    <TooltipProvider delayDuration={300}>
      <div className="ml-auto flex items-center gap-1" aria-label="Project actions">
        {data.actions.map((action) => {
          const Icon = ACTION_ICONS[action.icon ?? 'play'];
          return (
            <Tooltip key={`${action.repo}:${action.label}`}>
              <TooltipTrigger asChild>
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() =>
                    openNewTerminal(
                      buildCustomActionScope(action, {
                        workspaceSlug,
                        projectSlug,
                        projectId,
                        worktreeBranch,
                        worktreeRepoMap: repoMap,
                      }),
                    )
                  }
                >
                  <Icon />
                  {action.label}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" className="max-w-md">
                <p className="font-mono break-all">{action.command}</p>
                <p className="text-muted-foreground break-all">from {action.sourcePath}</p>
              </TooltipContent>
            </Tooltip>
          );
        })}
        {data.errors.length > 0 && (
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                role="img"
                aria-label="Action file errors"
                className="flex items-center text-amber-500"
              >
                <RiErrorWarningLine className="size-4" />
              </span>
            </TooltipTrigger>
            <TooltipContent side="bottom" className="max-w-md">
              {data.errors.map((error) => (
                <p key={`${error.sourcePath}:${error.message}`} className="break-all">
                  {error.sourcePath}: {error.message}
                </p>
              ))}
            </TooltipContent>
          </Tooltip>
        )}
      </div>
    </TooltipProvider>
  );
}
