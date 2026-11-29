import { existsSync } from 'node:fs';
import path from 'node:path';
import { TRPCError } from '@trpc/server';
import type { GitPatchSpec } from '@engy/common';
import { and, eq, gt, isNotNull, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import { agentSessions, projects, tasks, workspaces } from '../db/schema';
import { resolveProjectDir } from '../engy-dir/init';
import { REVIEW_GUIDE_FILE } from '../project/review-guide';
import { withApprovalRequiredModes } from '../../lib/agent-types';
import { spawnAgentTerminal } from '../terminal-dispatch';
import type { AppState } from '../trpc/context';
import { findCorrelatedSession } from '../trpc/routers/pr';
import { dispatchGitBranchFiles, dispatchGitFetch } from '../ws/server';
import { projectGroupKey, workspaceGroupKey } from '@/components/terminal/group-key';
import { buildReviewPrompt } from '../../lib/review-prompt';
import { AUTO_REVIEW_SPAWNER } from './auto-review-spawner';
import { DEFAULT_BASE_REF, openReviewWorktree } from './worktrees';

const STALE_SESSION_MS = 24 * 60 * 60 * 1000;

type AutoReviewSkipReason =
  | 'setting-off'
  | 'no-daemon'
  | 'concurrency-full'
  | 'already-reviewed'
  | 'open-failed';

type AutoReviewResult =
  | { started: true; sessionId: string }
  | { started: false; reason: AutoReviewSkipReason };

interface AutoReviewInput {
  workspaceId: number;
  repoFullName: string;
  prNumber: number;
}

type Workspace = typeof workspaces.$inferSelect;
type OpenedWorktree = Awaited<ReturnType<typeof openReviewWorktree>>;

function skip(reason: AutoReviewSkipReason): AutoReviewResult {
  return { started: false, reason };
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isOpen(socket: AppState['daemon']): boolean {
  return socket !== null && socket !== undefined && socket.readyState === socket.OPEN;
}

function countActiveSessions(state: AppState, workspace: Workspace): number {
  const staleThreshold = new Date(Date.now() - STALE_SESSION_MS).toISOString();
  const taskSessions =
    getDb()
      .select({ count: sql<number>`count(*)` })
      .from(agentSessions)
      .innerJoin(tasks, eq(agentSessions.taskId, tasks.id))
      .innerJoin(projects, eq(tasks.projectId, projects.id))
      .where(
        and(
          eq(projects.workspaceId, workspace.id),
          eq(agentSessions.status, 'active'),
          gt(agentSessions.updatedAt, staleThreshold),
          isNotNull(agentSessions.worktreePath),
        ),
      )
      .get()?.count ?? 0;

  let autoReviews = 0;
  for (const meta of state.terminalSessionMeta.values()) {
    const isWorking = meta.activityState !== 'idle' && meta.activityState !== 'done';
    if (
      meta.spawnedBy === AUTO_REVIEW_SPAWNER &&
      meta.workspaceSlug === workspace.slug &&
      isWorking
    ) {
      autoReviews++;
    }
  }
  return taskSessions + autoReviews + (state.pendingReviewSlots.get(workspace.id) ?? 0);
}

function reserveSlot(state: AppState, workspace: Workspace): boolean {
  if (countActiveSessions(state, workspace) >= (workspace.maxConcurrency ?? 1)) return false;
  state.pendingReviewSlots.set(workspace.id, (state.pendingReviewSlots.get(workspace.id) ?? 0) + 1);
  return true;
}

function releaseSlot(state: AppState, workspace: Workspace): void {
  const remaining = (state.pendingReviewSlots.get(workspace.id) ?? 1) - 1;
  if (remaining > 0) state.pendingReviewSlots.set(workspace.id, remaining);
  else state.pendingReviewSlots.delete(workspace.id);
}

type ProjectRef = Pick<typeof projects.$inferSelect, 'id' | 'slug' | 'projectDir'>;

const PROJECT_REF_COLUMNS = {
  id: projects.id,
  slug: projects.slug,
  projectDir: projects.projectDir,
};

function projectGuidePath(
  workspace: Workspace,
  project: ProjectRef | undefined,
): string | undefined {
  if (!project) return undefined;
  const guidePath = path.join(resolveProjectDir(workspace, project), REVIEW_GUIDE_FILE);
  return existsSync(guidePath) ? guidePath : undefined;
}

function findCorrelatedProject(worktree: OpenedWorktree): ProjectRef | undefined {
  const db = getDb();
  const session = findCorrelatedSession(db, {
    headBranch: worktree.headRefName,
    repo: worktree.repoPath,
    isCrossRepository: worktree.isCrossRepository,
  });
  if (!session?.taskId) return undefined;
  return db
    .select(PROJECT_REF_COLUMNS)
    .from(tasks)
    .innerJoin(projects, eq(tasks.projectId, projects.id))
    .where(eq(tasks.id, session.taskId))
    .get();
}

function findProjectBySlug(workspace: Workspace, slug: string): ProjectRef | undefined {
  return getDb()
    .select(PROJECT_REF_COLUMNS)
    .from(projects)
    .where(and(eq(projects.workspaceId, workspace.id), eq(projects.slug, slug)))
    .get();
}

interface ReviewTerminal {
  workingDir: string;
  label: string;
  prompt: string;
  untrustedRepo?: boolean;
}

function spawnReviewTerminal(
  state: AppState,
  workspace: Workspace,
  project: ProjectRef | undefined,
  { workingDir, label, prompt, untrustedRepo }: ReviewTerminal,
): { sessionId: string } | null {
  return spawnAgentTerminal(state, {
    agentType: 'claude',
    workingDir,
    description: `Review ${label}`,
    prompt,
    spawnedBy: AUTO_REVIEW_SPAWNER,
    scope: {
      scopeType: 'worktree',
      groupKey: project
        ? projectGroupKey(workspace.slug, project.slug)
        : workspaceGroupKey(workspace.slug),
      workspaceSlug: workspace.slug,
      projectId: project?.id,
      projectSlug: project?.slug,
    },
    mcpOrigin: `http://localhost:${process.env.PORT ?? '3000'}`,
    agentSettings: withApprovalRequiredModes(workspace.agentSettings),
    userSettingsOnly: untrustedRepo,
  });
}

async function spawnReviewSession(
  state: AppState,
  workspace: Workspace,
  worktree: OpenedWorktree,
  prNumber: number,
  project: ProjectRef | undefined,
): Promise<{ sessionId: string } | null> {
  const base = `origin/${worktree.baseRef ?? DEFAULT_BASE_REF}`;
  try {
    await dispatchGitFetch(worktree.worktreePath, base, state);
  } catch (err) {
    console.warn(`[auto-review] could not fetch ${base}, using the local ref:`, errorText(err));
  }
  const { mergeBase, head } = await dispatchGitBranchFiles(worktree.worktreePath, base, state);
  return spawnReviewTerminal(state, workspace, project, {
    workingDir: worktree.worktreePath,
    label: `PR #${prNumber}`,
    untrustedRepo: worktree.isCrossRepository,
    prompt: buildReviewPrompt({
      repoDir: worktree.worktreePath,
      spec: { kind: 'range', from: mergeBase, to: head },
      reviewGuide: projectGuidePath(workspace, project),
    }),
  });
}

export async function maybeStartAutoReview(
  state: AppState,
  input: AutoReviewInput,
): Promise<AutoReviewResult> {
  const workspace = getDb()
    .select()
    .from(workspaces)
    .where(eq(workspaces.id, input.workspaceId))
    .get();
  if (!workspace?.autoReviewOnRequest) return skip('setting-off');

  if (!isOpen(state.daemon) || !isOpen(state.terminalDaemon)) return skip('no-daemon');

  if (!reserveSlot(state, workspace)) return skip('concurrency-full');
  try {
    return await startReservedAutoReview(state, workspace, input);
  } finally {
    releaseSlot(state, workspace);
  }
}

async function startReservedAutoReview(
  state: AppState,
  workspace: Workspace,
  input: AutoReviewInput,
): Promise<AutoReviewResult> {
  const { workspaceId, repoFullName, prNumber } = input;
  let worktree;
  try {
    worktree = await openReviewWorktree(
      state,
      { workspaceId, repoFullName, prNumber },
      { cleanup: false },
    );
  } catch (err) {
    console.error(`[auto-review] open failed for ${repoFullName}#${prNumber}:`, errorText(err));
    return skip('open-failed');
  }

  const reviewedKey = `${repoFullName}#${prNumber}`;
  if (state.autoReviewedShas.get(reviewedKey) === worktree.headSha) return skip('already-reviewed');
  state.autoReviewedShas.set(reviewedKey, worktree.headSha);

  try {
    const spawned = await spawnReviewSession(
      state,
      workspace,
      worktree,
      prNumber,
      findCorrelatedProject(worktree),
    );
    if (!spawned) {
      state.autoReviewedShas.delete(reviewedKey);
      return skip('no-daemon');
    }
    return { started: true, sessionId: spawned.sessionId };
  } catch (err) {
    state.autoReviewedShas.delete(reviewedKey);
    console.error(`[auto-review] start failed for ${repoFullName}#${prNumber}:`, errorText(err));
    return skip('open-failed');
  }
}

async function withManualReviewSlot<T>(
  state: AppState,
  workspaceId: number,
  run: (workspace: Workspace) => Promise<T>,
): Promise<T> {
  const workspace = getDb().select().from(workspaces).where(eq(workspaces.id, workspaceId)).get();
  if (!workspace) throw new TRPCError({ code: 'NOT_FOUND', message: 'Workspace not found' });

  if (!isOpen(state.daemon) || !isOpen(state.terminalDaemon)) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'The Engy daemon is not connected. Start it, then try again.',
    });
  }
  if (!reserveSlot(state, workspace)) {
    throw new TRPCError({
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many agent sessions are running. Finish one, then try again.',
    });
  }
  try {
    return await run(workspace);
  } finally {
    releaseSlot(state, workspace);
  }
}

async function requireSpawned(
  spawn: () => Promise<{ sessionId: string } | null>,
): Promise<{ sessionId: string }> {
  let spawned;
  try {
    spawned = await spawn();
  } catch (err) {
    throw new TRPCError({
      code: 'INTERNAL_SERVER_ERROR',
      message: `Could not start the review: ${errorText(err)}`,
      cause: err,
    });
  }
  if (spawned) return spawned;
  throw new TRPCError({
    code: 'PRECONDITION_FAILED',
    message: 'The terminal daemon is not connected. Start it, then try again.',
  });
}

export function startManualReview(
  state: AppState,
  input: AutoReviewInput & { projectSlug?: string },
): Promise<{ sessionId: string }> {
  return withManualReviewSlot(state, input.workspaceId, async (workspace) => {
    const { workspaceId, repoFullName, prNumber, projectSlug } = input;
    const worktree = await openReviewWorktree(
      state,
      { workspaceId, repoFullName, prNumber },
      { cleanup: false },
    );
    const project = projectSlug
      ? findProjectBySlug(workspace, projectSlug)
      : findCorrelatedProject(worktree);
    return requireSpawned(() => spawnReviewSession(state, workspace, worktree, prNumber, project));
  });
}

interface LocalReviewInput {
  workspaceId: number;
  repoDir: string;
  worktreePath?: string;
  spec: GitPatchSpec;
  projectSlug?: string;
}

export function startLocalReview(
  state: AppState,
  input: LocalReviewInput,
): Promise<{ sessionId: string }> {
  return withManualReviewSlot(state, input.workspaceId, async (workspace) => {
    const { repoDir, worktreePath, spec, projectSlug } = input;
    const project = projectSlug ? findProjectBySlug(workspace, projectSlug) : undefined;
    const workingDir = worktreePath ?? repoDir;
    return requireSpawned(async () =>
      spawnReviewTerminal(state, workspace, project, {
        workingDir,
        label: path.basename(workingDir),
        prompt: buildReviewPrompt({
          repoDir,
          worktreePath,
          spec,
          reviewGuide: projectGuidePath(workspace, project),
        }),
      }),
    );
  });
}
