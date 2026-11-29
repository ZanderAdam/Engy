import { useEffect, useState } from 'react';
import { bootstrapClientToken, stripTokenFromUrl } from '@/lib/client-auth';

/**
 * Capture a `?token=...` bootstrap param into localStorage, then clean it out of
 * the visible URL. Needed on both entry points: the app shell (so the first tRPC
 * request is authorised) and the login screen (so first-run setup can prove
 * token possession while the server is exposed).
 */
export function useTokenBootstrap(): void {
  // During render, before any request fires — not in an effect.
  useState(() => {
    bootstrapClientToken();
    return null;
  });

  // Post-hydration: a replaceState during render is clobbered by the App Router.
  useEffect(() => {
    stripTokenFromUrl();
  }, []);
}
