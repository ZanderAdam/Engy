import { getOperatorSession } from '@/auth';
import { isLoginRequired } from '@/server/lib/login-config';
import { getNetworkConfig, isHostAllowed, isOriginAllowed } from '@/server/lib/network-config';

/**
 * Exchange a login session for the shared bearer token.
 *
 * The token — not the session cookie — authorises tRPC, the WebSocket
 * endpoints and MCP, so the browser has to hold a copy of it. This route is the
 * single place the cookie buys the token, which keeps every other surface free
 * of cookie-based auth (and therefore of CSRF/CSWSH).
 *
 * The response is same-origin readable only: no CORS headers are set, so a
 * cross-site page can send the request but can never read the token out of it.
 * The Origin allowlist below rejects it before that even matters.
 */
export async function GET(req: Request): Promise<Response> {
  if (!isLoginRequired()) {
    return Response.json({ error: 'Login is not enabled' }, { status: 404 });
  }
  if (
    !isOriginAllowed(
      req.headers.get('origin') ?? undefined,
      req.headers.get('host') ?? undefined,
      req.headers.get('sec-fetch-site'),
    ) ||
    !isHostAllowed(req.headers.get('host') ?? undefined)
  ) {
    return Response.json({ error: 'Forbidden' }, { status: 403 });
  }
  if (!(await getOperatorSession())) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }
  return Response.json(
    { token: getNetworkConfig().token },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
