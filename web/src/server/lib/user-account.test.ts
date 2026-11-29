import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { getEngyDir } from '../db/client';
import { getNetworkConfig, resetNetworkConfig } from './network-config';
import { setupTestDb } from '../trpc/test-helpers';
import {
  applyEnvPasswordOverride,
  createAccount,
  getCredentialVersion,
  hasAccount,
  validateCredentials,
  verifyCredentials,
} from './user-account';

describe('user account', () => {
  const saved = { ...process.env };

  beforeEach(() => {
    setupTestDb();
    delete process.env.ENGY_LOGIN_PASSWORD;
    delete process.env.ENGY_LOGIN_USER;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetNetworkConfig();
    process.env = { ...saved };
  });

  describe('validation', () => {
    it('should reject a password shorter than the minimum', () => {
      expect(validateCredentials({ username: 'aleks', password: 'short' })).toMatch(
        /at least 8 characters/,
      );
    });

    it('should reject a username with unsupported characters', () => {
      expect(validateCredentials({ username: 'has space', password: 'longenough' })).toMatch(
        /Username must be/,
      );
    });

    it('should accept a well-formed credential pair', () => {
      expect(validateCredentials({ username: 'aleks', password: 'longenough' })).toBeNull();
    });
  });

  describe('first-run setup', () => {
    it('should report no account before setup', () => {
      expect(hasAccount()).toBe(false);
    });

    it('should create the operator account', async () => {
      await createAccount({ username: 'aleks', password: 'correct-horse' });
      expect(hasAccount()).toBe(true);
    });

    it('should refuse a second account so setup cannot be re-run', async () => {
      await createAccount({ username: 'aleks', password: 'correct-horse' });
      await expect(createAccount({ username: 'other', password: 'correct-horse' })).rejects.toThrow(
        /already exists/,
      );
    });

    it('should let only one of two concurrent submissions win', async () => {
      // Both calls hash before touching the database, so both would pass a
      // check made before the await — the insert itself has to decide.
      const results = await Promise.allSettled([
        createAccount({ username: 'first', password: 'correct-horse' }),
        createAccount({ username: 'second', password: 'correct-horse' }),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    });
  });

  describe('sign in', () => {
    beforeEach(async () => {
      await createAccount({ username: 'aleks', password: 'correct-horse' });
    });

    it('should accept the stored credentials', async () => {
      expect(await verifyCredentials({ username: 'aleks', password: 'correct-horse' })).toBe(
        'aleks',
      );
    });

    it('should reject a wrong password', async () => {
      expect(await verifyCredentials({ username: 'aleks', password: 'wrong-horse' })).toBeNull();
    });

    it('should reject an unknown username', async () => {
      expect(await verifyCredentials({ username: 'nobody', password: 'correct-horse' })).toBeNull();
    });

    it('should spend comparable time on an unknown username so it cannot be enumerated', async () => {
      // Warm the dummy hash so the first call does not pay for generating it.
      await verifyCredentials({ username: 'nobody', password: 'x' });

      const time = async (name: string) => {
        const start = performance.now();
        await verifyCredentials({ username: name, password: 'correct-horse' });
        return performance.now() - start;
      };
      const unknown = await time('nobody');
      const known = await time('aleks');

      // Without a dummy hash the unknown case returns in microseconds against
      // ~50-100ms for a real one — orders of magnitude, readable in one request.
      expect(unknown).toBeGreaterThan(known / 4);
    });

    it('should reject a stored hash it cannot parse instead of throwing', async () => {
      const { getDb } = await import('../db/client');
      const { users } = await import('../db/schema');
      getDb().update(users).set({ passwordHash: 'not-a-real-hash' }).run();

      expect(await verifyCredentials({ username: 'aleks', password: 'correct-horse' })).toBeNull();
    });

    it('should never store the password in recoverable form', async () => {
      const { getDb } = await import('../db/client');
      const { users } = await import('../db/schema');
      const [row] = getDb().select().from(users).all();
      expect(row.passwordHash).not.toContain('correct-horse');
      expect(row.passwordHash).toMatch(/^scrypt\$16384\$8\$1\$/);
    });
  });

  describe('environment recovery hatch', () => {
    it('should do nothing when ENGY_LOGIN_PASSWORD is unset', async () => {
      await applyEnvPasswordOverride();
      expect(hasAccount()).toBe(false);
    });

    it('should bootstrap an account headlessly', async () => {
      process.env.ENGY_LOGIN_PASSWORD = 'from-the-env';
      await applyEnvPasswordOverride();
      expect(await verifyCredentials({ username: 'engy', password: 'from-the-env' })).toBe('engy');
    });

    it('should reset an existing password so a forgotten one is recoverable', async () => {
      await createAccount({ username: 'aleks', password: 'forgotten-one' });
      process.env.ENGY_LOGIN_USER = 'aleks';
      process.env.ENGY_LOGIN_PASSWORD = 'the-new-one';
      await applyEnvPasswordOverride();

      expect(await verifyCredentials({ username: 'aleks', password: 'the-new-one' })).toBe('aleks');
      expect(await verifyCredentials({ username: 'aleks', password: 'forgotten-one' })).toBeNull();
    });

    it('should overwrite the existing account rather than adding a second one', async () => {
      // Recovering with the default username must not leave the account you
      // were locked out of — or an intruder's — still working alongside it.
      await createAccount({ username: 'aleks', password: 'forgotten-one' });
      process.env.ENGY_LOGIN_PASSWORD = 'the-new-one';
      await applyEnvPasswordOverride();

      expect(await verifyCredentials({ username: 'engy', password: 'the-new-one' })).toBe('engy');
      expect(await verifyCredentials({ username: 'aleks', password: 'forgotten-one' })).toBeNull();
    });

    it('should advance the credential version so existing sessions stop validating', async () => {
      await createAccount({ username: 'aleks', password: 'forgotten-one' });
      const before = getCredentialVersion();

      process.env.ENGY_LOGIN_PASSWORD = 'the-new-one';
      await applyEnvPasswordOverride();

      expect(getCredentialVersion()).not.toBe(before);
    });

    it('[FR-WS-1550] should rotate the auth token when the password changes', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      delete process.env.ENGY_AUTH_TOKEN;
      resetNetworkConfig();
      const oldToken = getNetworkConfig().token;
      await createAccount({ username: 'aleks', password: 'forgotten-one' });
      process.env.ENGY_LOGIN_USER = 'aleks';
      process.env.ENGY_LOGIN_PASSWORD = 'the-new-one';

      await applyEnvPasswordOverride();

      const newToken = getNetworkConfig().token;
      expect(newToken).not.toBe(oldToken);
      expect(fs.readFileSync(path.join(getEngyDir(), 'auth-token'), 'utf-8').trim()).toBe(newToken);
    });

    it('[FR-WS-1550] should keep the auth token when the override matches the account', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      delete process.env.ENGY_AUTH_TOKEN;
      resetNetworkConfig();
      process.env.ENGY_LOGIN_PASSWORD = 'the-new-one';
      await applyEnvPasswordOverride();
      const token = getNetworkConfig().token;

      await applyEnvPasswordOverride();

      expect(getNetworkConfig().token).toBe(token);
    });

    it('[FR-WS-1550] should warn instead of rotating when ENGY_AUTH_TOKEN pins the token', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      process.env.ENGY_AUTH_TOKEN = 'env-token-long-enough';
      resetNetworkConfig();
      process.env.ENGY_LOGIN_PASSWORD = 'the-new-one';

      await applyEnvPasswordOverride();

      expect(getNetworkConfig().token).toBe('env-token-long-enough');
      expect(warn.mock.calls.flat().join('\n')).toMatch(/ENGY_AUTH_TOKEN is set/);
    });

    it('should refuse to start on a too-short override rather than weakening the gate', async () => {
      process.env.ENGY_LOGIN_PASSWORD = 'short';
      await expect(applyEnvPasswordOverride()).rejects.toThrow(/at least 8 characters/);
    });
  });
});
