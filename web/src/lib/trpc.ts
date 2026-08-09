import { createTRPCReact } from "@trpc/react-query";
import { createTRPCClient, httpBatchLink, type TRPCClient } from "@trpc/client";
import type { inferRouterOutputs } from "@trpc/server";
import superjson from "superjson";
import type { AppRouter } from "@/server/trpc/root";
import { authHeaders } from "@/lib/client-auth";

export const trpc = createTRPCReact<AppRouter>();

export type RouterOutputs = inferRouterOutputs<AppRouter>;

let client: TRPCClient<AppRouter> | undefined;

/** The one tRPC client. Built on first call, not at import. */
export function getTrpcClient(): TRPCClient<AppRouter> {
  client ??= createTRPCClient<AppRouter>({
    links: [
      httpBatchLink({
        url: "/api/trpc",
        transformer: superjson,
        headers: () => authHeaders(),
      }),
    ],
  });
  return client;
}
