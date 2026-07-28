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
 * we walk up to the nearest ancestor that does exist, resolve that, and
 * re-append the missing suffix. Resolving only one level up is not enough:
 * with `repo/link` a symlink pointing outside `repo`, a candidate of
 * `repo/link/newdir/newfile` has a non-existent parent too, so a single-level
 * fallback returns the unresolved lexical path — which still looks contained
 * and reintroduces exactly the escape this function exists to prevent.
 *
 * POSIX-only: termination assumes a single filesystem root (`path.dirname`
 * eventually fixpoints at `/`). Engy is POSIX-only anyway — the same commit
 * that added this also chmods 0600.
 *
 * Throws on any error other than "doesn't exist" so a genuine I/O failure
 * (EACCES, EIO, ELOOP) can't be silently reinterpreted as a missing ancestor,
 * which would downgrade containment to a lexical comparison. Callers treat a
 * throw as "not contained".
 */
function realPath(candidate: string): string {
  const resolved = path.resolve(candidate);
  const missing: string[] = [];
  let cursor = resolved;
  for (;;) {
    try {
      return path.join(fs.realpathSync(cursor), ...missing);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw err;
      const parent = path.dirname(cursor);
      // Reached the filesystem root without finding anything real — nothing to
      // resolve against, so the lexical path is all there is.
      if (parent === cursor) return resolved;
      missing.unshift(path.basename(cursor));
      cursor = parent;
    }
  }
}

/**
 * True when `candidate` is equal to, or nested within, `root`. Both are
 * realpath'd. An I/O error resolving either side fails closed (no match) rather
 * than propagating, so one unreadable root can't break every containment check.
 */
function isWithin(resolvedCandidate: string, root: string): boolean {
  try {
    const r = realPath(root);
    return resolvedCandidate === r || resolvedCandidate.startsWith(r + path.sep);
  } catch {
    return false;
  }
}

/** Resolve a candidate once for checking against many roots. Fails closed on I/O error. */
function resolveCandidate(candidate: string): string | null {
  try {
    return realPath(candidate);
  } catch {
    return null;
  }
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
  const resolved = resolveCandidate(dir);
  if (resolved === null) return false;
  return repos.some((repo) => isWithin(resolved, repo));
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

  // Resolved once, not per root: realPath walks the filesystem, and the
  // candidate doesn't change as we scan the root list.
  const resolved = resolveCandidate(candidate);
  if (resolved !== null) {
    for (const root of allowedRoots) {
      if (isWithin(resolved, root)) return;
    }
  }

  throw new TRPCError({
    code: 'FORBIDDEN',
    message: `Path is outside allowed workspace roots: ${candidate}`,
  });
}
