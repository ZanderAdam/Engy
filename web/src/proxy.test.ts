import { describe, it, expect, vi } from 'vitest';
import { config } from './proxy';

vi.mock('@/auth', () => ({ getOperatorSession: vi.fn() }));

const matcher = new RegExp(`^${config.matcher[0]}$`);

describe('proxy', () => {
  describe('matcher', () => {
    it.each(['/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png'])(
      'should skip %s so Chrome can fetch it without a session',
      (path) => {
        expect(matcher.test(path)).toBe(false);
      },
    );

    it.each(['/', '/login', '/w/engy/tasks'])('should gate %s', (path) => {
      expect(matcher.test(path)).toBe(true);
    });
  });
});
