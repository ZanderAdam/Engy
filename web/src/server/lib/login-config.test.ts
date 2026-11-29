import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertLoginPostureCoherent,
  getLoginMode,
  getSessionSecret,
  isLoginRequired,
  resetLoginConfig,
} from './login-config';
import { resetNetworkConfig } from './network-config';
import { setupTestDb } from '../trpc/test-helpers';
import { getEngyDir } from '../db/client';

describe('login config', () => {
  const saved = { ...process.env };

  beforeEach(() => {
    delete process.env.ENGY_LOGIN_MODE;
    delete process.env.ENGY_BIND_HOST;
    delete process.env.ENGY_AUTH_MODE;
    resetLoginConfig();
    resetNetworkConfig();
  });

  afterEach(() => {
    process.env = { ...saved };
    resetLoginConfig();
    resetNetworkConfig();
  });

  describe('mode resolution', () => {
    it('should default to none so local development needs no setup', () => {
      expect(getLoginMode()).toBe('none');
      expect(isLoginRequired()).toBe(false);
    });

    it('should treat an empty ENGY_LOGIN_MODE as unset', () => {
      process.env.ENGY_LOGIN_MODE = '   ';
      expect(getLoginMode()).toBe('none');
    });

    it('should require login when explicitly set to password', () => {
      process.env.ENGY_LOGIN_MODE = 'password';
      expect(getLoginMode()).toBe('password');
      expect(isLoginRequired()).toBe(true);
    });

    it('should reject an unrecognised mode rather than silently disabling login', () => {
      process.env.ENGY_LOGIN_MODE = 'passwrod';
      expect(() => getLoginMode()).toThrow(/Invalid ENGY_LOGIN_MODE='passwrod'/);
    });
  });

  describe('posture interlock', () => {
    it('should allow a login screen when the token gate is also on', () => {
      process.env.ENGY_LOGIN_MODE = 'password';
      process.env.ENGY_AUTH_MODE = 'token';
      expect(() => assertLoginPostureCoherent()).not.toThrow();
    });

    it('should refuse a login screen in front of ungated machine surfaces', () => {
      process.env.ENGY_LOGIN_MODE = 'password';
      process.env.ENGY_AUTH_MODE = 'none';
      process.env.ENGY_BIND_HOST = '127.0.0.1';
      expect(() => assertLoginPostureCoherent()).toThrow(/ENGY_AUTH_MODE=token/);
    });

    it('should not constrain the token gate when no login screen is configured', () => {
      process.env.ENGY_BIND_HOST = '127.0.0.1';
      expect(() => assertLoginPostureCoherent()).not.toThrow();
    });
  });

  describe('session secret', () => {
    beforeEach(() => {
      setupTestDb();
      delete process.env.AUTH_SECRET;
      resetLoginConfig();
    });

    it('should prefer AUTH_SECRET over the generated file', () => {
      process.env.AUTH_SECRET = 'a-pinned-secret-0123456789abcdef0123';
      expect(getSessionSecret()).toBe('a-pinned-secret-0123456789abcdef0123');
      expect(fs.existsSync(path.join(getEngyDir(), 'session-secret'))).toBe(false);
    });

    it('[FR-WS-550] should refuse an AUTH_SECRET shorter than 32 characters', () => {
      process.env.AUTH_SECRET = 'short-secret';
      expect(() => getSessionSecret()).toThrow(/at least 32/);
    });

    it('should generate and persist a secret when AUTH_SECRET is unset', () => {
      const secret = getSessionSecret();
      expect(secret).toMatch(/^[0-9a-f]{64}$/);
      const file = path.join(getEngyDir(), 'session-secret');
      expect(fs.readFileSync(file, 'utf-8').trim()).toBe(secret);
      // 0600 — the secret that signs every session cookie.
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    });

    it('should reuse the persisted secret so a restart does not sign everyone out', () => {
      const first = getSessionSecret();
      resetLoginConfig();
      expect(getSessionSecret()).toBe(first);
    });

    it('should serve repeat calls from cache without re-reading the file', () => {
      const first = getSessionSecret();
      fs.rmSync(path.join(getEngyDir(), 'session-secret'));
      expect(getSessionSecret()).toBe(first);
    });
  });

  describe('caching', () => {
    it('should not observe an env change until the cache is reset', () => {
      expect(getLoginMode()).toBe('none');
      process.env.ENGY_LOGIN_MODE = 'password';
      expect(getLoginMode()).toBe('none');
      resetLoginConfig();
      expect(getLoginMode()).toBe('password');
    });
  });
});
