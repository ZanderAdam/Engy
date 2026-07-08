import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IncomingMessage } from 'node:http';
import {
  getNetworkConfig,
  resetNetworkConfig,
  isTokenValid,
  isOriginAllowed,
  isHostAllowed,
  extractRequestToken,
  isRequestAuthorized,
  isFetchRequestAuthorized,
} from './network-config';
import { resetDb } from '../db/client';

const ENV_KEYS = [
  'ENGY_BIND_HOST',
  'ENGY_AUTH_MODE',
  'ENGY_AUTH_TOKEN',
  'ENGY_ALLOWED_ORIGINS',
  'ENGY_DIR',
] as const;

function fakeReq(opts: {
  url?: string;
  headers?: Record<string, string>;
}): IncomingMessage {
  return { url: opts.url ?? '/', headers: opts.headers ?? {} } as unknown as IncomingMessage;
}

describe('network-config', () => {
  let saved: Record<string, string | undefined>;
  let tmpDir: string;

  beforeEach(() => {
    saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    for (const k of ENV_KEYS) delete process.env[k];
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engy-netcfg-'));
    process.env.ENGY_DIR = tmpDir;
    resetNetworkConfig();
    resetDb();
  });

  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    resetNetworkConfig();
    resetDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('defaults and interlock', () => {
    it('should default to loopback bind with auth disabled', () => {
      const cfg = getNetworkConfig();
      expect(cfg.bindHost).toBe('127.0.0.1');
      expect(cfg.authMode).toBe('none');
      expect(cfg.token).toBeNull();
      expect(cfg.isLoopbackBind).toBe(true);
    });

    it('should default an exposed bind to token mode and generate a token', () => {
      process.env.ENGY_BIND_HOST = '0.0.0.0';
      const cfg = getNetworkConfig();
      expect(cfg.authMode).toBe('token');
      expect(cfg.token).toMatch(/^[0-9a-f]{64}$/);
      expect(cfg.isLoopbackBind).toBe(false);
    });

    it('should refuse to start when exposed with auth disabled', () => {
      process.env.ENGY_BIND_HOST = '0.0.0.0';
      process.env.ENGY_AUTH_MODE = 'none';
      expect(() => getNetworkConfig()).toThrow(/Refusing to start/);
    });

    it('should reject an invalid ENGY_AUTH_MODE', () => {
      process.env.ENGY_AUTH_MODE = 'basic';
      expect(() => getNetworkConfig()).toThrow(/Invalid ENGY_AUTH_MODE/);
    });

    it('should allow token mode on loopback when explicitly requested', () => {
      process.env.ENGY_AUTH_MODE = 'token';
      const cfg = getNetworkConfig();
      expect(cfg.authMode).toBe('token');
      expect(cfg.token).toMatch(/^[0-9a-f]{64}$/);
    });
  });

  describe('token persistence', () => {
    it('should write the generated token to {ENGY_DIR}/auth-token with 0600', () => {
      process.env.ENGY_AUTH_MODE = 'token';
      const cfg = getNetworkConfig();
      const file = path.join(tmpDir, 'auth-token');
      expect(fs.readFileSync(file, 'utf-8').trim()).toBe(cfg.token);
      const mode = fs.statSync(file).mode & 0o777;
      expect(mode).toBe(0o600);
    });

    it('should reuse an existing token file rather than regenerate', () => {
      fs.writeFileSync(path.join(tmpDir, 'auth-token'), 'preexisting-token\n');
      process.env.ENGY_AUTH_MODE = 'token';
      expect(getNetworkConfig().token).toBe('preexisting-token');
    });

    it('should prefer ENGY_AUTH_TOKEN over the file', () => {
      process.env.ENGY_AUTH_MODE = 'token';
      process.env.ENGY_AUTH_TOKEN = 'env-token';
      expect(getNetworkConfig().token).toBe('env-token');
      expect(fs.existsSync(path.join(tmpDir, 'auth-token'))).toBe(false);
    });
  });

  describe('isTokenValid', () => {
    it('should accept anything in none mode', () => {
      getNetworkConfig();
      expect(isTokenValid(undefined)).toBe(true);
      expect(isTokenValid('whatever')).toBe(true);
    });

    it('should accept only the exact token in token mode', () => {
      process.env.ENGY_AUTH_MODE = 'token';
      process.env.ENGY_AUTH_TOKEN = 'secret-value';
      getNetworkConfig();
      expect(isTokenValid('secret-value')).toBe(true);
      expect(isTokenValid('secret-valuX')).toBe(false);
      expect(isTokenValid('short')).toBe(false);
      expect(isTokenValid(undefined)).toBe(false);
    });
  });

  describe('isOriginAllowed', () => {
    beforeEach(() => {
      process.env.ENGY_BIND_HOST = '100.64.0.1';
      process.env.ENGY_AUTH_MODE = 'token';
      process.env.ENGY_AUTH_TOKEN = 't';
      process.env.ENGY_ALLOWED_ORIGINS = 'https://engy.example.com';
      getNetworkConfig();
    });

    it('should allow a missing origin (non-browser client)', () => {
      expect(isOriginAllowed(undefined)).toBe(true);
    });

    it('should allow loopback and the bind host', () => {
      expect(isOriginAllowed('http://localhost:3000')).toBe(true);
      expect(isOriginAllowed('http://127.0.0.1:3000')).toBe(true);
      expect(isOriginAllowed('http://100.64.0.1:3000')).toBe(true);
    });

    it('should allow an explicitly configured origin', () => {
      expect(isOriginAllowed('https://engy.example.com')).toBe(true);
    });

    it('should reject a foreign origin', () => {
      expect(isOriginAllowed('https://evil.com')).toBe(false);
      expect(isOriginAllowed('not-a-url')).toBe(false);
    });

    it('should reject the literal "null" origin (sandboxed iframe)', () => {
      expect(isOriginAllowed('null')).toBe(false);
    });
  });

  describe('wildcard bind (0.0.0.0)', () => {
    it('should fall back to token-only Origin/Host gating when no allowlist is set', () => {
      process.env.ENGY_BIND_HOST = '0.0.0.0';
      process.env.ENGY_AUTH_MODE = 'token';
      process.env.ENGY_AUTH_TOKEN = 't';
      getNetworkConfig();
      // Any LAN browser origin/host is accepted — the token is the gate.
      expect(isOriginAllowed('http://192.168.1.5:3000')).toBe(true);
      expect(isHostAllowed('192.168.1.5:3000')).toBe(true);
    });

    it('should enforce the allowlist when one is configured under a wildcard bind', () => {
      process.env.ENGY_BIND_HOST = '0.0.0.0';
      process.env.ENGY_AUTH_MODE = 'token';
      process.env.ENGY_AUTH_TOKEN = 't';
      process.env.ENGY_ALLOWED_ORIGINS = 'http://192.168.1.5:3000';
      getNetworkConfig();
      expect(isOriginAllowed('http://192.168.1.5:3000')).toBe(true);
      expect(isOriginAllowed('http://192.168.1.99:3000')).toBe(false);
    });
  });

  describe('isHostAllowed', () => {
    beforeEach(() => {
      process.env.ENGY_BIND_HOST = '100.64.0.1';
      process.env.ENGY_AUTH_MODE = 'token';
      process.env.ENGY_AUTH_TOKEN = 't';
      getNetworkConfig();
    });

    it('should allow loopback and the bind host, reject rebinding hosts', () => {
      expect(isHostAllowed(undefined)).toBe(true);
      expect(isHostAllowed('localhost:3000')).toBe(true);
      expect(isHostAllowed('100.64.0.1:3000')).toBe(true);
      expect(isHostAllowed('attacker.com')).toBe(false);
    });
  });

  describe('extractRequestToken', () => {
    it('should read the x-engy-token header first', () => {
      getNetworkConfig();
      const req = fakeReq({ headers: { 'x-engy-token': 'hdr' }, url: '/ws?token=qs' });
      expect(extractRequestToken(req)).toBe('hdr');
    });

    it('should read the token from the Sec-WebSocket-Protocol handshake header', () => {
      getNetworkConfig();
      const req = fakeReq({
        headers: { 'sec-websocket-protocol': 'engy-token.abc123' },
        url: '/ws/terminal',
      });
      expect(extractRequestToken(req)).toBe('abc123');
    });

    it('should prefer the x-engy-token header over the WS subprotocol', () => {
      getNetworkConfig();
      const req = fakeReq({
        headers: { 'x-engy-token': 'hdr', 'sec-websocket-protocol': 'engy-token.sub' },
      });
      expect(extractRequestToken(req)).toBe('hdr');
    });

    it('should fall back to the token query param', () => {
      getNetworkConfig();
      const req = fakeReq({ headers: { host: 'localhost:3000' }, url: '/ws?token=qs' });
      expect(extractRequestToken(req)).toBe('qs');
    });

    it('should return undefined when neither is present', () => {
      getNetworkConfig();
      expect(extractRequestToken(fakeReq({ url: '/ws' }))).toBeUndefined();
    });
  });

  describe('isRequestAuthorized', () => {
    beforeEach(() => {
      process.env.ENGY_AUTH_MODE = 'token';
      process.env.ENGY_AUTH_TOKEN = 'good';
      getNetworkConfig();
    });

    it('should authorize a valid token with an allowed origin', () => {
      const req = fakeReq({ headers: { 'x-engy-token': 'good', origin: 'http://localhost:3000' } });
      expect(isRequestAuthorized(req)).toBe(true);
    });

    it('should reject a valid token from a foreign origin (CSWSH)', () => {
      const req = fakeReq({ headers: { 'x-engy-token': 'good', origin: 'https://evil.com' } });
      expect(isRequestAuthorized(req)).toBe(false);
    });

    it('should reject a bad token even with no origin', () => {
      const req = fakeReq({ headers: { 'x-engy-token': 'bad' } });
      expect(isRequestAuthorized(req)).toBe(false);
    });

    it('should authorize a no-origin request carrying the token (the daemon)', () => {
      const req = fakeReq({ headers: { 'x-engy-token': 'good' } });
      expect(isRequestAuthorized(req)).toBe(true);
    });
  });

  describe('isRequestAuthorized in none mode', () => {
    it('should authorize a loopback same-origin request with no token', () => {
      getNetworkConfig(); // default: loopback, none
      const req = fakeReq({ headers: { origin: 'http://localhost:3000', host: 'localhost:3000' } });
      expect(isRequestAuthorized(req)).toBe(true);
    });

    it('should still reject a foreign origin even in none mode (CSWSH)', () => {
      getNetworkConfig();
      const req = fakeReq({ headers: { origin: 'https://evil.com' } });
      expect(isRequestAuthorized(req)).toBe(false);
    });
  });

  describe('isFetchRequestAuthorized', () => {
    beforeEach(() => {
      process.env.ENGY_AUTH_MODE = 'token';
      process.env.ENGY_AUTH_TOKEN = 'good';
      getNetworkConfig();
    });

    it('should authorize a Fetch request with a valid token header', () => {
      const req = new Request('http://localhost:3000/api/trpc/x', {
        headers: { 'x-engy-token': 'good', origin: 'http://localhost:3000' },
      });
      expect(isFetchRequestAuthorized(req)).toBe(true);
    });

    it('should reject a Fetch request with a bad token', () => {
      const req = new Request('http://localhost:3000/api/trpc/x', {
        headers: { 'x-engy-token': 'bad' },
      });
      expect(isFetchRequestAuthorized(req)).toBe(false);
    });

    it('should accept the token from the ?token= query param when no header is set', () => {
      const req = new Request('http://localhost:3000/api/trpc/x?token=good', {
        headers: { origin: 'http://localhost:3000' },
      });
      expect(isFetchRequestAuthorized(req)).toBe(true);
    });
  });
});
