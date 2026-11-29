import { describe, it, expect, afterEach, vi } from 'vitest';
import { bootstrapClientToken, authHeaders, hasClientToken } from './client-auth';

const STORAGE_KEY = 'engy-auth-token';
const GOOD_TOKEN = 'a'.repeat(64);
const OTHER_TOKEN = 'b'.repeat(64);

/**
 * client-auth.ts runs in the browser and guards every entry point on
 * `typeof window === 'undefined'`, so a minimal window stand-in is enough to
 * exercise the logic under the default node environment.
 */
function installFakeWindow(url: string): Map<string, string> {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      location: { href: url },
      history: { replaceState: () => {} },
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
    },
  });
  return store;
}

/** Resolve after the microtasks the async probe path queues. */
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('client auth', () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'window');
    vi.unstubAllGlobals();
  });

  describe('bootstrapClientToken', () => {
    it('should store a token from the URL when none is held yet', () => {
      const store = installFakeWindow(`http://engy.local/?token=${GOOD_TOKEN}`);
      bootstrapClientToken();
      expect(store.get(STORAGE_KEY)).toBe(GOOD_TOKEN);
    });

    it('should ignore a malformed token', () => {
      const store = installFakeWindow('http://engy.local/?token=short');
      bootstrapClientToken();
      expect(store.has(STORAGE_KEY)).toBe(false);
    });

    it('should do nothing when there is no token in the URL', () => {
      const store = installFakeWindow('http://engy.local/');
      store.set(STORAGE_KEY, GOOD_TOKEN);
      bootstrapClientToken();
      expect(store.get(STORAGE_KEY)).toBe(GOOD_TOKEN);
    });

    describe('when a working token is already stored', () => {
      it('should not replace it with an unverified one from the URL', async () => {
        // The whole point: a `/?token=junk` link must not be able to swap out a
        // credential that works and leave every later request failing.
        const store = installFakeWindow(`http://engy.local/?token=${OTHER_TOKEN}`);
        store.set(STORAGE_KEY, GOOD_TOKEN);
        vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 401 })));

        bootstrapClientToken();
        expect(store.get(STORAGE_KEY)).toBe(GOOD_TOKEN);
        await settle();
        expect(store.get(STORAGE_KEY)).toBe(GOOD_TOKEN);
      });

      it('should keep it when the server is unreachable', async () => {
        const store = installFakeWindow(`http://engy.local/?token=${OTHER_TOKEN}`);
        store.set(STORAGE_KEY, GOOD_TOKEN);
        vi.stubGlobal(
          'fetch',
          vi.fn(async () => {
            throw new Error('network down');
          }),
        );

        bootstrapClientToken();
        await settle();
        expect(store.get(STORAGE_KEY)).toBe(GOOD_TOKEN);
      });

      it('should replace it once the new token proves itself', async () => {
        // Re-enrolment after regenerating {ENGY_DIR}/auth-token must still work.
        const store = installFakeWindow(`http://engy.local/?token=${OTHER_TOKEN}`);
        store.set(STORAGE_KEY, GOOD_TOKEN);
        const fetchMock = vi.fn(
          async (_url: string, _init: RequestInit) => new Response('{}', { status: 200 }),
        );
        vi.stubGlobal('fetch', fetchMock);

        bootstrapClientToken();
        await settle();

        expect(store.get(STORAGE_KEY)).toBe(OTHER_TOKEN);
        // Probed with the candidate, never with the token already held.
        const headers = fetchMock.mock.calls[0][1].headers as Record<string, string>;
        expect(headers['x-engy-token']).toBe(OTHER_TOKEN);
      });

      it('should not probe when the URL repeats the stored token', async () => {
        const store = installFakeWindow(`http://engy.local/?token=${GOOD_TOKEN}`);
        store.set(STORAGE_KEY, GOOD_TOKEN);
        const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
        vi.stubGlobal('fetch', fetchMock);

        bootstrapClientToken();
        await settle();
        expect(fetchMock).not.toHaveBeenCalled();
      });
    });
  });

  describe('authHeaders', () => {
    it('should send the token header when one is stored', () => {
      const store = installFakeWindow('http://engy.local/');
      store.set(STORAGE_KEY, GOOD_TOKEN);
      expect(authHeaders()).toEqual({ 'x-engy-token': GOOD_TOKEN });
      expect(hasClientToken()).toBe(true);
    });

    it('should send nothing when no token is stored', () => {
      installFakeWindow('http://engy.local/');
      expect(authHeaders()).toEqual({});
      expect(hasClientToken()).toBe(false);
    });
  });
});
