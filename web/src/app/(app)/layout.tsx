import { Suspense } from "react";
import { headers } from "next/headers";
import type { Metadata, Viewport } from "next";
import { JetBrains_Mono } from "next/font/google";
import { Providers } from "@/components/providers";
import { TabShell } from "@/components/tabs/tab-shell";
import { InboxLiveSync } from "@/components/inbox/inbox-live-sync";
import { QuestionLiveSync } from "@/components/questions/question-live-sync";
import { EventsProvider } from "@/contexts/events-context";
import { AuthRequiredNotice } from "@/components/auth/auth-required-notice";
import { Toaster } from "@/components/ui/sonner";
import { PrAttentionToaster } from "@/components/prs/pr-attention-toaster";
import { isLoginRequired } from "@/server/lib/login-config";
import "../globals.css";

const jetbrainsMono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-sans" });

export const metadata: Metadata = {
  description: "Engineering workspace manager",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  interactiveWidget: "resizes-content",
};

// Rendered per request rather than prerendered: `isLoginRequired()` reads the
// environment of the running server, and a value baked at build time would be
// wrong for anyone who enables the login screen afterwards. The shell is a
// client-side SPA, so there is nothing to gain from prerendering it anyway.
export const dynamic = "force-dynamic";

// RootLayout intentionally ignores `children` from Next.js routing —
// TabShell owns rendering for every tab via virtualPath dispatch (see tab-content.tsx).
// The page.tsx components are never mounted, so their hooks/queries don't run.
export default async function RootLayout() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="en" className={jetbrainsMono.variable} suppressHydrationWarning>
      <body className="font-sans antialiased">
        <Providers loginEnabled={isLoginRequired()} nonce={nonce}>
          <div className="flex h-dvh flex-col overflow-hidden">
            <EventsProvider>
              <Suspense>
                <TabShell />
              </Suspense>
              <PrAttentionToaster />
              <InboxLiveSync />
              <QuestionLiveSync />
            </EventsProvider>
          </div>
          <AuthRequiredNotice />
          <Toaster />
        </Providers>
      </body>
    </html>
  );
}
