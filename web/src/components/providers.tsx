"use client";

import { useEffect, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { trpc, getTrpcClientOptions } from "@/lib/trpc";
import { bootstrapClientToken, stripTokenFromUrl } from "@/lib/client-auth";
import { ThemeProvider } from "./theme-provider";

export function Providers({ children }: { children: React.ReactNode }) {
  // Capture a `?token=` bootstrap param into localStorage before the tRPC client
  // issues its first request. Runs once (useState initializer); no-op in none mode.
  useState(() => {
    bootstrapClientToken();
    return null;
  });

  // Strip the token from the URL after hydration (see stripTokenFromUrl).
  useEffect(() => {
    stripTokenFromUrl();
  }, []);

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
    <ThemeProvider>
      <trpc.Provider client={trpcClient} queryClient={queryClient}>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </trpc.Provider>
    </ThemeProvider>
  );
}
