'use client';

import { createContext, useContext, type ReactNode } from 'react';

/**
 * Whether the web UI requires a sign-in, resolved on the server and handed to
 * the client as a prop.
 *
 * The alternative — each component probing `/api/account` to find out — costs a
 * request per component on every page load, and in the default `none` mode
 * every one of those is a guaranteed 404. The server already knows the answer,
 * so it just says so.
 */
const LoginEnabledContext = createContext(false);

export function LoginEnabledProvider({
  enabled,
  children,
}: {
  enabled: boolean;
  children: ReactNode;
}) {
  return <LoginEnabledContext value={enabled}>{children}</LoginEnabledContext>;
}

export function useLoginEnabled(): boolean {
  return useContext(LoginEnabledContext);
}
