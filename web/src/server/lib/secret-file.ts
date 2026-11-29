import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getEngyDir } from '../db/client';

/**
 * Read a long-lived secret from `{ENGY_DIR}/<filename>`, generating it on first
 * use. Persisting (rather than regenerating per boot) matters for both callers:
 * a new auth token would break every configured MCP client, and a new session
 * secret would sign every operator out on restart.
 *
 * The file is written 0600 so it is readable only by the user running Engy.
 */
export function loadOrCreateSecretFile(filename: string, label: string): string {
  const file = path.join(getEngyDir(), filename);
  try {
    const existing = fs.readFileSync(file, 'utf-8').trim();
    if (existing) {
      // Re-assert the mode on every read. `writeFileSync`'s mode applies only
      // when the file is created, so a secret written before this rule existed
      // (or copied in by hand) would keep its looser permissions forever.
      try {
        fs.chmodSync(file, 0o600);
      } catch {
        // Non-POSIX filesystem — not worth failing over.
      }
      return existing;
    }
  } catch {
    // Not present yet — fall through to generate.
  }
  const secret = randomBytes(32).toString('hex');
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, `${secret}\n`, { mode: 0o600 });
  console.log(`[auth] Generated ${label} at ${file} (mode 0600)`);
  return secret;
}
