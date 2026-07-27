import os from 'node:os';
import path from 'node:path';
import { TRPCError } from '@trpc/server';
import { getDb, getEngyDir } from '../db/client';
import { workspaces } from '../db/schema';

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
    for (const repo of ((ws.repos as string[] | null) ?? [])) {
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
  const resolved = path.resolve(candidate);
  const allowedRoots = roots ?? getAllowedRoots();

  for (const root of allowedRoots) {
    if (resolved === root || resolved.startsWith(root + path.sep)) return;
  }

  throw new TRPCError({
    code: 'FORBIDDEN',
    message: `Path is outside allowed workspace roots: ${candidate}`,
  });
}
