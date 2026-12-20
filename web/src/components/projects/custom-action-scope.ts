import { projectGroupKey } from '@/components/terminal/group-key';
import type { TerminalScope } from '@/components/terminal/types';

interface CustomActionTarget {
  label: string;
  command: string;
  repo: string;
}

interface CustomActionContext {
  workspaceSlug: string;
  projectSlug: string;
  projectId: number;
  worktreeBranch?: string;
  worktreeRepoMap: Map<string, string>;
}

export function buildCustomActionScope(
  action: CustomActionTarget,
  ctx: CustomActionContext,
): TerminalScope {
  const scopeLabel = `action: ${action.label}`;
  return {
    scopeType: 'project',
    scopeLabel,
    renamedLabel: scopeLabel,
    workingDir: ctx.worktreeRepoMap.get(action.repo) ?? action.repo,
    command: action.command,
    runOnce: true,
    groupKey: projectGroupKey(ctx.workspaceSlug, ctx.projectSlug, ctx.worktreeBranch),
    workspaceSlug: ctx.workspaceSlug,
    projectId: ctx.projectId,
    projectSlug: ctx.projectSlug,
    worktreeBranch: ctx.worktreeBranch,
  };
}
