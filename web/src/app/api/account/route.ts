import { isLoginRequired } from '@/server/lib/login-config';
import {
  isFetchRequestAuthorized,
  isHostAllowed,
} from '@/server/lib/network-config';
import { createAccount, hasAccount, validateCredentials } from '@/server/lib/user-account';

/**
 * First-run account setup for the login screen.
 *
 * GET reports whether the UI should show "create account" or "sign in".
 * POST creates the one operator account, and is the security-sensitive half:
 * without a guard, exposing Engy before setting a password would let whoever
 * reaches it first claim the account (trust-on-first-use). Creation therefore
 * requires proof of the bearer token (`setupAllowed`) AND a same-origin JSON
 * submission (`isSameOriginJsonPost`) — the token keeps out strangers, the
 * same-origin check keeps out the operator's own browser following a malicious
 * page's instructions.
 */

function setupAllowed(req: Request): boolean {
  // The Host allowlist is checked first and unconditionally. "Loopback"
  // describes the socket, not the caller: an attacker-controlled name with a
  // short DNS TTL that re-resolves to 127.0.0.1 (DNS rebinding) makes their
  // page genuinely same-origin with this server, so Origin and Content-Type
  // checks all pass. A rebound request still carries the attacker's hostname in
  // Host, which is what this rejects.
  if (!isHostAllowed(req.headers.get('host') ?? undefined)) return false;

  // Proof of the token, always — never "the bind is loopback, so the caller
  // must be local". That inference is false in exactly the deployment the
  // README recommends: behind `tailscale serve` / Caddy / cloudflared the bind
  // genuinely is 127.0.0.1 while every caller is remote. The Host check alone
  // did not cover it either, because a proxy that rewrites Host to the upstream
  // (nginx's `proxy_pass` default) presents 127.0.0.1, and a proxy that
  // preserves it presents a hostname the operator was told to put in
  // ENGY_ALLOWED_ORIGINS. Either way a stranger could claim the account in the
  // window before first-run setup, then trade the session for the bearer token.
  //
  // In loopback `none` mode there is no token and isTokenValid() passes
  // unconditionally, so local development is unaffected.
  return isFetchRequestAuthorized(req);
}

/**
 * Reject a cross-site POST. On a loopback bind `setupAllowed` is true for
 * anyone who can reach the server — which includes the operator's own browser
 * acting for a malicious page, so "only local processes can reach us" is not
 * enough on its own.
 *
 * Two independent barriers, because each covers the other's gap:
 * - Origin must match Host. Browsers always send Origin on POST, so a
 *   cross-site request is identifiable; a missing Origin means a non-browser
 *   client (curl, a script), which was never the confused deputy.
 * - Content-Type must be exactly application/json. `text/plain` is
 *   CORS-safelisted and would sail through with no preflight, and `req.json()`
 *   parses it regardless of the declared type.
 */
function isSameOriginJsonPost(req: Request): boolean {
  if (!(req.headers.get('content-type') ?? '').startsWith('application/json')) return false;
  const origin = req.headers.get('origin');
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.get('host');
  } catch {
    return false;
  }
}

export async function GET(req: Request): Promise<Response> {
  if (!isLoginRequired()) {
    return Response.json({ error: 'Login is not enabled' }, { status: 404 });
  }
  return Response.json(
    { hasAccount: hasAccount(), setupAllowed: setupAllowed(req) },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

export async function POST(req: Request): Promise<Response> {
  if (!isLoginRequired()) {
    return Response.json({ error: 'Login is not enabled' }, { status: 404 });
  }
  if (!isSameOriginJsonPost(req)) {
    return Response.json(
      { error: 'Account setup must be submitted same-origin as application/json.' },
      { status: 403 },
    );
  }
  if (hasAccount()) {
    return Response.json({ error: 'An account already exists.' }, { status: 409 });
  }
  if (!setupAllowed(req)) {
    return Response.json(
      {
        error:
          'Account setup requires the auth token. Append ?token=<your auth token> to the URL ' +
          '(the token is in {ENGY_DIR}/auth-token).',
      },
      { status: 403 },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: 'Invalid request body.' }, { status: 400 });
  }
  const { username, password } = (body ?? {}) as Record<string, unknown>;
  if (typeof username !== 'string' || typeof password !== 'string') {
    return Response.json({ error: 'username and password are required.' }, { status: 400 });
  }

  const invalid = validateCredentials({ username, password });
  if (invalid) return Response.json({ error: invalid }, { status: 400 });

  await createAccount({ username, password });
  return Response.json({ ok: true }, { status: 201 });
}
