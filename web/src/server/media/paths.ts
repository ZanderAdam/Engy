import path from 'node:path';
import { TRPCError } from '@trpc/server';
import { assertWithinAllowedRoots } from '../lib/path-security';

export function hasGitSegment(target: string): boolean {
  return target.split('/').some((segment) => segment.toLowerCase() === '.git');
}

/** The folder of a media request, normalised, or a TRPCError that says why it is refused. */
export function resolveMediaDir(dir: string): string {
  if (!path.isAbsolute(dir) || dir.includes('\0')) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: `Not an absolute folder path: ${dir}` });
  }
  const resolved = path.resolve(dir);
  if (hasGitSegment(resolved)) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'A .git folder is not served.' });
  }
  assertWithinAllowedRoots(resolved);
  return resolved;
}
