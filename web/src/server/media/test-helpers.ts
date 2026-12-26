import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

/**
 * Stands in for the daemon dispatchers: files come from disk, and a real path outside the
 * container or in `.git` is refused with the daemon's message.
 */
export const fakeDaemonFiles = {
  connected: true,
  dirCalls: [] as string[],

  check(containerDir: string, target: string): string {
    if (!this.connected) throw new Error('No daemon connected');
    const real = realpathSync(target);
    const relative = path.relative(realpathSync(containerDir), real);
    if (relative.startsWith('..') || relative.split(path.sep).includes('.git')) {
      throw new Error(`A mod cannot use ${real}: it is outside ${containerDir}.`);
    }
    return real;
  },

  dispatchFileReadRange: async (dir: string, file: string, offset: number, length: number) => {
    const full = fakeDaemonFiles.check(dir, path.join(dir, file));
    const info = statSync(full);
    if (!info.isFile()) throw new Error(`Not a file: ${full}`);
    return {
      size: info.size,
      mtimeMs: info.mtimeMs,
      base64: readFileSync(full)
        .subarray(offset, offset + length)
        .toString('base64'),
    };
  },

  dispatchModDirList: async (containerDir: string, dir: string) => {
    fakeDaemonFiles.dirCalls.push(dir);
    const entries = readdirSync(fakeDaemonFiles.check(containerDir, dir), { withFileTypes: true });
    return {
      dirs: entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name),
      files: entries
        .filter((entry) => entry.isFile())
        .map((entry) => ({
          name: entry.name,
          mtime: statSync(path.join(dir, entry.name)).mtimeMs,
        })),
    };
  },
};
