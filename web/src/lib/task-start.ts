import { planOutputTarget, taskLabel } from '@/lib/plan-naming';

export interface TaskStartContext {
  taskId: number;
  taskSlug: string;
  projectDir: string;
  planFilePath: string;
  planSkill: string;
  implementSkill: string;
}

interface TaskLaunch {
  prompt: string;
  scopeLabel: string;
  containerMode?: 'host' | 'container';
  taskId: number;
  implementing?: boolean;
}

export function planTaskLaunch(ctx: TaskStartContext, replan = false): TaskLaunch {
  const target = planOutputTarget(ctx.projectDir, ctx.taskSlug, ctx.planFilePath || null);
  const prompt = replan
    ? `Use ${ctx.planSkill} to replan ${ctx.taskSlug}, existing plan at ${target}. Replan based on the updated task description.`
    : `Use ${ctx.planSkill} to plan ${ctx.taskSlug}, output plan to ${target}`;
  return {
    prompt,
    scopeLabel: `${replan ? 'replan' : 'plan'}: ${taskLabel(ctx.taskId)}`,
    // Planning is read-only analysis, so it skips the container sandbox.
    containerMode: 'host',
    taskId: ctx.taskId,
  };
}

export function implementTaskLaunch(
  ctx: TaskStartContext,
  opts: { needsPlan: boolean; containerEnabled: boolean },
): TaskLaunch {
  const prompt =
    opts.needsPlan && ctx.planFilePath
      ? `Use ${ctx.implementSkill} for ${ctx.taskSlug}, plan at ${ctx.projectDir}/${ctx.planFilePath}`
      : `Use ${ctx.implementSkill} for ${ctx.taskSlug}`;
  return {
    prompt,
    scopeLabel: `impl: ${taskLabel(ctx.taskId)}`,
    containerMode: opts.containerEnabled ? 'container' : undefined,
    taskId: ctx.taskId,
    implementing: true,
  };
}
