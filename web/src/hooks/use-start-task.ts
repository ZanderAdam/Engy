'use client';

import { resolveAgentSkills } from '@/lib/agent-types';
import { implementTaskLaunch, planTaskLaunch, type TaskStartContext } from '@/lib/task-start';
import { useQuickAction, type QuickActionTarget } from '@/hooks/use-quick-action';

interface StartTaskInput {
  taskId: number;
  taskSlug: string;
  planFilePath: string;
}

export function useStartTask(target?: QuickActionTarget) {
  const quickAction = useQuickAction(target);
  const { disabled, launch, workspace, project } = quickAction;
  // Quick actions launch claude (see useQuickAction), so claude's skills apply.
  const skills = resolveAgentSkills(workspace ?? {}, 'claude');

  function contextFor(input: StartTaskInput): TaskStartContext | null {
    const projectDir = project?.projectDir;
    if (disabled || !projectDir || !input.taskSlug) return null;
    return { ...input, projectDir, ...skills };
  }

  function startPlan(input: StartTaskInput, replan = false): boolean {
    const ctx = contextFor(input);
    if (!ctx) return false;
    launch(planTaskLaunch(ctx, replan));
    return true;
  }

  function startImplement(input: StartTaskInput & { needsPlan: boolean }): boolean {
    const ctx = contextFor(input);
    if (!ctx) return false;
    launch(
      implementTaskLaunch(ctx, {
        needsPlan: input.needsPlan,
        containerEnabled: workspace?.containerEnabled ?? false,
      }),
    );
    return true;
  }

  return { ...quickAction, startPlan, startImplement };
}
