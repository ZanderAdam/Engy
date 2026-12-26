'use client';

import { useEffect, useState } from 'react';
import { openMediaSession } from '@/lib/client-auth';

let session: Promise<boolean> | null = null;

export function ensureMediaSession(): Promise<boolean> {
  session ??= openMediaSession().then((opened) => {
    if (!opened) session = null;
    return opened;
  });
  return session;
}

export function renewMediaSession(): Promise<boolean> {
  session = null;
  return ensureMediaSession();
}

/** `ready` turns true after the first attempt: a failed one shows as a load error. */
export function useMediaSession(): { ready: boolean; renew(): Promise<boolean> } {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let mounted = true;
    void ensureMediaSession().then(() => {
      if (mounted) setReady(true);
    });
    return () => {
      mounted = false;
    };
  }, []);

  return { ready, renew: renewMediaSession };
}
