import { handlers } from '@/auth';
import { isLoginRequired } from '@/server/lib/login-config';

/**
 * Auth.js endpoints. Mounted only when the login screen is enabled: this is the
 * one route that must work before authentication, so leaving it live in `none`
 * mode would expose unauthenticated password verification (and create the
 * session-secret file) on an instance that has no login screen at all.
 */
function notEnabled(): Response {
  return Response.json({ error: 'Login is not enabled' }, { status: 404 });
}

type AuthRequest = Parameters<typeof handlers.GET>[0];

export function GET(req: AuthRequest): Promise<Response> | Response {
  return isLoginRequired() ? handlers.GET(req) : notEnabled();
}

export function POST(req: AuthRequest): Promise<Response> | Response {
  return isLoginRequired() ? handlers.POST(req) : notEnabled();
}
