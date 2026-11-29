import { getNetworkConfig } from './network-config';
import { loadOrCreateSecretFile } from './secret-file';

/**
 * Login screen configuration — the browser-facing half of Engy's auth posture.
 *
 * This layers on top of, and never replaces, the bearer token in
 * `network-config.ts`:
 *
 * - The **token** authorises every machine surface (tRPC, the four WebSocket
 *   endpoints, MCP, `/api/terminal/*`). It is presented explicitly and is never
 *   a cookie, which is what keeps Engy immune to CSRF and cross-site WebSocket
 *   hijacking. That property must not be traded away.
 * - The **login account** (a row in the `users` table — see `user-account.ts`)
 *   stops a browser that wanders onto the LAN/tailnet URL from ever seeing the
 *   app shell. Signing in issues a session cookie, which authorises exactly one
 *   thing: exchanging the session for the token at `/api/session-token`.
 *
 * The mode is env-controlled and **off by default**, so local development and
 * tests never hit a login screen. See `.env.example`.
 */

type LoginMode = 'none' | 'password';

const MODE_KEY = '__engy_login_mode__' as const;
const SECRET_KEY = '__engy_session_secret__' as const;
const SECRET_FILENAME = 'session-secret';

function resolveLoginMode(): LoginMode {
  const raw = process.env.ENGY_LOGIN_MODE?.trim();
  if (!raw) return 'none';
  if (raw === 'none' || raw === 'password') return raw;
  throw new Error(
    `Invalid ENGY_LOGIN_MODE='${raw}'. Expected 'none' or 'password' (or leave unset for 'none').`,
  );
}

/** Resolved once and cached on globalThis so Next.js HMR re-imports reuse it. */
export function getLoginMode(): LoginMode {
  const g = globalThis as Record<string, unknown>;
  const cached = g[MODE_KEY] as LoginMode | undefined;
  if (cached) return cached;
  const mode = resolveLoginMode();
  g[MODE_KEY] = mode;
  return mode;
}

/** True when the UI requires a signed-in session. */
export function isLoginRequired(): boolean {
  return getLoginMode() === 'password';
}

/**
 * Refuse the one combination that looks secure and isn't: a login screen in
 * front of unauthenticated machine surfaces.
 *
 * The login screen gates HTML. It does not gate tRPC, the four WebSocket
 * endpoints, MCP, or `/api/terminal/*` — those are gated by the bearer token,
 * and `authMode: 'none'` means they accept anyone. The trap is an
 * explicit `ENGY_AUTH_MODE=none` on a loopback bind: the natural way to publish
 * Engy — bind loopback, front it with `tailscale serve` / Caddy / cloudflared,
 * turn on the login screen — then leaves every remote peer able to skip the
 * login screen entirely and drive the daemon directly.
 *
 * The bind host can't reveal this (it genuinely is loopback), so the posture
 * has to be rejected outright.
 */
export function assertLoginPostureCoherent(): void {
  if (getLoginMode() !== 'password') return;
  if (getNetworkConfig().authMode !== 'none') return;
  throw new Error(
    `Refusing to start: ENGY_LOGIN_MODE='password' with ENGY_AUTH_MODE='none'. The login screen ` +
      `only gates the web UI — tRPC, the WebSocket endpoints and MCP are gated by the auth token, ` +
      `and 'none' leaves them open to anyone who can reach this server. That is remote code ` +
      `execution for any peer that skips the login page. Set ENGY_AUTH_MODE=token (required if ` +
      `you reach Engy through a reverse proxy such as 'tailscale serve', Caddy or cloudflared, ` +
      `where the bind looks local but callers are remote), or unset ENGY_LOGIN_MODE.`,
  );
}

/** Test-only: drop the cached mode/secret so the next read re-evaluates env. */
export function resetLoginConfig(): void {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('resetLoginConfig() must not be called in production');
  }
  const g = globalThis as Record<string, unknown>;
  delete g[MODE_KEY];
  delete g[SECRET_KEY];
}

const MIN_AUTH_SECRET_LENGTH = 32;

/**
 * Secret that signs the session cookie. Loaded lazily so `none` mode never
 * creates the file, and persisted so a restart doesn't sign the operator out.
 * `AUTH_SECRET` (the Auth.js convention) takes precedence when set.
 */
export function getSessionSecret(): string {
  const g = globalThis as Record<string, unknown>;
  const cached = g[SECRET_KEY] as string | undefined;
  if (cached) return cached;
  const fromEnv = process.env.AUTH_SECRET?.trim();
  if (fromEnv && fromEnv.length < MIN_AUTH_SECRET_LENGTH) {
    throw new Error(
      `AUTH_SECRET is ${fromEnv.length} characters; it must be at least ${MIN_AUTH_SECRET_LENGTH}, because it signs the login cookie. Generate one with \`openssl rand -hex 32\`, or unset it to let Engy create one in ENGY_DIR.`,
    );
  }
  const secret = fromEnv || loadOrCreateSecretFile(SECRET_FILENAME, 'session secret');
  g[SECRET_KEY] = secret;
  return secret;
}
