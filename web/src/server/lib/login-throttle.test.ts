import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { resetLoginThrottle, withLoginThrottle } from './login-throttle';

const MAX_CONSECUTIVE_FAILURES = 10;
const LOCKOUT_BASE_MS = 60_000;

/** Burn through one full lockout trigger. */
async function failUntilLocked(): Promise<void> {
  for (let i = 0; i < MAX_CONSECUTIVE_FAILURES; i++) {
    await withLoginThrottle(async () => null);
  }
}

describe('login throttle', () => {
  beforeEach(() => {
    resetLoginThrottle();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('guessing', () => {
    it('should pass a successful verification through untouched', async () => {
      expect(await withLoginThrottle(async () => 'aleks')).toBe('aleks');
    });

    it('should keep accepting attempts below the failure limit', async () => {
      for (let i = 0; i < MAX_CONSECUTIVE_FAILURES - 1; i++) {
        await withLoginThrottle(async () => null);
      }
      expect(await withLoginThrottle(async () => 'aleks')).toBe('aleks');
    });

    it('should lock out after consecutive failures without running the verifier', async () => {
      for (let i = 0; i < MAX_CONSECUTIVE_FAILURES; i++) {
        await withLoginThrottle(async () => null);
      }

      let ran = false;
      const result = await withLoginThrottle(async () => {
        ran = true;
        return 'aleks';
      });
      expect(result).toBeNull();
      expect(ran).toBe(false);
    });

    it('should forget failures once one succeeds', async () => {
      for (let i = 0; i < MAX_CONSECUTIVE_FAILURES - 1; i++) {
        await withLoginThrottle(async () => null);
      }
      await withLoginThrottle(async () => 'aleks');
      for (let i = 0; i < MAX_CONSECUTIVE_FAILURES - 1; i++) {
        await withLoginThrottle(async () => null);
      }
      expect(await withLoginThrottle(async () => 'aleks')).toBe('aleks');
    });
  });

  describe('lockout backoff', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    it('should let attempts resume once the lockout expires', async () => {
      await failUntilLocked();
      vi.advanceTimersByTime(LOCKOUT_BASE_MS + 1);
      expect(await withLoginThrottle(async () => 'aleks')).toBe('aleks');
    });

    it('should double the lockout each time it repeats', async () => {
      await failUntilLocked();
      vi.advanceTimersByTime(LOCKOUT_BASE_MS + 1);

      // Second lockout must outlast the first, so a patient attacker cannot
      // settle into a steady MAX_CONSECUTIVE_FAILURES-per-window drip.
      await failUntilLocked();
      vi.advanceTimersByTime(LOCKOUT_BASE_MS + 1);
      expect(await withLoginThrottle(async () => 'aleks')).toBeNull();

      vi.advanceTimersByTime(LOCKOUT_BASE_MS);
      expect(await withLoginThrottle(async () => 'aleks')).toBe('aleks');
    });

    it('should reset the backoff after a successful sign-in', async () => {
      await failUntilLocked();
      vi.advanceTimersByTime(LOCKOUT_BASE_MS + 1);
      await withLoginThrottle(async () => 'aleks');

      // Back to the shortest lockout, so one bad day doesn't punish the
      // operator for the rest of the process lifetime.
      await failUntilLocked();
      vi.advanceTimersByTime(LOCKOUT_BASE_MS + 1);
      expect(await withLoginThrottle(async () => 'aleks')).toBe('aleks');
    });
  });

  describe('concurrency', () => {
    it('should refuse work beyond the in-flight cap so scrypt cannot starve the threadpool', async () => {
      let started = 0;
      let release: () => void = () => {};
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });

      const attempt = () =>
        withLoginThrottle(async () => {
          started += 1;
          await blocked;
          return 'aleks';
        });

      const inFlight = [attempt(), attempt()];
      // Let both occupy their slots before the third arrives.
      await Promise.resolve();
      const overflow = await attempt();

      expect(overflow).toBeNull();
      expect(started).toBe(2);

      release();
      expect(await Promise.all(inFlight)).toEqual(['aleks', 'aleks']);
    });

    it('should free slots again once verification finishes', async () => {
      await Promise.all([withLoginThrottle(async () => 'a'), withLoginThrottle(async () => 'b')]);
      expect(await withLoginThrottle(async () => 'aleks')).toBe('aleks');
    });
  });
});
