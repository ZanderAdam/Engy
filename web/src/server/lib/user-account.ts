import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { eq } from 'drizzle-orm';
import path from 'node:path';
import { getDb, getEngyDir } from '../db/client';
import { users } from '../db/schema';
import { rotateAuthToken } from './network-config';

/**
 * The web UI login account.
 *
 * Engy is single-user: exactly one row is expected, created through the
 * first-run setup screen. Storing it in the database (rather than an env var)
 * keeps the password out of `.env` and process listings, lets it be changed
 * without a restart, and makes "delete the database" a coherent reset.
 */

const scrypt = promisify(scryptCallback) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number },
) => Promise<Buffer>;

// scrypt work factors. 128 * N * r ≈ 16 MB per hash — comfortably under Node's
// 32 MB default maxmem, and slow enough (~50-100ms) to make offline guessing of
// a stolen engy.db expensive.
const SCRYPT_PARAMS = { N: 16_384, r: 8, p: 1 } as const;
const KEY_LENGTH = 64;
const SALT_LENGTH = 16;

const MIN_PASSWORD_LENGTH = 8;
const USERNAME_PATTERN = /^[\w.@-]{1,64}$/;

interface AccountCredentials {
  username: string;
  password: string;
}

/**
 * Self-describing hash string: `scrypt$N$r$p$salt$hash`. Embedding the
 * parameters means work factors can be raised later without invalidating
 * existing rows.
 */
async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_LENGTH);
  const { N, r, p } = SCRYPT_PARAMS;
  const derived = await scrypt(password, salt, KEY_LENGTH, SCRYPT_PARAMS);
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64, 'base64');
  let derived: Buffer;
  try {
    derived = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length, {
      N: Number(n),
      r: Number(r),
      p: Number(p),
    });
  } catch {
    // Unparseable parameters — treat as a failed match rather than a crash.
    return false;
  }
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

/** Validates a would-be account, returning an operator-facing error or null. */
export function validateCredentials({ username, password }: AccountCredentials): string | null {
  if (!USERNAME_PATTERN.test(username)) {
    return 'Username must be 1-64 characters, using letters, digits, dot, dash, underscore or @.';
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  return null;
}

/** True once the first-run setup has been completed. */
export function hasAccount(): boolean {
  return getDb().select({ id: users.id }).from(users).limit(1).all().length > 0;
}

/**
 * Create the operator account. Callers are responsible for authorising the
 * request (see `/api/account`); the only check here is that setup has not
 * already been done.
 *
 * The hash is computed before the transaction because scrypt is async and
 * better-sqlite3 transactions are synchronous — which is also what makes the
 * check-and-insert atomic. Checking first and awaiting in between would let two
 * concurrent submissions both pass the check and both insert, quietly breaking
 * the "setup happens once" invariant that stands in for authentication here.
 */
export async function createAccount({ username, password }: AccountCredentials): Promise<void> {
  const passwordHash = await hashPassword(password);
  const created = getDb().transaction((tx) => {
    if (tx.select({ id: users.id }).from(users).limit(1).all().length > 0) return false;
    tx.insert(users).values({ username, passwordHash }).run();
    return true;
  });
  if (!created) throw new Error('An account already exists.');
}

/**
 * A hash of a value nobody can supply, used to spend the same scrypt time on an
 * unknown username as on a known one. Without it, "no such user" returns in
 * microseconds while a real username costs ~100ms — a single request tells an
 * attacker which usernames exist, and lets them spend their whole guessing
 * budget on the password.
 */
let dummyHashPromise: Promise<string> | undefined;
function getDummyHash(): Promise<string> {
  dummyHashPromise ??= hashPassword(randomBytes(32).toString('hex'));
  return dummyHashPromise;
}

/** Verify a sign-in attempt. Returns the username on success, null otherwise. */
export async function verifyCredentials({
  username,
  password,
}: AccountCredentials): Promise<string | null> {
  const [account] = getDb().select().from(users).where(eq(users.username, username)).limit(1).all();
  if (!account) {
    await verifyPassword(password, await getDummyHash());
    return null;
  }
  return (await verifyPassword(password, account.passwordHash)) ? account.username : null;
}

/**
 * Millisecond timestamp of the account's last credential change, or null when
 * there is no account. Sessions minted before this are rejected (see auth.ts),
 * so resetting the password actually evicts an intruder instead of leaving
 * their 30-day cookie working.
 */
export function getCredentialVersion(): number | null {
  const [account] = getDb().select().from(users).limit(1).all();
  return account ? Date.parse(account.updatedAt) : null;
}

/**
 * Escape hatch for a forgotten password and for headless deploys: when
 * `ENGY_LOGIN_PASSWORD` is set at startup it creates the account (using
 * `ENGY_LOGIN_USER`, default `engy`) or overwrites the existing one to match.
 *
 * It rewrites **the** account — the table holds at most one — rather than
 * looking one up by the env username. Matching on username would silently
 * insert a second account whenever the real one was named something else,
 * leaving the credential you were trying to replace working and the operator
 * still locked out of their own instance.
 *
 * It deliberately wins over whatever is in the database — that is the whole
 * point of a recovery path — so it logs loudly and should be unset again once
 * you are back in.
 */
export async function applyEnvPasswordOverride(): Promise<void> {
  const password = process.env.ENGY_LOGIN_PASSWORD?.trim();
  if (!password) return;

  const username = process.env.ENGY_LOGIN_USER?.trim() || 'engy';
  const error = validateCredentials({ username, password });
  if (error) {
    throw new Error(`Refusing to start: ENGY_LOGIN_PASSWORD/ENGY_LOGIN_USER rejected — ${error}`);
  }

  const db = getDb();
  const [existing] = db.select().from(users).limit(1).all();
  if (
    existing &&
    existing.username === username &&
    (await verifyPassword(password, existing.passwordHash))
  ) {
    return;
  }

  const passwordHash = await hashPassword(password);
  if (existing) {
    db.update(users)
      .set({ username, passwordHash, updatedAt: new Date().toISOString() })
      .where(eq(users.id, existing.id))
      .run();
  } else {
    db.insert(users).values({ username, passwordHash }).run();
  }
  console.warn(
    `[auth] ENGY_LOGIN_PASSWORD is set — the account was reset from the environment to ` +
      `'${username}' and existing sessions were invalidated. Unset it once you have signed in so ` +
      `the database stays the source of truth.`,
  );

  if (rotateAuthToken()) {
    console.warn(
      `[auth] The auth token was rotated because the password changed. Any copy of the old ` +
        `token stops working. Running agent terminals lose MCP and hooks until they are ` +
        `restarted. The new token is in ${path.join(getEngyDir(), 'auth-token')}.`,
    );
  } else if (process.env.ENGY_AUTH_TOKEN?.trim()) {
    console.warn(
      `[auth] ENGY_AUTH_TOKEN is set, so the auth token was not rotated after the password ` +
        `change. Anyone who already holds it keeps access. Change ENGY_AUTH_TOKEN and restart.`,
    );
  }
}
