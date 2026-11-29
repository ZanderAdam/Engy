import os from 'node:os';
import path from 'node:path';

export function resolveEngyDir(): string {
  const raw = process.env.ENGY_DIR ?? path.join(os.homedir(), '.engy');
  if (raw === '~' || raw.startsWith('~/')) return path.join(os.homedir(), raw.slice(1));
  return path.resolve(raw);
}
