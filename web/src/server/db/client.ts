import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import * as schema from './schema';

function resolveEngyDir(): string {
  if (process.env.VITEST && !process.env.ENGY_DIR) {
    throw new Error(
      'ENGY_DIR is not set, so this test would use the real ~/.engy. Call setupTestDb(), or set ENGY_DIR to a temporary folder.',
    );
  }
  const raw = process.env.ENGY_DIR || '~/.engy/';
  if (raw.startsWith('~')) {
    return path.join(os.homedir(), raw.slice(1));
  }
  return path.resolve(raw);
}

function restrictMode(target: string, mode: number): void {
  try {
    fs.chmodSync(target, mode);
  } catch (err) {
    // Sidecars may not exist yet. Any other failure leaves data readable, but should not stop startup.
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    console.warn(
      `[db] Could not set ${target} to mode ${mode.toString(8)}: ${(err as Error).message}. ` +
        'Other users on this machine may be able to read it.',
    );
  }
}

let dbInstance: ReturnType<typeof drizzle<typeof schema>> | null = null;
let engyDirPath: string | null = null;

export function getEngyDir(): string {
  if (!engyDirPath) {
    engyDirPath = resolveEngyDir();
  }
  return engyDirPath;
}

export function getDb() {
  if (dbInstance) return dbInstance;

  const dir = getEngyDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // mkdir's mode applies only on creation, and the workspace docs inside are not 0600.
  restrictMode(dir, 0o700);

  const dbPath = path.join(dir, 'engy.db');
  if (process.env.ENGY_DEBUG) {
    console.log(`[db] Resolved ENGY_DIR: ${dir}`);
    console.log(`[db] Database path: ${dbPath}`);
  }

  const sqlite = new Database(dbPath);
  // The database holds the password hash and container env vars, which often carry API keys.
  for (const suffix of ['', '-wal', '-shm']) {
    restrictMode(`${dbPath}${suffix}`, 0o600);
  }
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('synchronous = NORMAL');
  sqlite.pragma('foreign_keys = ON');

  dbInstance = drizzle(sqlite, { schema });
  return dbInstance;
}

export function resetDb() {
  dbInstance = null;
  engyDirPath = null;
}

type Database = ReturnType<typeof getDb>;
// Callers pass either the top-level db handle or a `db.transaction((tx) => ...)`
// callback's `tx` — both support the same select/insert/update surface.
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
export type Db = Database | Transaction;
