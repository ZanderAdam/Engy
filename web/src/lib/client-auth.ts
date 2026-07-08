/**
 * Browser-side auth token handling for token mode.
 *
 * When the server runs exposed (`ENGY_AUTH_MODE=token`), every request must
 * carry the shared secret. The token is bootstrapped once from a `?token=...`
 * query param (the URL the operator opens / bookmarks), stored in localStorage,
 * and thereafter sent as a HEADER — `x-engy-token` for fetch/tRPC, and the
 * `Sec-WebSocket-Protocol` handshake header for WebSockets (the browser WS API
 * can't set arbitrary headers, so the subprotocol field is the standard channel;
 * it keeps the token out of the URL and therefore out of access/proxy logs).
 * It is deliberately NOT a cookie, so a malicious cross-origin page can neither
 * read nor auto-send it.
 *
 * In loopback `none` mode there is no token; every function here no-ops and the
 * server requires nothing.
 */

const STORAGE_KEY = 'engy-auth-token';

// Subprotocol prefix carrying the token in the WS handshake. Must match the copy
// in web/src/server/lib/network-config.ts (kept separate to avoid a client→server
// import; the server can't import this browser-only module).
const WS_TOKEN_PROTOCOL_PREFIX = 'engy-token.';

function getClientToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

/**
 * Capture a `?token=...` param into localStorage. Call during render (before the
 * first request fires) so the token is available to authHeaders() immediately.
 * The URL is cleaned separately by stripTokenFromUrl() in an effect.
 */
export function bootstrapClientToken(): void {
  if (typeof window === 'undefined') return;
  try {
    const fromQuery = new URL(window.location.href).searchParams.get('token');
    if (fromQuery) window.localStorage.setItem(STORAGE_KEY, fromQuery);
  } catch {
    // Non-fatal — the server still accepts ?token= as a fallback.
  }
}

/**
 * Remove `?token=` from the visible URL so it doesn't linger in history/logs.
 * Run in an effect (post-hydration): a replaceState during render is clobbered
 * by the Next.js App Router restoring its own URL state.
 */
export function stripTokenFromUrl(): void {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has('token')) {
      url.searchParams.delete('token');
      window.history.replaceState(null, '', url.toString());
    }
  } catch {
    // Non-fatal.
  }
}

/** fetch() with the auth token header attached (token mode), a plain fetch otherwise. */
export function authFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const token = getClientToken();
  if (!token) return fetch(input, init);
  return fetch(input, {
    ...init,
    headers: { ...(init?.headers as Record<string, string> | undefined), 'x-engy-token': token },
  });
}

/**
 * WebSocket subprotocols carrying the token in the `Sec-WebSocket-Protocol`
 * handshake header, or undefined in none mode. Pass as the second arg to
 * `new WebSocket(url, protocols)`.
 */
export function tokenSubprotocols(): string[] | undefined {
  const token = getClientToken();
  return token ? [`${WS_TOKEN_PROTOCOL_PREFIX}${token}`] : undefined;
}

/** Auth header map for fetch/tRPC (and HTTP MCP configs), empty in none mode. */
export function authHeaders(): Record<string, string> {
  const token = getClientToken();
  return token ? { 'x-engy-token': token } : {};
}

/**
 * Append the token as a `?token=` query param. Used only for the Codex MCP URL:
 * Codex's HTTP-MCP config doesn't expose a headers field the way Claude's does,
 * and the token is already on the spawn command line regardless, so the server's
 * query-param fallback is the pragmatic channel there. Claude uses authHeaders().
 */
export function appendTokenParam(url: string): string {
  const token = getClientToken();
  if (!token) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}token=${encodeURIComponent(token)}`;
}
