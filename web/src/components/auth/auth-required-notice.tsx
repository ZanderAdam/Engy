"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { onAuthRejected } from "@/lib/client-auth";
import { useLoginEnabled } from "@/contexts/login-context";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export function AuthRequiredNoticeView({ loginEnabled }: { loginEnabled: boolean }) {
  return (
    <div className="bg-background fixed inset-0 z-50 flex items-center justify-center p-4">
      <Card className="w-full max-w-lg">
        <CardHeader>
          <CardTitle>This browser has no valid Engy token</CardTitle>
          <CardDescription>The server refused the request, so Engy cannot load data.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <p>
            Open the sign-in link that the server printed when it started. It looks like{" "}
            <code>http://localhost:&lt;port&gt;/?token=&lt;token&gt;</code>. Open it once in this
            browser.
          </p>
          <p>
            The token is in the file <code>auth-token</code> in your Engy data directory (
            <code>~/.engy/auth-token</code> by default).
          </p>
          {loginEnabled && (
            <Button asChild>
              <Link href="/login">Sign in with your password</Link>
            </Button>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export function AuthRequiredNotice() {
  const loginEnabled = useLoginEnabled();
  const [rejected, setRejected] = useState(false);

  useEffect(() => onAuthRejected(() => setRejected(true)), []);

  return rejected ? <AuthRequiredNoticeView loginEnabled={loginEnabled} /> : null;
}
