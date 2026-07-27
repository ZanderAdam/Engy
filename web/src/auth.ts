import NextAuth from 'next-auth';
import Credentials from 'next-auth/providers/credentials';
import { getSessionSecret } from '@/server/lib/login-config';
import { withLoginThrottle } from '@/server/lib/login-throttle';
import { getCredentialVersion, verifyCredentials } from '@/server/lib/user-account';

/**
 * Auth.js setup for the web UI login screen.
 *
 * Credentials are checked against the `users` table (see
 * `server/lib/user-account.ts`). The session itself is a signed JWT cookie — no
 * adapter and no session table, because a single-user app gains nothing from
 * server-side session storage.
 *
 * The session cookie deliberately authorises nothing except `/api/session-token`.
 * See `server/lib/login-config.ts` for why the bearer token stays the credential
 * for every other surface.
 */

const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

declare module 'next-auth' {
  interface Session {
    credentialVersion?: number | null;
  }
}

// The JWT itself is left untyped (its `@auth/core` module path is transitive
// and not resolvable from here) — the claim is read back through one cast in
// the session callback below.
type CredentialVersion = number | null | undefined;

// Lazy config (Auth.js evaluates it per request) so that merely importing this
// module never touches the data directory. Resolving the secret eagerly made
// `next build` read {ENGY_DIR}/session-secret while collecting page data.
const { handlers: authHandlers, auth } = NextAuth(() => ({
  secret: getSessionSecret(),
  // Engy is bound to whatever interface the operator exposes (LAN IP, tailnet
  // address, 0.0.0.0), so Auth.js's own Host inference would reject valid
  // requests. Host/Origin allowlisting lives centrally in network-config.ts.
  trustHost: true,
  session: { strategy: 'jwt', maxAge: SESSION_MAX_AGE_SECONDS },
  pages: { signIn: '/login', error: '/login' },
  cookies: {
    // Deep-merged over Auth.js's defaults, so this overrides sameSite alone and
    // leaves `secure` and the `__Secure-` name prefix to follow the actual
    // scheme — pinning either would break plain-HTTP LAN use or silently
    // downgrade the cookie behind a TLS proxy.
    //
    // The default is 'lax', which still sends the cookie on a top-level
    // cross-site navigation. Engy is only ever opened directly, so 'strict'
    // costs nothing and removes the last case where another site can cause an
    // authenticated request to /api/session-token.
    sessionToken: { options: { sameSite: 'strict' } },
  },
  providers: [
    Credentials({
      credentials: {
        username: { label: 'Username', type: 'text' },
        password: { label: 'Password', type: 'password' },
      },
      authorize: async (credentials) => {
        const { username, password } = credentials;
        if (typeof username !== 'string' || typeof password !== 'string') return null;
        // Sign-in is the one pre-authentication surface, so the guessing and
        // threadpool limits live here (see login-throttle.ts).
        const verified = await withLoginThrottle(() => verifyCredentials({ username, password }));
        return verified ? { id: verified, name: verified } : null;
      },
    }),
  ],
  callbacks: {
    // Stamp the session with the credential's version at sign-in and carry it
    // through to the session object, so getOperatorSession() below can tell a
    // session minted before a password change from one minted after.
    jwt: ({ token, user }) => {
      if (user) token.credentialVersion = getCredentialVersion();
      return token;
    },
    session: ({ session, token }) => {
      session.credentialVersion = token.credentialVersion as CredentialVersion;
      return session;
    },
  },
}));

export const handlers = authHandlers;

/**
 * The single way the rest of the app asks "is this request signed in?".
 *
 * Wrapping `auth()` rather than calling it directly gives one place to reject
 * a stale session: JWTs are self-contained and valid for 30 days, so without
 * this check a password reset would leave an intruder's existing cookie working
 * — defeating the recovery hatch in exactly the situation it exists for.
 */
export async function getOperatorSession(): Promise<boolean> {
  const session = await auth();
  if (!session) return false;
  const current = getCredentialVersion();
  return current !== null && session.credentialVersion === current;
}
