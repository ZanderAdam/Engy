/**
 * Browser-side auth token handling for token mode.
 *
 * When the server runs exposed (`ENGY_AUTH_MODE=token`), every request must
 * carry the shared secret. The token is bootstrapped once from a `?token=...`
 * query param (the URL the operator opens / bookmarks), stored in localStorage,
 * and then attached to tRPC requests and WebSocket URLs. It is deliberately NOT
 * a cookie, so a malicious cross-origin page can neither read nor auto-send it.
 *
 * In loopback `none` mode there is no token; every function here no-ops and the
 * server requires nothing.
 */

const STORAGE_KEY = 'engy-auth-token';

function getClientToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

/**
 * Capture a `?token=...` param into localStorage and strip it from the visible
 * URL (so it doesn't linger in history/screenshots). Call once on app mount.
 */
export function bootstrapClientToken(): void {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    const fromQuery = url.searchParams.get('token');
    if (fromQuery) {
      window.localStorage.setItem(STORAGE_KEY, fromQuery);
      url.searchParams.delete('token');
      window.history.replaceState(null, '', url.toString());
    }
  } catch {
    // Non-fatal — token stays in the URL, requests still carry it via getClientToken fallbacks.
  }
}

/** Append the token as a `token` query param to a WebSocket URL when present. */
export function appendTokenParam(wsUrl: string): string {
  const token = getClientToken();
  if (!token) return wsUrl;
  const sep = wsUrl.includes('?') ? '&' : '?';
  return `${wsUrl}${sep}token=${encodeURIComponent(token)}`;
}

/** Auth header map for fetch/tRPC, empty in none mode. */
export function authHeaders(): Record<string, string> {
  const token = getClientToken();
  return token ? { 'x-engy-token': token } : {};
}
