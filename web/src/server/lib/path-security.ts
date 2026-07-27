import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TRPCError } from '@trpc/server';
import { getDb, getEngyDir } from '../db/client';
import { workspaces } from '../db/schema';

/**
 * Resolve a path to its real location, following symlinks.
 *
 * Containment that compares only lexical paths is bypassable: a symlink planted
 * inside an allowed root resolves to a string that still looks contained while
 * pointing anywhere on disk. Comparing real paths on both sides closes that.
 *
 * A path that does not exist yet (creating a new file) can't be realpath'd, so
 * we fall back to resolving its parent and re-appending the basename — that is
 * the case that matters, because the *directory* is what a symlink escape would
 * have to go through. Only if the parent is missing too do we fall back to the
 * lexical path.
 */
function realPath(candidate: string): string {
  const resolved = path.resolve(candidate);
  // Walk up to the nearest ancestor that exists, resolve THAT, then re-append
  // the part that doesn't exist yet.
  //
  // Resolving only one level up is not enough: with `repo/link` a symlink
  // pointing outside `repo`, a candidate of `repo/link/newdir/newfile` has a
  // non-existent parent too, so a single-level fallback gives up and returns
  // the unresolved lexical path — which still looks contained and reintroduces
  // exactly the symlink escape this function exists to prevent.
  const missing: string[] = [];
  let cursor = resolved;
  for (;;) {
    try {
      return path.join(fs.realpathSync(cursor), ...missing);
    } catch {
      const parent = path.dirname(cursor);
      // Reached the filesystem root without finding anything real — nothing to
      // resolve against, so the lexical path is all there is.
      if (parent === cursor) return resolved;
      missing.unshift(path.basename(cursor));
      cursor = parent;
    }
  }
}

/** True when `candidate` is equal to, or nested within, `root`. Both are realpath'd. */
function isWithin(candidate: string, root: string): boolean {
  const c = realPath(candidate);
  const r = realPath(root);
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
