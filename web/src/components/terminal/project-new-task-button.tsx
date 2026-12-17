'use client';

import { RiTaskLine } from '@remixicon/react';
import { useRequestNewTask } from '@/components/projects/new-task-request';
import type { ProjectRef } from './command-center/new-terminal-scope';
import { useProjectTerminalScope } from './use-terminal-scope';

export function ProjectNewTaskButton({
  project,
  projectLabel,
  className,
  onRequested,
}: {
  project: ProjectRef;
  projectLabel: string | undefined;
  className: string;
  onRequested: () => void;
}) {
  const { projectId } = useProjectTerminalScope(project.workspaceSlug, project.projectSlug);
  const requestNewTask = useRequestNewTask();
  if (projectId === undefined) return null;

  return (
    <button
      type="button"
      onClick={() => {
        requestNewTask(projectId);
        onRequested();
      }}
      aria-label={`New task in ${projectLabel}`}
      className={className}
    >
      <RiTaskLine className="size-3.5" />
    </button>
  );
}
