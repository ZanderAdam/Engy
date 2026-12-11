'use client';

import { RiTaskLine } from '@remixicon/react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useRequestNewTask } from '@/components/projects/new-task-request';
import type { ProjectRef } from './command-center/new-terminal-scope';
import { useProjectTerminalScope } from './use-terminal-scope';

export function ProjectNewTaskButton({
  project,
  projectLabel,
  className,
  iconClassName,
  tooltipSide,
  onRequested,
}: {
  project: ProjectRef;
  projectLabel: string | undefined;
  className: string;
  iconClassName: string;
  tooltipSide?: 'left';
  onRequested?: () => void;
}) {
  const { projectId } = useProjectTerminalScope(project.workspaceSlug, project.projectSlug);
  const requestNewTask = useRequestNewTask();
  if (projectId === undefined) return null;

  const label = `New task in ${projectLabel}`;
  const button = (
    <button
      type="button"
      onClick={() => {
        requestNewTask(projectId);
        onRequested?.();
      }}
      aria-label={label}
      className={className}
    >
      <RiTaskLine className={iconClassName} />
    </button>
  );
  if (!tooltipSide) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side={tooltipSide}>{label}</TooltipContent>
    </Tooltip>
  );
}
