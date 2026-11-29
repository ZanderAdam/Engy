import path from 'node:path';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { TRPCError } from '@trpc/server';
import { router, publicProcedure } from '../trpc';
import {
  dispatchGitStatus,
  dispatchGitLog,
  dispatchGitShow,
  dispatchGitPatch,
  dispatchGitBranchFiles,
  dispatchGitBranch,
  dispatchGitDefaultBase,
  dispatchGitFetch,
  dispatchGitWorktreeList,
} from '../../ws/server';
import { getDb } from '../../db/client';
import { workspaces } from '../../db/schema';
import { resolveReviewScope } from '../../review/review-scope';
import { assertWithinAllowedRoots } from '../../lib/path-security';
import type { GitWorktreeEntry } from '@engy/common';

type WorktreeLocation = 'local' | { coderWorkspace: string };

export interface TaggedWorktreeEntry extends GitWorktreeEntry {
  location: WorktreeLocation;
}

/** Mirrors `GitPatchSpec` in `@engy/common` — which two snapshots to compare. */
export const patchSpecInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('staged'), head: z.string().optional() }),
  z.object({ kind: z.literal('unstaged') }),
  z.object({ kind: z.literal('commit'), hash: z.string().min(1) }),
  z.object({ kind: z.literal('range'), from: z.string().min(1), to: z.string().optional() }),
]);

const worktreeInput = z.object({
  repoDir: z.string().min(1),
  worktreePath: z.string().optional(),
  coderWorkspace: z.string().optional(),
});

/**
 * Resolve the directory a git op should run in, refusing anything outside the
 * registered workspace roots.
 *
 * `repoDir`/`worktreePath` are caller-supplied absolute paths. Without this the
 * router would run `git log`/`git show`/`git status` against any repository
 * readable by the daemon's user — `file.ts` and `dir.ts` have always contained
 * their path inputs, and this router was simply missed.
 *
 * A `coderWorkspace` request is exempt because the path names a location on the
 * remote Coder workspace, not this filesystem, so local roots do not describe
 * it.
 *
 * TODO(security): the Coder branch is consequently unconstrained — neither
 * `coderWorkspace` nor the path is checked against the workspace's own
 * `coderConfig`. See "N13" in docs/projects/initial/security-audit-2026-07-26.md.
 */
function resolveGitDir(input: z.infer<typeof worktreeInput>): string {
  const dir = input.worktreePath ?? input.repoDir;
  if (!input.coderWorkspace) assertWithinAllowedRoots(dir);
  return dir;
}

export const diffRouter = router({
  getStatus: publicProcedure.input(worktreeInput).query(async ({ input, ctx }) => {
    const dir = resolveGitDir(input);
    return dispatchGitStatus(dir, ctx.state, input.coderWorkspace);
  }),

  getLog: publicProcedure
    .input(worktreeInput.extend({ maxCount: z.number().min(1).max(200).optional() }))
    .query(async ({ input, ctx }) => {
      const dir = resolveGitDir(input);
      return dispatchGitLog(dir, ctx.state, input.maxCount, input.coderWorkspace);
    }),

  /**
   * Unified diff text for one file, computed by git in the daemon. `contentId`
   * is never read — it is mixed into the query key so a working-tree or index
   * patch is refetched once the content behind it moves (see FR-GIT-310).
   */
  getPatch: publicProcedure
    .input(
      worktreeInput.extend({
        filePath: z.string().min(1),
        oldPath: z.string().optional(),
        spec: patchSpecInput,
        contentId: z.string().optional(),
      }),
    )
    .query(async ({ input, ctx }) => {
      const dir = resolveGitDir(input);
      return dispatchGitPatch(
        dir,
        input.filePath,
        input.spec,
        ctx.state,
        input.oldPath,
        input.coderWorkspace,
      );
    }),

  getCommitDiff: publicProcedure
    .input(worktreeInput.extend({ commitHash: z.string().min(1) }))
    .query(async ({ input, ctx }) => {
      const dir = resolveGitDir(input);
      return dispatchGitShow(dir, input.commitHash, ctx.state, input.coderWorkspace);
    }),

  getBranchDiff: publicProcedure
    .input(
      worktreeInput.extend({
        base: z.string().min(1),
        compareTo: z.enum(['worktree', 'head']).optional(),
      }),
    )
    .query(async ({ input, ctx }) => {
      const dir = resolveGitDir(input);
      try {
        const { files, mergeBase, head } = await dispatchGitBranchFiles(
          dir,
          input.base,
          ctx.state,
          input.coderWorkspace,
          input.compareTo,
        );
        return { files: files.map((f) => ({ ...f, staged: false })), mergeBase, head };
      } catch (err) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `Invalid base ref "${input.base}": ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }),

  fetchBase: publicProcedure
    .input(worktreeInput.extend({ base: z.string().min(1) }))
    .mutation(async ({ input, ctx }) => {
      const dir = resolveGitDir(input);
      return dispatchGitFetch(dir, input.base, ctx.state, input.coderWorkspace);
    }),

  /**
   * Branch alone, so a caller that keys on it — the diff surface's comment
   * threads — does not pay for the working-tree walk `getStatus` performs.
   */
  getBranch: publicProcedure
    .input(worktreeInput.extend({ forComments: z.boolean().optional() }))
    .query(async ({ input, ctx }) => {
      const dir = resolveGitDir(input);
      const reviewScope = input.forComments ? resolveReviewScope(getDb(), dir) : null;
      if (reviewScope) return { branch: reviewScope.branch, repoRoot: reviewScope.repoDir };
      try {
        return await dispatchGitBranch(dir, ctx.state, input.coderWorkspace);
      } catch {
        // A daemon older than GIT_BRANCH_REQUEST never answers it, and the diff
        // surface keys its comment threads on the branch — losing it hides every
        // comment. Status carries the same branch at the cost of a tree walk.
        const status = await dispatchGitStatus(dir, ctx.state, input.coderWorkspace);
        return { branch: status.branch, repoRoot: null };
      }
    }),

  getDefaultBase: publicProcedure.input(worktreeInput).query(async ({ input, ctx }) => {
    const dir = resolveGitDir(input);
    return dispatchGitDefaultBase(dir, ctx.state, input.coderWorkspace);
  }),

  getWorktrees: publicProcedure
    .input(z.object({ workspaceSlug: z.string(), repoDir: z.string().min(1) }))
    .query(async ({ input, ctx }) => {
      const db = getDb();
      const workspace = db
        .select()
        .from(workspaces)
        .where(eq(workspaces.slug, input.workspaceSlug))
        .get();

      if (!workspace) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `Workspace "${input.workspaceSlug}" not found`,
        });
      }

      const coderCfg =
        workspace.executionBackend === 'coder'
          ? (workspace.coderConfig as { workspace: string; repoBasePath: string } | null)
          : null;

      const results: TaggedWorktreeEntry[] = [];

      // Same containment as resolveGitDir — the local branch below runs against
      // this filesystem. The Coder branch further down builds its path from the
      // workspace's own coderConfig, not from caller input.
      assertWithinAllowedRoots(input.repoDir);

      let localError: unknown;
      try {
        const { worktrees } = await dispatchGitWorktreeList(input.repoDir, ctx.state);
        for (const wt of worktrees) {
          results.push({ ...wt, location: 'local' });
        }
      } catch (err) {
        localError = err;
        console.error('[diff.getWorktrees] local worktree list failed:', err);
      }

      if (coderCfg?.workspace && coderCfg?.repoBasePath) {
        const remoteRepoPath = path.posix.join(coderCfg.repoBasePath, path.basename(input.repoDir));
        try {
          const { worktrees } = await dispatchGitWorktreeList(
            remoteRepoPath,
            ctx.state,
            coderCfg.workspace,
          );
          for (const wt of worktrees) {
            results.push({ ...wt, location: { coderWorkspace: coderCfg.workspace } });
          }
        } catch (err) {
          console.error('[diff.getWorktrees] coder worktree list failed:', err);
          if (localError !== undefined) {
            throw localError;
          }
        }
      } else if (localError !== undefined) {
        throw localError;
      }

      return results;
    }),
});
