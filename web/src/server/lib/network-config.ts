import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { loadOrCreateSecretFile } from './secret-file';

/**
 * Network exposure + authentication posture for the single HTTP server.
 *
 * Engy's daemon runs shell commands, git, and file I/O on the real machine, so
 * every request surface (WS, tRPC, MCP, raw HTTP) is an RCE vector. This module
 * is the single source of truth for how those surfaces are gated:
 *
 * - Loopback bind + `authMode: 'none'` — the safe default for local dev.
 * - Non-loopback bind (LAN / tailnet / 0.0.0.0) REQUIRES `authMode: 'token'`.
 *   Starting exposed with no auth is refused (see the interlock below) so the
 *   dangerous wide-open state can't be reached by accident.
 *
 * The token is presented explicitly by clients (WS query param / `x-engy-token`
 * header) — never as an auto-sent cookie — so a malicious webpage can't ride it
 * (CSWSH). Origin/Host allowlisting is defense-in-depth on top.
 */

type AuthMode = 'none' | 'token';

interface NetworkConfig {
  bindHost: string;
  authMode: AuthMode;
  token: string | null;
  /** Extra browser origins allowed beyond loopback + the bind host. */
  allowedOrigins: string[];
  isLoopbackBind: boolean;
}

const CONFIG_KEY = '__engy_network_config__' as const;
const TOKEN_FILENAME = 'auth-token';

function isLoopbackHostname(hostname: string): boolean {
  // WHATWG URL and Host headers render IPv6 with brackets ([::1]) — strip them.
  const h = hostname.replace(/^\[(.+)\]$/, '$1');
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

/** A wildcard bind (all interfaces) never appears in a browser Host/Origin header. */
function isWildcardBind(host: string): boolean {
  return host === '0.0.0.0' || host === '::';
}

function resolveNetworkConfig(): NetworkConfig {
  const bindHost = process.env.ENGY_BIND_HOST?.trim() || '127.0.0.1';
  const isLoopbackBind = isLoopbackHostname(bindHost);

  const rawMode = process.env.ENGY_AUTH_MODE?.trim();
  let authMode: AuthMode;
  if (rawMode === 'none' || rawMode === 'token') {
    authMode = rawMode;
  } else {
    if (rawMode) {
      throw new Error(
        `Invalid ENGY_AUTH_MODE='${rawMode}'. Expected 'none' or 'token' (or leave unset).`,
      );
    }
    authMode = isLoopbackBind ? 'none' : 'token';
  }

  // Interlock: never serve an exposed bind with no authentication.
  if (!isLoopbackBind && authMode === 'none') {
    throw new Error(
      `Refusing to start: ENGY_BIND_HOST='${bindHost}' exposes Engy beyond loopback, but ` +
        `ENGY_AUTH_MODE='none'. Engy's daemon runs shell commands, so an exposed unauthenticated ` +
        `server is a remote-code-execution risk. Set ENGY_AUTH_MODE=token (recommended) or bind to ` +
        `127.0.0.1. See "Network access & security" in the README.`,
    );
  }

  const token =
    authMode === 'token'
      ? process.env.ENGY_AUTH_TOKEN?.trim() || loadOrCreateSecretFile(TOKEN_FILENAME, 'auth token')
      : null;

  const allowedOrigins = (process.env.ENGY_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  // A wildcard bind can't be matched against a browser Host/Origin, so without an
  // explicit allowlist we fall back to token-only gating (see isOriginAllowed).
  // Warn so the operator can add ENGY_ALLOWED_ORIGINS for defense-in-depth.
  if (isWildcardBind(bindHost) && allowedOrigins.length === 0) {
    console.warn(
      `[auth] ENGY_BIND_HOST='${bindHost}' with no ENGY_ALLOWED_ORIGINS — browser Origin/Host ` +
        `checks fall back to token-only. Set ENGY_ALLOWED_ORIGINS to your access URL(s) to ` +
        `restore Origin/rebinding defense-in-depth.`,
    );
  }

  return { bindHost, authMode, token, allowedOrigins, isLoopbackBind };
}

/** Resolved once and cached on globalThis so Next.js HMR re-imports reuse it. */
export function getNetworkConfig(): NetworkConfig {
  const g = globalThis as Record<string, unknown>;
  const cached = g[CONFIG_KEY] as NetworkConfig | undefined;
  if (cached) return cached;
  const cfg = resolveNetworkConfig();
  g[CONFIG_KEY] = cfg;
  return cfg;
}

/** Test-only: drop the cached config so the next getNetworkConfig() re-reads env. */
export function resetNetworkConfig(): void {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('resetNetworkConfig() must not be called in production');
  }
  delete (globalThis as Record<string, unknown>)[CONFIG_KEY];
}

/** Constant-time token check. Always true in `none` mode. */
export function isTokenValid(provided: string | null | undefined): boolean {
  const cfg = getNetworkConfig();
  if (cfg.authMode === 'none') return true;
  if (!cfg.token || !provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(cfg.token);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Drop an explicit default port so a Host header can be compared against a
 * WHATWG-normalised origin host.
 *
 * `new URL('https://x:443').host` is `'x'` — the URL parser removes the port
 * when it is the scheme's default. A Host header does not get that treatment,
 * and some reverse proxies forward it explicitly (`proxy_set_header Host
 * $host:$server_port`). Without this, `https://engy.example.com` arriving with
 * `Host: engy.example.com:443` compares unequal and a genuinely same-origin
 * request is rejected.
 */
function stripDefaultPort(hostHeader: string | undefined, protocol: string): string | undefined {
  if (!hostHeader) return hostHeader;
  if (protocol === 'https:') return hostHeader.replace(/:443$/, '');
  if (protocol === 'http:') return hostHeader.replace(/:80$/, '');
  return hostHeader;
}

/**
 * Browser Origin check. A missing Origin means a non-browser client (the daemon,
 * curl, an MCP client) — allowed, since the token is the real gate there. A
 * present Origin must either be explicitly allowlisted or be genuinely
 * same-origin with the Host the request arrived on.
 */
export function isOriginAllowed(
  origin: string | undefined,
  hostHeader: string | undefined,
): boolean {
  if (!origin) return true;
  const cfg = getNetworkConfig();
  if (cfg.allowedOrigins.includes(origin)) return true;
  try {
    // An origin is *this* server only if its host — hostname AND port — equals
    // the Host the request actually arrived on.
    //
    // Testing the hostname for loopback-ness (the previous rule) trusted every
    // port on the machine: a page served from http://localhost:5173 counted as
    // same-origin and could drive the terminal socket. On the default loopback
    // bind, where authMode is 'none' and the token check always passes, that
    // Origin test was the *only* control standing between any locally-served
    // web page and shell access.
    //
    // Host itself is not self-certifying — a rebound attacker domain would
    // match itself here — which is why isHostAllowed() still gates it
    // separately. The two checks are only sound together.
    const url = new URL(origin);
    return url.host === stripDefaultPort(hostHeader, url.protocol);
  } catch {
    return false;
  }
}

/** Host header allowlist — defends DNS rebinding. Applied to gated surfaces only. */
export function isHostAllowed(hostHeader: string | undefined): boolean {
  if (!hostHeader) return true;
  const cfg = getNetworkConfig();
  if (
    cfg.allowedOrigins.some((o) => {
      try {
        return new URL(o).host === hostHeader;
      } catch {
        return false;
      }
    })
  ) {
    return true;
  }
  const hostname = hostHeader.replace(/:\d+$/, '');
  if (isLoopbackHostname(hostname) || hostname === cfg.bindHost) return true;
  return isWildcardBind(cfg.bindHost) && cfg.allowedOrigins.length === 0;
}

function tokenFromUrl(
  reqUrl: string | undefined,
  hostHeader: string | undefined,
): string | undefined {
  try {
    const url = new URL(reqUrl ?? '/', `http://${hostHeader ?? 'localhost'}`);
    return url.searchParams.get('token') ?? undefined;
  } catch {
    return undefined;
  }
}

// Must match WS_TOKEN_PROTOCOL_PREFIX in web/src/lib/client-auth.ts. Browsers can't
// set WS request headers, so the token rides the Sec-WebSocket-Protocol handshake.
const WS_TOKEN_PROTOCOL_PREFIX = 'engy-token.';

/**
 * Extract the auth token from a Node IncomingMessage. Order: `x-engy-token`
 * header (tRPC, daemon, Claude MCP), then the WS subprotocol (browser sockets),
 * then `?token=` query (Codex MCP + a compatibility fallback).
 */
export function extractRequestToken(req: IncomingMessage): string | undefined {
  const header = req.headers['x-engy-token'];
  if (typeof header === 'string' && header) return header;

  const proto = req.headers['sec-websocket-protocol'];
  if (typeof proto === 'string') {
    for (const part of proto.split(',')) {
      const value = part.trim();
      if (value.startsWith(WS_TOKEN_PROTOCOL_PREFIX)) {
        return value.slice(WS_TOKEN_PROTOCOL_PREFIX.length) || undefined;
      }
    }
  }

  return tokenFromUrl(req.url, req.headers.host);
}

/**
 * Full authorization decision for a gated Node request or WS upgrade:
 * Origin allowed AND Host allowed AND token valid.
 */
export function isRequestAuthorized(req: IncomingMessage): boolean {
  return (
    isOriginAllowed(req.headers.origin, req.headers.host) &&
    isHostAllowed(req.headers.host) &&
    isTokenValid(extractRequestToken(req))
  );
}

function hostFromUrl(reqUrl: string): string | undefined {
  try {
    return new URL(reqUrl).host || undefined;
  } catch {
    return undefined;
  }
}

/** Authorization decision for a Fetch API Request (tRPC route handler). */
export function isFetchRequestAuthorized(req: Request): boolean {
  const origin = req.headers.get('origin') ?? undefined;
  // A Fetch Request carries its authority in the URL, and some runtimes drop the
  // Host header when reconstructing one. Falling back to the URL keeps the
  // same-origin comparison in isOriginAllowed() meaningful instead of failing
  // every request that has an Origin.
  const host = req.headers.get('host') ?? hostFromUrl(req.url);
  let token = req.headers.get('x-engy-token') ?? undefined;
  if (!token) {
    try {
      token = new URL(req.url).searchParams.get('token') ?? undefined;
    } catch {
      token = undefined;
    }
  }
  return isOriginAllowed(origin, host) && isHostAllowed(host) && isTokenValid(token);
}
