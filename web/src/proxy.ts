import { NextResponse } from 'next/server';
import { getOperatorSession } from '@/auth';
import { isLoginRequired } from '@/server/lib/login-config';
import { resolveModsOrigin } from '@/server/lib/network-config';
import { buildCsp, generateNonce } from '@/lib/csp';

const LOGIN_PATH = '/login';

/**
 * Route gate for the web UI. Anyone without a login session is bounced to
 * `/login` before a page is rendered, so a stray scan of the LAN/tailnet URL
 * sees a password prompt rather than the app shell.
 *
 * This is the optimistic check Next.js recommends running here; it is not the
 * last line of defence. Every surface that actually touches data — tRPC, the
 * WebSocket endpoints, MCP, `/api/terminal/*` — independently requires the
 * bearer token (see server/lib/network-config.ts), and `/api/**` is excluded
 * from the matcher below so those clients get a 401 instead of a login redirect.
 *
 * Runs on the Node.js runtime (Next.js 16 proxy), which is what lets it share
 * the same Auth.js config as the rest of the server.
 */
export default async function proxy(req: Request): Promise<Response> {
  const nonce = generateNonce();
  const { host, protocol } = new URL(req.url);
  const modsOrigin = resolveModsOrigin(
    req.headers.get('host') ?? host,
    req.headers.get('x-forwarded-proto')?.split(',')[0].trim() || protocol,
  );
  const csp = buildCsp(nonce, process.env.NODE_ENV === 'development', modsOrigin);
  const withCsp = (response: NextResponse): NextResponse => {
    response.headers.set('Content-Security-Policy', csp);
    return response;
  };
  const continueWithNonce = (): NextResponse => {
    const requestHeaders = new Headers(req.headers);
    requestHeaders.set('x-nonce', nonce);
    requestHeaders.set('Content-Security-Policy', csp);
    return withCsp(NextResponse.next({ request: { headers: requestHeaders } }));
  };

  if (!isLoginRequired()) return continueWithNonce();

  const url = new URL(req.url);
  const isLoginPage = url.pathname === LOGIN_PATH;
  const signedIn = await getOperatorSession();

  if (!signedIn && !isLoginPage) {
    const target = new URL(LOGIN_PATH, req.url);
    // Carry a bootstrap token through the redirect. Enrolling a browser on an
    // exposed instance means opening `/?token=…`; dropping it here would strand
    // first-run setup, which needs the token to prove it isn't a stranger.
    const token = url.searchParams.get('token');
    if (token) target.searchParams.set('token', token);
    return withCsp(NextResponse.redirect(target));
  }
  if (signedIn && isLoginPage) {
    return withCsp(NextResponse.redirect(new URL('/', req.url)));
  }
  return continueWithNonce();
}

export const config = {
  // Skip /api/** (token-gated; must 401 rather than redirect), Next internals,
  // and static assets — the login page itself needs its CSS and chunks, and
  // files served from public/ sit at the root so they need the extension test.
  matcher: ['/((?!api/|_next/|[^/]+\\.(?:svg|png|jpg|jpeg|gif|ico|txt|webmanifest)$).*)'],
};
