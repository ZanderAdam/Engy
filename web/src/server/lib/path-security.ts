import os from 'node:os';
import path from 'node:path';
import { TRPCError } from '@trpc/server';
import { getDb, getEngyDir } from '../db/client';
import { workspaces } from '../db/schema';

/**
 * True when `candidate` is equal to, or nested within, `root`.
 *
 * Deliberately a lexical comparison — it does NOT follow symlinks. Resolving
 * them would only matter against someone who could plant a symlink inside a
 * registered repo, and that actor already has a shorter route to the same
 * result: `workspace.create` accepts any path as a repo, so anything that can
 * reach tRPC can register a directory and read it legitimately, and an agent
 * given a PTY by `terminal_spawn` can just `cd` out of the repo. Containment
 * here is a guard rail against mistakes and stray paths, not a boundary against
 * an attacker — see the same reasoning already recorded in
 * `ws/terminal-server.ts` for why the terminal endpoint isn't contained either.
 */
function isWithin(candidate: string, root: string): boolean {
  const c = path.resolve(candidate);
  const r = path.resolve(root);
  return c === r || c.startsWith(r + path.sep);
}

/** Every path registered as a workspace repo. */
export function listAllWorkspaceRepos(): string[] {
  const rows = getDb().select({ repos: workspaces.repos }).from(workspaces).all();
  return rows.flatMap((row) => (Array.isArray(row.repos) ? row.repos : []));
}

/**
 * True when `dir` sits inside a registered workspace repo (worktrees included).
 *
 * Narrower than {@link assertWithinAllowedRoots}, which also permits ENGY_DIR
 * and docs dirs: this is the containment used for anything that *executes* in a
 * directory, where only real repos are legitimate targets.
 */
export function isInsideAnyRepo(dir: string, repos: string[] = listAllWorkspaceRepos()): boolean {
  return repos.some((repo) => isWithin(dir, repo));
}

/**
 * Plan markdown written by the Claude Code CLI, which the Claude Plans page
 * reads. Scoped to the `plans` subdirectory on purpose: `~/.claude` itself
 * holds `.credentials.json`, settings, and full session transcripts, none of
 * which any Engy surface has a reason to read.
 */
function claudePlansRoot(): string {
  return path.join(os.homedir(), '.claude', 'plans');
}

/**
 * Returns the union of all allowed filesystem roots: ENGY_DIR, the Claude plans
 * directory, plus every workspace's repos[] and docsDir. All paths are resolved
 * to absolute form.
 *
 * Callers that perform multiple checks in one request should call this once and
 * pass the result to assertWithinAllowedRoots to avoid repeated DB reads.
 */
export function getAllowedRoots(): string[] {
  const engyDir = path.resolve(getEngyDir());
  const db = getDb();
  const allWorkspaces = db
    .select({ repos: workspaces.repos, docsDir: workspaces.docsDir })
    .from(workspaces)
    .all();

  const roots: string[] = [engyDir, claudePlansRoot()];
  for (const ws of allWorkspaces) {
    for (const repo of (ws.repos as string[] | null) ?? []) {
      if (repo) roots.push(path.resolve(repo));
    }
    if (ws.docsDir) roots.push(path.resolve(ws.docsDir));
  }
  return roots;
}

/**
 * Throws FORBIDDEN if candidate is not equal to or nested within any allowed root.
 *
 * Pass a pre-computed roots array when doing multiple checks in one request.
 */
export function assertWithinAllowedRoots(candidate: string, roots?: string[]): void {
  const allowedRoots = roots ?? getAllowedRoots();

  for (const root of allowedRoots) {
    if (isWithin(candidate, root)) return;
  }

  throw new TRPCError({
    code: 'FORBIDDEN',
    message: `Path is outside allowed workspace roots: ${candidate}`,
  });
}
