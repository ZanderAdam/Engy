import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import * as schema from './schema';

function resolveEngyDir(): string {
  const raw = process.env.ENGY_DIR || '~/.engy/';
  if (raw.startsWith('~')) {
    return path.join(os.homedir(), raw.slice(1));
  }
  return path.resolve(raw);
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

  const dbPath = path.join(dir, 'engy.db');
  if (process.env.ENGY_DEBUG) {
    console.log(`[db] Resolved ENGY_DIR: ${dir}`);
    console.log(`[db] Database path: ${dbPath}`);
  }

  const sqlite = new Database(dbPath);
  // The database holds the login account's password hash and container envVars
  // (which routinely carry API keys), so it gets the same 0600 treatment as the
  // auth-token and session-secret files sitting beside it — it was landing at
  // 0644 under the default umask. Applied on every open, not just creation, so
  // installs whose file predates this are tightened too. WAL puts data in the
  // -wal sidecar as well, so both are chmod'd; -shm holds no row data but is
  // included for consistency.
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.chmodSync(`${dbPath}${suffix}`, 0o600);
    } catch {
      // Sidecars may not exist yet, and a non-POSIX filesystem may refuse —
      // neither is a reason to fail startup.
    }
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
