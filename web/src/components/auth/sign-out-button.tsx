'use client';

import { signOut } from 'next-auth/react';
import { RiLogoutBoxRLine } from '@remixicon/react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useLoginEnabled } from '@/contexts/login-context';
import { clearClientToken, closeMediaSession } from '@/lib/client-auth';

/** Rendered only when the login screen is enabled — there is nothing to sign out of otherwise. */
export function SignOutButton() {
  const loginEnabled = useLoginEnabled();
  if (!loginEnabled) return null;

  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label="Sign out"
            onClick={async () => {
              // Drop this browser's copy of the bearer token too. Note the token
              // itself is not rotated, so anyone who obtained it another way
              // keeps access — see the README follow-up.
              await closeMediaSession();
              clearClientToken();
              await signOut({ redirect: false });
              window.location.assign('/login');
            }}
            className="flex items-center justify-center rounded p-1 transition-colors hover:bg-muted"
          >
            <RiLogoutBoxRLine className="size-4 text-muted-foreground" />
          </button>
        </TooltipTrigger>
        <TooltipContent>Sign out</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
