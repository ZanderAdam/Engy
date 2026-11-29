import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthRequiredNoticeView } from './auth-required-notice';
import { authFetch, notifyAuthRejected, onAuthRejected } from '@/lib/client-auth';

function installFakeWindow(): void {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: Object.assign(new EventTarget(), { localStorage: { getItem: () => null } }),
  });
}

describe('auth rejection notice', () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'window');
    vi.unstubAllGlobals();
  });

  describe('notifier', () => {
    it('[FR-WS-1050] should call a subscriber when a request is rejected and stop after unsubscribe', () => {
      installFakeWindow();
      const listener = vi.fn();
      const unsubscribe = onAuthRejected(listener);
      notifyAuthRejected();
      expect(listener).toHaveBeenCalledTimes(1);
      unsubscribe();
      notifyAuthRejected();
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('[FR-WS-1050] should report a 401 from authFetch and stay quiet on 200', async () => {
      installFakeWindow();
      const listener = vi.fn();
      onAuthRejected(listener);
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('', { status: 200 })));
      await authFetch('/x');
      expect(listener).not.toHaveBeenCalled();
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('', { status: 401 })));
      await authFetch('/x');
      expect(listener).toHaveBeenCalledTimes(1);
    });
  });

  describe('view', () => {
    it('[FR-WS-1050] should explain the missing token and how to fix it', () => {
      const html = renderToStaticMarkup(
        createElement(AuthRequiredNoticeView, { loginEnabled: false }),
      );
      expect(html).toContain('no valid Engy token');
      expect(html).toContain('?token=');
      expect(html).toContain('auth-token');
      expect(html).not.toContain('/login');
    });

    it('[FR-WS-1050] should link to the sign-in page when password login is on', () => {
      const html = renderToStaticMarkup(
        createElement(AuthRequiredNoticeView, { loginEnabled: true }),
      );
      expect(html).toContain('href="/login"');
    });
  });
});
