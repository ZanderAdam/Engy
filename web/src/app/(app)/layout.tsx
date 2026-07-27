import { Suspense } from "react";
import type { Metadata, Viewport } from "next";
import { JetBrains_Mono } from "next/font/google";
import { Providers } from "@/components/providers";
import { TabShell } from "@/components/tabs/tab-shell";
import { Toaster } from "@/components/ui/sonner";
import { isLoginRequired } from "@/server/lib/login-config";
import "../globals.css";

const jetbrainsMono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-sans" });

export const metadata: Metadata = {
  title: "Engy",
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
export default function RootLayout() {
  return (
    <html lang="en" className={jetbrainsMono.variable} suppressHydrationWarning>
      <body className="font-sans antialiased">
        <Providers loginEnabled={isLoginRequired()}>
          <div className="flex h-dvh flex-col overflow-hidden">
            <Suspense>
              <TabShell />
            </Suspense>
          </div>
          <Toaster />
        </Providers>
      </body>
    </html>
  );
}
