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
  isDaemonPeerAllowed,
  hasBrowserOrigin,
} from './network-config';
import { resetDb } from '../db/client';

const ENV_KEYS = [
  'ENGY_BIND_HOST',
  'ENGY_AUTH_MODE',
  'ENGY_AUTH_TOKEN',
  'ENGY_ALLOWED_ORIGINS',
  'ENGY_DIR',
  'ENGY_DAEMON_REMOTE',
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
      process.env.ENGY_AUTH_TOKEN = 'env-token-long-enough';
      expect(getNetworkConfig().token).toBe('env-token-long-enough');
      expect(fs.existsSync(path.join(tmpDir, 'auth-token'))).toBe(false);
    });

    it('[FR-WS-240] should refuse to start on a short ENGY_AUTH_TOKEN', () => {
      process.env.ENGY_AUTH_MODE = 'token';
      process.env.ENGY_AUTH_TOKEN = 'short';
      expect(() => getNetworkConfig()).toThrow(/Refusing to start: ENGY_AUTH_TOKEN/);
    });

    it('[FR-WS-240] should accept an ENGY_AUTH_TOKEN at the length floor', () => {
      process.env.ENGY_AUTH_MODE = 'token';
      process.env.ENGY_AUTH_TOKEN = 'a'.repeat(16);
      expect(getNetworkConfig().token).toBe('a'.repeat(16));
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
      process.env.ENGY_AUTH_TOKEN = 'secret-value-0123456789';
      getNetworkConfig();
      expect(isTokenValid('secret-value-0123456789')).toBe(true);
      // Same length as the real token, so this exercises the byte comparison
      // rather than the length fast-path.
      expect(isTokenValid('secret-value-0123456780')).toBe(false);
      expect(isTokenValid('short')).toBe(false);
      expect(isTokenValid(undefined)).toBe(false);
    });
  });

  describe('isOriginAllowed', () => {
    beforeEach(() => {
      process.env.ENGY_BIND_HOST = '100.64.0.1';
      process.env.ENGY_AUTH_MODE = 'token';
      process.env.ENGY_AUTH_TOKEN = 'token-0123456789';
      process.env.ENGY_ALLOWED_ORIGINS = 'https://engy.example.com';
      getNetworkConfig();
    });

    it('should allow a missing origin (non-browser client)', () => {
      expect(isOriginAllowed(undefined, 'localhost:3000')).toBe(true);
    });

    it('should allow an origin that matches the Host it arrived on', () => {
      expect(isOriginAllowed('http://localhost:3000', 'localhost:3000')).toBe(true);
      expect(isOriginAllowed('http://127.0.0.1:3000', '127.0.0.1:3000')).toBe(true);
      expect(isOriginAllowed('http://100.64.0.1:3000', '100.64.0.1:3000')).toBe(true);
    });

    it('should reject a different port on the same host (cross-origin)', () => {
      // A page served from another localhost port is a *different* origin. It
      // used to pass because only the hostname was tested for loopback-ness,
      // which let any locally-served page drive the terminal socket.
      expect(isOriginAllowed('http://localhost:5173', 'localhost:3000')).toBe(false);
      expect(isOriginAllowed('http://127.0.0.1:8080', '127.0.0.1:3000')).toBe(false);
      // ...including loopback spellings that differ from the Host.
      expect(isOriginAllowed('http://localhost:3000', '127.0.0.1:3000')).toBe(false);
    });

    it('should allow an explicitly configured origin', () => {
      expect(isOriginAllowed('https://engy.example.com', 'engy.example.com')).toBe(true);
      // The allowlist wins even when a proxy rewrote Host to the upstream.
      expect(isOriginAllowed('https://engy.example.com', '127.0.0.1:3000')).toBe(true);
    });

    it('should treat an explicit default port in Host as same-origin', () => {
      // `new URL('https://x:443').host` is 'x' — the URL parser drops a default
      // port, but a Host header keeps whatever the proxy sent. Some configs use
      // `proxy_set_header Host $host:$server_port`, so both sides must be
      // normalised or a genuinely same-origin request gets rejected.
      // `other.example.com` deliberately is NOT in ENGY_ALLOWED_ORIGINS, so
      // these exercise the host comparison rather than the allowlist shortcut.
      expect(isOriginAllowed('https://other.example.com', 'other.example.com:443')).toBe(true);
      expect(isOriginAllowed('http://other.example.com', 'other.example.com:80')).toBe(true);
      // A non-default port is still a real difference.
      expect(isOriginAllowed('https://other.example.com', 'other.example.com:8443')).toBe(false);
      expect(isOriginAllowed('http://other.example.com', 'other.example.com:443')).toBe(false);
    });

    it('should reject a foreign origin', () => {
      expect(isOriginAllowed('https://evil.com', 'localhost:3000')).toBe(false);
      expect(isOriginAllowed('not-a-url', 'localhost:3000')).toBe(false);
    });

    it('should reject the literal "null" origin (sandboxed iframe)', () => {
      expect(isOriginAllowed('null', 'localhost:3000')).toBe(false);
    });
  });

  describe('wildcard bind (0.0.0.0)', () => {
    it('should fall back to token-only Origin/Host gating when no allowlist is set', () => {
      process.env.ENGY_BIND_HOST = '0.0.0.0';
      process.env.ENGY_AUTH_MODE = 'token';
      process.env.ENGY_AUTH_TOKEN = 'token-0123456789';
      getNetworkConfig();
      // A wildcard bind can't be matched by hostname, so Host gating defers to
      // the token. Origin is still required to match the Host it arrived on.
      expect(isOriginAllowed('http://192.168.1.5:3000', '192.168.1.5:3000')).toBe(true);
      expect(isOriginAllowed('http://192.168.1.5:9999', '192.168.1.5:3000')).toBe(false);
      expect(isHostAllowed('192.168.1.5:3000')).toBe(true);
    });

    it('should enforce the allowlist when one is configured under a wildcard bind', () => {
      process.env.ENGY_BIND_HOST = '0.0.0.0';
      process.env.ENGY_AUTH_MODE = 'token';
      process.env.ENGY_AUTH_TOKEN = 'token-0123456789';
      process.env.ENGY_ALLOWED_ORIGINS = 'http://192.168.1.5:3000';
      getNetworkConfig();
      expect(isOriginAllowed('http://192.168.1.5:3000', '192.168.1.5:3000')).toBe(true);
      expect(isOriginAllowed('http://192.168.1.99:3000', '192.168.1.5:3000')).toBe(false);
    });
  });

  describe('isHostAllowed', () => {
    beforeEach(() => {
      process.env.ENGY_BIND_HOST = '100.64.0.1';
      process.env.ENGY_AUTH_MODE = 'token';
      process.env.ENGY_AUTH_TOKEN = 'token-0123456789';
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
      process.env.ENGY_AUTH_TOKEN = 'good-token-0123456789';
      getNetworkConfig();
    });

    it('should authorize a valid token with an allowed origin', () => {
      const req = fakeReq({
        headers: { 'x-engy-token': 'good-token-0123456789', origin: 'http://localhost:3000', host: 'localhost:3000' },
      });
      expect(isRequestAuthorized(req)).toBe(true);
    });

    it('should reject a valid token from a foreign origin (CSWSH)', () => {
      const req = fakeReq({ headers: { 'x-engy-token': 'good-token-0123456789', origin: 'https://evil.com' } });
      expect(isRequestAuthorized(req)).toBe(false);
    });

    it('should reject a bad token even with no origin', () => {
      const req = fakeReq({ headers: { 'x-engy-token': 'bad' } });
      expect(isRequestAuthorized(req)).toBe(false);
    });

    it('should authorize a no-origin request carrying the token (the daemon)', () => {
      const req = fakeReq({ headers: { 'x-engy-token': 'good-token-0123456789' } });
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

  describe('isDaemonPeerAllowed', () => {
    it('[FR-WS-210] should accept a loopback peer', () => {
      getNetworkConfig();
      expect(isDaemonPeerAllowed('127.0.0.1')).toBe(true);
      expect(isDaemonPeerAllowed('::1')).toBe(true);
      expect(isDaemonPeerAllowed('::ffff:127.0.0.1')).toBe(true);
    });

    it('[FR-WS-210] should accept the local daemon on a non-loopback bind', () => {
      process.env.ENGY_BIND_HOST = '100.103.53.34';
      process.env.ENGY_AUTH_MODE = 'token';
      getNetworkConfig();
      expect(isDaemonPeerAllowed('100.103.53.34')).toBe(true);
    });

    it('[FR-WS-210] should reject another machine on the same tailnet', () => {
      process.env.ENGY_BIND_HOST = '100.103.53.34';
      process.env.ENGY_AUTH_MODE = 'token';
      getNetworkConfig();
      expect(isDaemonPeerAllowed('100.103.53.99')).toBe(false);
    });

    it('[FR-WS-210] should reject an unknown peer address', () => {
      getNetworkConfig();
      expect(isDaemonPeerAllowed(undefined)).toBe(false);
    });

    it('[FR-WS-210] should accept any peer when ENGY_DAEMON_REMOTE=1', () => {
      process.env.ENGY_BIND_HOST = '100.103.53.34';
      process.env.ENGY_AUTH_MODE = 'token';
      process.env.ENGY_DAEMON_REMOTE = '1';
      getNetworkConfig();
      expect(isDaemonPeerAllowed('203.0.113.7')).toBe(true);
    });
  });

  describe('hasBrowserOrigin', () => {
    beforeEach(() => {
      process.env.ENGY_AUTH_MODE = 'token';
      process.env.ENGY_AUTH_TOKEN = 'good-token-0123456789';
      getNetworkConfig();
    });

    it('[FR-WS-220] should reject a handshake that sends no Origin', () => {
      const req = fakeReq({ headers: { 'x-engy-token': 'good-token-0123456789', host: 'localhost:3000' } });
      // The token gate accepts it, because the daemon and MCP send no Origin.
      expect(isRequestAuthorized(req)).toBe(true);
      expect(hasBrowserOrigin(req)).toBe(false);
    });

    it('[FR-WS-220] should accept a browser handshake that sends Origin', () => {
      const req = fakeReq({
        headers: { 'x-engy-token': 'good-token-0123456789', origin: 'http://localhost:3000', host: 'localhost:3000' },
      });
      expect(hasBrowserOrigin(req)).toBe(true);
    });
  });

  describe('isFetchRequestAuthorized', () => {
    beforeEach(() => {
      process.env.ENGY_AUTH_MODE = 'token';
      process.env.ENGY_AUTH_TOKEN = 'good-token-0123456789';
      getNetworkConfig();
    });

    it('should authorize a Fetch request with a valid token header', () => {
      const req = new Request('http://localhost:3000/api/trpc/x', {
        headers: { 'x-engy-token': 'good-token-0123456789', origin: 'http://localhost:3000' },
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
      const req = new Request('http://localhost:3000/api/trpc/x?token=good-token-0123456789', {
        headers: { origin: 'http://localhost:3000' },
      });
      expect(isFetchRequestAuthorized(req)).toBe(true);
    });
  });
});
