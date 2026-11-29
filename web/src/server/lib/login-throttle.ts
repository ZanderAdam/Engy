/**
 * Rate and concurrency limits for the sign-in endpoint.
 *
 * `/api/auth/**` has to be reachable before authentication, so it is the one
 * surface an unauthenticated peer can drive. Two distinct problems follow from
 * that, and each needs its own limit:
 *
 * - **Guessing.** Nothing else slows an attacker down, so consecutive failures
 *   lock sign-in for a cooldown that doubles each time it repeats. Rejecting
 *   outright (rather than delaying the response) avoids holding connections
 *   open on the attacker's behalf.
 * - **Threadpool exhaustion.** `crypto.scrypt` runs on the libuv threadpool,
 *   which defaults to four threads, at ~16 MB and ~50-100 ms per call. A
 *   handful of concurrent sign-ins would starve every other async fs/crypto
 *   operation in the process — including the daemon's file and git work. A
 *   concurrency cap keeps the rest of the server responsive while an attack is
 *   in progress.
 *
 * Engy is single-user, so these are deliberately process-global rather than
 * keyed by remote address: there is only ever one legitimate person signing in,
 * and a global limit can't be evaded by rotating source addresses. The trade is
 * that someone who can reach the login page can keep it locked — but only for
 * new sign-ins; an established session and the token-gated surfaces are
 * unaffected, which is the better failure mode for a tool that executes shell
 * commands.
 */

const MAX_CONSECUTIVE_FAILURES = 10;
const MAX_CONCURRENT_VERIFICATIONS = 2;

/**
 * Lockouts double each time they repeat, so a patient attacker can't settle
 * into a steady drip. A flat lockout would sustain MAX_CONSECUTIVE_FAILURES
 * guesses per window forever (~14k/day at 60s); doubling collapses that to a
 * few dozen per day within the first hour, while a real operator who mistypes
 * their password a few times only ever meets the first, shortest one.
 */
const LOCKOUT_BASE_MS = 60_000;
const LOCKOUT_MAX_MS = 60 * 60_000;

interface ThrottleState {
  consecutiveFailures: number;
  /** Consecutive lockouts, reset by any success — drives the backoff. */
  lockouts: number;
  lockedUntil: number;
  inFlight: number;
}

const STATE_KEY = '__engy_login_throttle__' as const;

function getState(): ThrottleState {
  const g = globalThis as Record<string, unknown>;
  const existing = g[STATE_KEY] as ThrottleState | undefined;
  if (existing) return existing;
  const fresh: ThrottleState = {
    consecutiveFailures: 0,
    lockouts: 0,
    lockedUntil: 0,
    inFlight: 0,
  };
  g[STATE_KEY] = fresh;
  return fresh;
}

/** Test-only: forget lockouts and in-flight counts between cases. */
export function resetLoginThrottle(): void {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('resetLoginThrottle() must not be called in production');
  }
  delete (globalThis as Record<string, unknown>)[STATE_KEY];
}

/**
 * Run `verify` under both limits. Returns null without calling `verify` when
 * locked out or saturated, which is indistinguishable to the caller from a
 * wrong password — deliberately, so probing can't map the limits.
 */
export async function withLoginThrottle<T>(verify: () => Promise<T | null>): Promise<T | null> {
  const state = getState();
  if (Date.now() < state.lockedUntil) return null;
  if (state.inFlight >= MAX_CONCURRENT_VERIFICATIONS) return null;

  state.inFlight += 1;
  try {
    const result = await verify();
    if (result === null) {
      state.consecutiveFailures += 1;
      if (state.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        const lockoutMs = Math.min(LOCKOUT_BASE_MS * 2 ** state.lockouts, LOCKOUT_MAX_MS);
        state.lockouts += 1;
        state.lockedUntil = Date.now() + lockoutMs;
        state.consecutiveFailures = 0;
        console.warn(
          `[auth] ${MAX_CONSECUTIVE_FAILURES} consecutive failed sign-ins — sign-in locked for ` +
            `${lockoutMs / 1000}s (lockout #${state.lockouts}).`,
        );
      }
    } else {
      state.consecutiveFailures = 0;
      state.lockouts = 0;
    }
    return result;
  } finally {
    state.inFlight -= 1;
  }
}
