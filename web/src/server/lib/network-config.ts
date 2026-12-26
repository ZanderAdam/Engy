import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage } from 'node:http';
import { getEngyDir } from '../db/client';
import { loadOrCreateSecretFile } from './secret-file';

/**
 * Network exposure + authentication posture for the single HTTP server.
 *
 * Engy's daemon runs shell commands, git, and file I/O on the real machine, so
 * every request surface (WS, tRPC, MCP, raw HTTP) is an RCE vector. This module
 * is the single source of truth for how those surfaces are gated:
 *
 * - `authMode: 'token'` is the default on every bind host, loopback included:
 *   any local user, Docker Desktop container or reverse tunnel can reach a
 *   loopback port.
 * - `authMode: 'none'` is an explicit opt-in (`ENGY_AUTH_MODE=none`) and only
 *   allowed on a loopback bind. Starting exposed with no auth is refused (see
 *   the interlock below) so the wide-open state can't be reached by accident.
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
  /** Accept the daemon channels from a different machine. */
  allowRemoteDaemon: boolean;
}

const CONFIG_KEY = '__engy_network_config__' as const;
const TOKEN_FILENAME = 'auth-token';

function isLoopbackHostname(hostname: string): boolean {
  // WHATWG URL and Host headers render IPv6 with brackets ([::1]) — strip them.
  const h = hostname.replace(/^\[(.+)\]$/, '$1');
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

/** A wildcard bind (all interfaces) never appears in a browser Host/Origin header. */
export function isWildcardBind(host: string): boolean {
  return host === '0.0.0.0' || host === '::';
}

// Shortest token accepted from the environment. The generated file holds 256
// bits; an operator-supplied value gets no such guarantee, and every gated
// surface answers guesses without a rate limit.
const MIN_TOKEN_LENGTH = 16;

function resolveToken(): string {
  const fromEnv = process.env.ENGY_AUTH_TOKEN?.trim();
  if (!fromEnv) return loadOrCreateSecretFile(TOKEN_FILENAME, 'auth token');
  if (fromEnv.length < MIN_TOKEN_LENGTH) {
    throw new Error(
      `Refusing to start: ENGY_AUTH_TOKEN is ${fromEnv.length} characters. Use at least ` +
        `${MIN_TOKEN_LENGTH}. This token is the only gate on the tRPC, WebSocket and MCP ` +
        `surfaces, which run shell commands, and those surfaces do not rate-limit guesses. ` +
        `Unset it to get a generated token in {ENGY_DIR}/${TOKEN_FILENAME}.`,
    );
  }
  return fromEnv;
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
      throw new Error(`Invalid ENGY_AUTH_MODE='${rawMode}'. Expected 'token' (default) or 'none'.`);
    }
    authMode = 'token';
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

  const token = authMode === 'token' ? resolveToken() : null;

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

  return {
    bindHost,
    authMode,
    token,
    allowedOrigins,
    isLoopbackBind,
    allowRemoteDaemon: process.env.ENGY_DAEMON_REMOTE?.trim() === '1',
  };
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

function sha256(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

// Equal-length digests keep the comparison time independent of the secret's length.
export function safeEqual(provided: string, expected: string): boolean {
  return timingSafeEqual(sha256(provided), sha256(expected));
}

export function isTokenValid(provided: string | null | undefined): boolean {
  const cfg = getNetworkConfig();
  if (cfg.authMode === 'none') return true;
  if (!cfg.token || !provided) return false;
  return safeEqual(provided, cfg.token);
}

/**
 * Replace the master token with a fresh one so a copy held by anyone who signed
 * in earlier stops working. Returns false when `ENGY_AUTH_TOKEN` pins the token
 * (the operator must change it there). Agent tokens derive from the master
 * token, so live agent terminals lose MCP and hooks until they respawn.
 */
export function rotateAuthToken(): boolean {
  if (process.env.ENGY_AUTH_TOKEN?.trim() || getNetworkConfig().authMode === 'none') return false;
  fs.rmSync(path.join(getEngyDir(), TOKEN_FILENAME), { force: true });
  delete (globalThis as Record<string, unknown>)[CONFIG_KEY];
  getNetworkConfig();
  return true;
}

/**
 * Per-session credential for an agent terminal: HMAC-SHA256(master token,
 * sessionId). It opens only `/mcp/<sessionId>` and `/hooks/<sessionId>`, so a
 * sandboxed agent never holds the master token. Null in `none` mode.
 */
export function agentTokenFor(sessionId: string): string | null {
  const { token } = getNetworkConfig();
  if (!token) return null;
  return createHmac('sha256', token).update(sessionId).digest('hex');
}

function isAgentTokenValid(provided: string | undefined, sessionId: string): boolean {
  const expected = agentTokenFor(sessionId);
  return Boolean(sessionId && expected && provided && safeEqual(provided, expected));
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
 * Browser Origin check. An allowlisted Origin passes. A `Sec-Fetch-Site` of
 * `cross-site` or `same-site` fails. A missing Origin passes (the daemon, curl,
 * an MCP client), since the token is the real gate there. Any other Origin must
 * be same-origin with the Host the request arrived on.
 */
export function isOriginAllowed(
  origin: string | undefined,
  hostHeader: string | undefined,
  fetchSite?: string | null,
): boolean {
  const cfg = getNetworkConfig();
  if (origin && cfg.allowedOrigins.includes(origin)) return true;
  // Browsers leave Origin off no-cors GETs (`<img src>`), so a missing Origin
  // alone does not prove a non-browser caller. `same-site` covers a page on
  // another localhost port.
  if (fetchSite === 'cross-site' || fetchSite === 'same-site') return false;
  if (!origin) return true;
  try {
    // An origin is *this* server only if its host — hostname AND port — equals
    // the Host the request actually arrived on. Host itself is not
    // self-certifying (a rebound attacker domain would match itself here),
    // which is why isHostAllowed() still gates it separately — the two checks
    // are only sound together.
    const url = new URL(origin);
    return url.host === stripDefaultPort(hostHeader, url.protocol);
  } catch {
    return false;
  }
}

function hostnameOf(hostHeader: string): string {
  return hostHeader.replace(/:\d+$/, '');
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
  const hostname = hostnameOf(hostHeader);
  if (isLoopbackHostname(hostname) || hostname === cfg.bindHost) return true;
  return isWildcardBind(cfg.bindHost) && cfg.allowedOrigins.length === 0;
}

// Must match WS_TOKEN_PROTOCOL_PREFIX in web/src/lib/client-auth.ts. Browsers can't
// set WS request headers, so the token rides the Sec-WebSocket-Protocol handshake.
const WS_TOKEN_PROTOCOL_PREFIX = 'engy-token.';

/**
 * Extract the auth token from a Node IncomingMessage. Order: `x-engy-token`
 * header (tRPC, daemon, MCP clients), then the WS subprotocol (browser sockets).
 * A `?token=` query is never accepted: URLs end up in history and proxy logs.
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
  return undefined;
}

function isRequestOriginAllowed(req: IncomingMessage): boolean {
  const fetchSite = req.headers['sec-fetch-site'];
  return isOriginAllowed(
    req.headers.origin,
    req.headers.host,
    Array.isArray(fetchSite) ? fetchSite[0] : fetchSite,
  );
}

const CONTAINER_HOST_NAME = 'host.docker.internal';

/**
 * Devcontainer agents reach the host as `host.docker.internal`. A rogue LAN DNS
 * can rebind that name in a browser, so it is accepted only where a token is
 * still required.
 */
function isSessionHostAllowed(hostHeader: string | undefined): boolean {
  if (isHostAllowed(hostHeader)) return true;
  if (getNetworkConfig().authMode !== 'token') return false;
  return hostHeader !== undefined && hostnameOf(hostHeader) === CONTAINER_HOST_NAME;
}

/**
 * Full authorization decision for a gated Node request or WS upgrade:
 * Origin allowed AND Host allowed AND master token valid.
 */
export function isRequestAuthorized(req: IncomingMessage): boolean {
  return (
    isRequestOriginAllowed(req) &&
    isHostAllowed(req.headers.host) &&
    isTokenValid(extractRequestToken(req))
  );
}

/**
 * An agent token never expires on its own, so it counts only while its session
 * is live: a token leaked from a closed session must not keep working.
 */
export function isSessionRequestAuthorized(
  req: IncomingMessage,
  sessionId: string,
  isLiveSession: (sessionId: string) => boolean,
): boolean {
  if (!isRequestOriginAllowed(req) || !isSessionHostAllowed(req.headers.host)) return false;
  const token = extractRequestToken(req);
  if (isTokenValid(token)) return true;
  return isAgentTokenValid(token, sessionId) && isLiveSession(sessionId);
}

const RAW_GATED_PREFIXES = ['/api/terminal/', '/api/voice/'];
const HOOK_PREFIX = '/hooks/';

export function isHookPath(pathname: string): boolean {
  return pathname.startsWith(HOOK_PREFIX);
}

function hookSessionId(pathname: string): string {
  try {
    return decodeURIComponent(pathname.slice(HOOK_PREFIX.length));
  } catch {
    return '';
  }
}

export function isRawEndpointDenied(
  pathname: string,
  req: IncomingMessage,
  isLiveSession: (sessionId: string) => boolean,
): boolean {
  if (isHookPath(pathname)) {
    return !isSessionRequestAuthorized(req, hookSessionId(pathname), isLiveSession);
  }
  const isRawEndpoint = RAW_GATED_PREFIXES.some((prefix) => pathname.startsWith(prefix));
  return isRawEndpoint && !isRequestAuthorized(req);
}

/** Remove an IPv6 bracket pair and an IPv6-mapped IPv4 prefix. */
function normalizeAddress(address: string): string {
  return address.replace(/^\[(.+)\]$/, '$1').replace(/^::ffff:/, '');
}

/**
 * Peer check for the daemon-only endpoints.
 *
 * All clients share one token, thus the token does not identify the daemon.
 * Without this check, a token holder on the tailnet can register as the daemon.
 * That client then becomes the terminal relay and reads all keystrokes.
 *
 * A same-machine peer uses the loopback address or the bind address. When the
 * bind address is not loopback, the local daemon connects to the bind address.
 *
 * This check applies only to a direct bind. A reverse proxy such as
 * `tailscale serve` connects from loopback, thus every proxied client looks
 * local and this check accepts it.
 *
 * Set ENGY_DAEMON_REMOTE=1 when the server and the daemon are on different
 * machines.
 */
export function isDaemonPeerAllowed(remoteAddress: string | undefined): boolean {
  const cfg = getNetworkConfig();
  if (cfg.allowRemoteDaemon) return true;
  if (!remoteAddress) return false;
  const peer = normalizeAddress(remoteAddress);
  return isLoopbackHostname(peer) || peer === normalizeAddress(cfg.bindHost);
}

/**
 * The browser-only endpoints also require the Origin header. A browser always
 * sends it in a WebSocket handshake, thus this refuses only clients that send
 * none. isOriginAllowed must keep that path open for the daemon, curl and MCP
 * clients, which send no Origin header. isRequestAuthorized supplies the rest
 * of the check, and it runs first for every endpoint.
 */
export function hasBrowserOrigin(req: IncomingMessage): boolean {
  return Boolean(req.headers.origin);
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
  const token = req.headers.get('x-engy-token') ?? undefined;
  return (
    isOriginAllowed(origin, host, req.headers.get('sec-fetch-site')) &&
    isHostAllowed(host) &&
    isTokenValid(token)
  );
}

const DEFAULT_PORT = 3000;

export function getModsPort(): number {
  const raw = process.env.ENGY_MODS_PORT?.trim();
  if (!raw) return Number(process.env.PORT || DEFAULT_PORT) + 1;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid ENGY_MODS_PORT='${raw}'. Use a port number.`);
  }
  return port;
}

/** The public address of the mod host, for access through a proxy such as `tailscale serve`. */
export function getModsUrl(): URL | null {
  const raw = process.env.ENGY_MODS_URL?.trim();
  if (!raw) return null;
  const url = URL.canParse(raw) ? new URL(raw) : null;
  if (url?.protocol !== 'http:' && url?.protocol !== 'https:') {
    throw new Error(
      `Invalid ENGY_MODS_URL='${raw}'. Use an origin such as https://<name>.ts.net:8443.`,
    );
  }
  return url;
}

/**
 * The origin a browser uses for the mod host, given how it reached Engy. A local
 * address gets the mods port on the same name. Any other address is a proxy or a
 * DNS name, which only ENGY_MODS_URL can describe. Null means mods have no
 * address for this request.
 */
export function resolveModsOrigin(
  requestHost: string | null | undefined,
  protocol: string,
): string | null {
  // The result goes into a CSP header, so only plain host names pass.
  const hostname = requestHost?.match(/^(\[[0-9a-f:.]+\]|[a-z0-9._-]+)(:\d+)?$/i)?.[1];
  const scheme = protocol.replace(/:$/, '');
  if (hostname) {
    const { bindHost } = getNetworkConfig();
    const isDirect =
      isLoopbackHostname(hostname) ||
      hostname === bindHost ||
      (isWildcardBind(bindHost) && scheme === 'http');
    if (isDirect) return `${scheme}://${hostname}:${getModsPort()}`;
  }
  return getModsUrl()?.origin ?? null;
}

/** `isHostAllowed` plus the addresses that only the mod host answers on. */
export function isModsHostAllowed(hostHeader: string | undefined): boolean {
  if (isHostAllowed(hostHeader)) return true;
  if (!hostHeader) return false;
  const modsUrl = getModsUrl();
  if (modsUrl && modsUrl.host === stripDefaultPort(hostHeader, modsUrl.protocol)) return true;
  const modsPort = String(getModsPort());
  return getNetworkConfig().allowedOrigins.some(
    (origin) => URL.canParse(origin) && `${new URL(origin).hostname}:${modsPort}` === hostHeader,
  );
}
