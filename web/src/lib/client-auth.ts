/**
 * Browser-side auth token handling for token mode.
 *
 * In token mode (the default), every request must carry the shared secret. The
 * token is bootstrapped once from a `?token=...` query param (the URL the
 * operator opens / bookmarks), stored in localStorage, and thereafter sent as a
 * HEADER — `x-engy-token` for fetch/tRPC, and the
 * `Sec-WebSocket-Protocol` handshake header for WebSockets (the browser WS API
 * can't set arbitrary headers, so the subprotocol field is the standard channel;
 * it keeps the token out of the URL and therefore out of access/proxy logs).
 * It is deliberately NOT a cookie, so a malicious cross-origin page can neither
 * read nor auto-send it.
 *
 * With an explicit `ENGY_AUTH_MODE=none` on loopback there is no token; every
 * function here no-ops and the server requires nothing.
 */

import { MEDIA_API_PATH } from './media';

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

// Cheap token-gated endpoint used to check a candidate token before trusting it.
const TOKEN_PROBE_PATH = '/api/terminal/activity';

/** Shape check only — says nothing about whether the server would accept it. */
const TOKEN_SHAPE = /^[\w.-]{8,}$/;

/**
 * Capture a `?token=...` param into localStorage. Call during render (before the
 * first request fires) so the token is available to authHeaders() immediately.
 * The URL is cleaned separately by stripTokenFromUrl() in an effect.
 *
 * A URL token never displaces a token that already works. Shape alone can't
 * tell a real token from `?token=aaaaaaaa`, so blindly storing it meant any
 * link to your own Engy could swap your working credential for a junk one and
 * leave every request 401ing until you re-enrolled by hand. A wrong token now
 * simply changes nothing.
 */
export function bootstrapClientToken(): void {
  if (typeof window === 'undefined') return;
  try {
    const candidate = new URL(window.location.href).searchParams.get('token');
    if (!candidate || !TOKEN_SHAPE.test(candidate)) return;

    const stored = getClientToken();
    if (stored === candidate) return;
    if (!stored) {
      // First enrolment: nothing to lose, and storing it synchronously keeps it
      // available to the first request rather than racing a probe.
      window.localStorage.setItem(STORAGE_KEY, candidate);
      return;
    }
    // Re-enrolment (e.g. the operator regenerated {ENGY_DIR}/auth-token) is
    // still supported — it just has to prove itself first.
    void replaceStoredTokenIfValid(candidate);
  } catch {
    // Storage is unavailable: requests go out without a token and get a 401.
  }
}

async function replaceStoredTokenIfValid(candidate: string): Promise<void> {
  try {
    const res = await fetch(TOKEN_PROBE_PATH, {
      headers: { 'x-engy-token': candidate },
      cache: 'no-store',
    });
    if (res.ok) window.localStorage.setItem(STORAGE_KEY, candidate);
  } catch {
    // Unreachable server — keep the token that works.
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

/** True when a token is already stored (token mode with a bootstrapped browser). */
export function hasClientToken(): boolean {
  return getClientToken() !== null;
}

/**
 * Exchange the login session cookie for the bearer token and store it.
 *
 * Called right after sign-in, and again on app start so a browser that has a
 * valid session but an empty localStorage (cleared storage, a different device)
 * heals itself instead of silently failing every request.
 */
export async function adoptSessionToken(): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    const res = await fetch('/api/session-token', { cache: 'no-store' });
    if (!res.ok) return;
    const { token } = (await res.json()) as { token: string | null };
    if (token) window.localStorage.setItem(STORAGE_KEY, token);
  } catch {
    // Non-fatal — login mode may be off, in which case there is nothing to adopt.
  }
}

/** Drop the stored token. Pairs with signing out so the next visitor starts clean. */
export function clearClientToken(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Non-fatal.
  }
}

const AUTH_REJECTED_EVENT = 'engy:auth-rejected';

export function notifyAuthRejected(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(AUTH_REJECTED_EVENT));
}

export function onAuthRejected(listener: () => void): () => void {
  window.addEventListener(AUTH_REJECTED_EVENT, listener);
  return () => window.removeEventListener(AUTH_REJECTED_EVENT, listener);
}

export async function fetchReportingAuth(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const res = await fetch(input, init);
  if (res.status === 401) notifyAuthRejected();
  return res;
}

/** fetch() with the auth token header attached (token mode), a plain fetch otherwise. */
export function authFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const token = getClientToken();
  if (!token) return fetchReportingAuth(input, init);
  // Use Headers so any init.headers shape (Headers | record | tuples) merges correctly.
  const headers = new Headers(init?.headers);
  headers.set('x-engy-token', token);
  return fetchReportingAuth(input, { ...init, headers });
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

const MEDIA_SESSION_PATH = `${MEDIA_API_PATH}/session`;
let openingMediaSession: Promise<boolean> | null = null;

/** Sets the cookie that lets `<img>` and `<video>` read media. */
export function openMediaSession(): Promise<boolean> {
  openingMediaSession ??= authFetch(MEDIA_SESSION_PATH, { method: 'POST' })
    .then((res) => res.ok)
    .catch(() => false)
    .finally(() => {
      openingMediaSession = null;
    });
  return openingMediaSession;
}

export async function closeMediaSession(): Promise<void> {
  try {
    await authFetch(MEDIA_SESSION_PATH, { method: 'DELETE' });
  } catch {
    // Non-fatal: the cookie ends with the browser session.
  }
}
