'use client';

import { useVirtualParams, useVirtualSearchParams } from '@/components/tabs/tab-context';
import { trpc } from '@/lib/trpc';
import { useSendToTerminal } from '@/components/terminal/use-send-to-terminal';
import {
  buildQuickActionDirs,
  buildContextBlock,
  shouldRequestAgentWorktree,
  withAgentWorktreeInstruction,
} from '@/lib/shell';
import { buildAgentCommand, getMcpUrl } from '@/lib/agent-types';
import { projectGroupKey, normalizeWtParam } from '@/components/terminal/group-key';
import { useProjectWorktreeMap } from '@/hooks/use-project-worktree-map';
import type { ContainerMode, TerminalScope } from '@/components/terminal/types';

export interface QuickActionTarget {
  workspaceSlug?: string;
  projectSlug?: string;
}

export function useQuickAction(target: QuickActionTarget = {}) {
  const params = useVirtualParams<{ workspace: string; project: string }>();
  const searchParams = useVirtualSearchParams();
  const workspaceSlug = target.workspaceSlug ?? params.workspace ?? '';
  const projectSlug = target.projectSlug ?? params.project ?? '';
  const targetsOtherProject =
    workspaceSlug !== params.workspace || (!!params.project && projectSlug !== params.project);

  const { data: workspace } = trpc.workspace.get.useQuery(
    { slug: workspaceSlug },
    { enabled: !!workspaceSlug },
  );
  const { data: project } = trpc.project.getBySlug.useQuery(
    { workspaceId: workspace?.id ?? 0, slug: projectSlug },
    { enabled: !!workspace && !!projectSlug },
  );

  // Combined mode runs quick actions on the default branch (worktrees are a
  // terminal-only dimension), so `?wt` is ignored for cwd and groupKey. `?wt`
  // names a worktree of the route's project, so another project ignores it too.
  const combined = workspace?.combinedWorktrees ?? false;
  const worktreeBranch =
    combined || targetsOtherProject ? undefined : normalizeWtParam(searchParams.get('wt'));

  const { repoMap: worktreeRepoMap } = useProjectWorktreeMap({
    projectId: worktreeBranch ? project?.id : undefined,
    combined,
  });

  const { openNewTerminal } = useSendToTerminal();

  const repos = Array.isArray(workspace?.repos) ? (workspace.repos as string[]) : [];
  const effectiveRepos = worktreeBranch
    ? repos.map((r) => worktreeRepoMap.get(r) ?? r)
    : repos;

  const projectDir = project?.projectDir;
  const { workingDir, additionalDirs } = buildQuickActionDirs(effectiveRepos, projectDir);
  const disabled = !workingDir || !projectDir;

  function launch(opts: {
    prompt: string;
    scopeLabel: string;
    containerMode?: ContainerMode;
    taskId?: number;
    linkTaskIds?: number[];
    implementing?: boolean;
  }) {
    if (!workingDir || !projectDir || !workspace || !project) return;
    const prompt = withAgentWorktreeInstruction(
      opts.prompt,
      shouldRequestAgentWorktree({
        implementing: !!opts.implementing,
        agentWorktrees: workspace.agentWorktrees ?? false,
        worktreeBranch,
      }),
    );
    const ctx = buildContextBlock({
      workspace: { id: workspace.id, slug: workspaceSlug },
      project: { id: project.id, slug: projectSlug, dir: projectDir },
      repos: effectiveRepos,
      earsBdd: workspace.earsBdd ?? false,
    });
    const isContainer = opts.containerMode === 'container';
    const scope: TerminalScope = {
      scopeType: 'project',
      scopeLabel: opts.scopeLabel,
      workingDir,
      // Always claude: quick actions mirror background execution, which the
      // server runs as claude (see execution.ts buildPromptForTask) — keep the
      // two in sync if this ever becomes agent-configurable.
      command: buildAgentCommand('claude', {
        prompt,
        systemPrompt: ctx,
        additionalDirs,
        dangerouslySkipPermissions: isContainer,
        mcpUrl: getMcpUrl(),
        agentSettings: workspace.agentSettings,
      }),
      groupKey: projectGroupKey(workspaceSlug, projectSlug, worktreeBranch),
      workspaceSlug,
      containerMode: opts.containerMode,
      taskId: opts.taskId,
      linkTaskIds: opts.linkTaskIds,
      projectId: project.id,
      projectSlug,
      agentType: 'claude',
      agentContext: { systemPrompt: ctx, additionalDirs, agentSettings: workspace.agentSettings },
    };
    openNewTerminal(scope);
  }

  return { disabled, launch, projectSlug, workspace, project };
}
