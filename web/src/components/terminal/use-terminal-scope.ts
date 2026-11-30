"use client";

import {
  useVirtualParams,
  useVirtualPathname,
  useVirtualSearchParams,
} from "@/components/tabs/tab-context";
import { trpc } from "@/lib/trpc";
import { buildContextBlock } from '@/lib/shell';
import {
  buildAgentCommand,
  getMcpUrl,
  coerceAgentTypeId,
  type AgentTypeId,
  type WorkspaceAgentSettings,
} from '@/lib/agent-types';
import { useProjectWorktreeMap } from '@/hooks/use-project-worktree-map';
import type { TerminalScope } from "./types";
import { projectGroupKey, shellGroupKey, workspaceGroupKey, normalizeWtParam } from './group-key';

// ── Default terminal scope logic — DO NOT CHANGE ──────────────────────
// When starting Claude from the terminal panel (not task quick actions):
//   - Working dir = projectDir (so Claude has project context)
//   - Additional dirs = ALL repos via --add-dir flags
// This is DIFFERENT from task quick actions which start in the 1st repo.
// See shell.ts buildQuickActionDirs() for the quick-action logic.
export function isPrsTabPath(pathname: string): boolean {
  return /\/projects\/[^/]+\/prs(\/|$)/.test(pathname);
}

export function deriveScope(
  workspaceSlug: string,
  workspaceDir: string,
  repos: string[],
  workspaceId: number,
  projectSlug?: string,
  projectId?: number,
  worktreeBranch?: string,
  earsBdd?: boolean,
  agentType: AgentTypeId = 'claude',
  agentSettings?: WorkspaceAgentSettings | null,
): TerminalScope {
  if (projectSlug && projectId !== undefined) {
    const projectDir = `${workspaceDir}/projects/${projectSlug}`;
    const systemPrompt = buildContextBlock({
      workspace: { id: workspaceId, slug: workspaceSlug },
      project: { id: projectId, slug: projectSlug, dir: projectDir },
      repos,
      earsBdd,
    });
    return {
      scopeType: 'project',
      scopeLabel: worktreeBranch
        ? `project: ${projectSlug} (${worktreeBranch})`
        : `project: ${projectSlug}`,
      workingDir: projectDir,
      command: buildAgentCommand(agentType, {
        systemPrompt,
        additionalDirs: repos,
        mcpUrl: getMcpUrl(),
        agentSettings,
      }),
      groupKey: projectGroupKey(workspaceSlug, projectSlug, worktreeBranch),
      workspaceSlug,
      projectId,
      projectSlug,
      worktreeBranch,
      agentType,
      agentContext: { systemPrompt, additionalDirs: repos, agentSettings },
    };
  }

  const systemPrompt = buildContextBlock({
    workspace: { id: workspaceId, slug: workspaceSlug },
    repos,
    earsBdd,
  });
  return {
    scopeType: 'workspace',
    scopeLabel: workspaceSlug,
    workingDir: workspaceDir,
    command: buildAgentCommand(agentType, {
      systemPrompt,
      additionalDirs: repos,
      mcpUrl: getMcpUrl(),
      agentSettings,
    }),
    groupKey: workspaceGroupKey(workspaceSlug),
    workspaceSlug,
    agentType,
    agentContext: { systemPrompt, additionalDirs: repos, agentSettings },
  };
}

export function deriveShellScope(scope: TerminalScope): TerminalScope {
  return {
    ...scope,
    command: undefined,
    agentType: undefined,
    groupKey: shellGroupKey(scope.groupKey),
    scopeLabel: `shell: ${scope.scopeLabel}`,
  };
}

export function useBottomTerminalScope(): TerminalScope {
  const scope = useTerminalScope();
  return deriveShellScope(scope);
}

export function isResolvedTerminalScope(scope: TerminalScope): boolean {
  if (!scope.workingDir) return false;
  return scope.scopeType !== 'project' || scope.projectId !== undefined;
}

export function useTerminalScope(): TerminalScope {
  const params = useVirtualParams();
  const searchParams = useVirtualSearchParams();
  const pathname = useVirtualPathname();
  const workspaceSlug = params.workspace ?? '';
  const { data: workspace } = trpc.workspace.get.useQuery(
    { slug: workspaceSlug },
    { enabled: !!workspaceSlug },
  );
  // Combined mode shares one project groupKey across worktrees, so `?wt` is ignored.
  const combined = workspace?.combinedWorktrees ?? false;
  const ignoresWt = combined || isPrsTabPath(pathname);
  const worktreeBranch = ignoresWt ? undefined : normalizeWtParam(searchParams.get('wt'));
  return useScopeFor(workspaceSlug, params.project, worktreeBranch);
}

export function useProjectTerminalScope(workspaceSlug: string, projectSlug: string): TerminalScope {
  return useScopeFor(workspaceSlug, projectSlug);
}

function useScopeFor(
  workspaceSlug: string,
  projectSlug: string | undefined,
  worktreeBranch?: string,
): TerminalScope {
  const { data: workspace } = trpc.workspace.get.useQuery(
    { slug: workspaceSlug },
    { enabled: !!workspaceSlug },
  );

  const { data: project } = trpc.project.getBySlug.useQuery(
    { workspaceId: workspace?.id ?? 0, slug: projectSlug ?? '' },
    { enabled: !!workspace && !!projectSlug },
  );

  const { repoMap: worktreeRepoMap } = useProjectWorktreeMap({
    projectId: worktreeBranch ? project?.id : undefined,
  });

  if (!workspace) {
    return {
      scopeType: 'workspace',
      scopeLabel: workspaceSlug,
      workingDir: '',
      command: buildAgentCommand('claude', { mcpUrl: getMcpUrl() }),
      groupKey: workspaceGroupKey(workspaceSlug),
      workspaceSlug,
      agentType: 'claude',
      agentContext: {},
    };
  }

  const agentType = coerceAgentTypeId(workspace.defaultAgentType);

  if (projectSlug && !project) {
    return {
      scopeType: 'project',
      scopeLabel: worktreeBranch
        ? `project: ${projectSlug} (${worktreeBranch})`
        : `project: ${projectSlug}`,
      workingDir: `${workspace.resolvedDir}/projects/${projectSlug}`,
      command: buildAgentCommand(agentType, {
        mcpUrl: getMcpUrl(),
        agentSettings: workspace.agentSettings,
      }),
      groupKey: projectGroupKey(workspaceSlug, projectSlug, worktreeBranch),
      workspaceSlug,
      projectSlug,
      agentType,
      agentContext: { agentSettings: workspace.agentSettings },
    };
  }

  const repos = Array.isArray(workspace.repos) ? (workspace.repos as string[]) : [];
  const effectiveRepos = worktreeBranch
    ? repos.map((r) => worktreeRepoMap.get(r) ?? r)
    : repos;

  return deriveScope(
    workspaceSlug,
    workspace.resolvedDir,
    effectiveRepos,
    workspace.id,
    projectSlug,
    project?.id,
    worktreeBranch,
    workspace.earsBdd ?? false,
    agentType,
    workspace.agentSettings,
  );
}
