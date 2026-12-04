"use client";

import { useEffect, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { trpc, getTrpcClientOptions } from "@/lib/trpc";
import { useTokenBootstrap } from "@/hooks/use-token-bootstrap";
import { LoginEnabledProvider } from "@/contexts/login-context";
import { NonceProvider } from "@/contexts/nonce-context";
import { adoptSessionToken, hasClientToken } from "@/lib/client-auth";
import { ThemeProvider } from "./theme-provider";

export function Providers({
  loginEnabled,
  nonce,
  children,
}: {
  loginEnabled: boolean;
  nonce?: string;
  children: React.ReactNode;
}) {
  useTokenBootstrap();

  // Reached the app shell (so a login session exists) but no stored token —
  // cleared storage, or a different device. Trade the session for one rather
  // than failing every request silently. Deliberately not in
  // useTokenBootstrap: on the login screen there is no session to trade yet.
  useEffect(() => {
    if (loginEnabled && !hasClientToken()) void adoptSessionToken();
  }, [loginEnabled]);

  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            retry: 1,
            refetchOnWindowFocus: false,
          },
        },
      }),
  );
  const [trpcClient] = useState(() => trpc.createClient(getTrpcClientOptions()));

  return (
    <ThemeProvider nonce={nonce}>
      <NonceProvider nonce={nonce}>
        <LoginEnabledProvider enabled={loginEnabled}>
          <trpc.Provider client={trpcClient} queryClient={queryClient}>
            <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
          </trpc.Provider>
        </LoginEnabledProvider>
      </NonceProvider>
    </ThemeProvider>
  );
}
