'use client';

import { useEffect, useState } from 'react';
import { signIn } from 'next-auth/react';
import { RiLock2Line } from '@remixicon/react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useTokenBootstrap } from '@/hooks/use-token-bootstrap';
import { adoptSessionToken, authFetch } from '@/lib/client-auth';

interface AccountState {
  hasAccount: boolean;
  setupAllowed: boolean;
}

export function LoginForm() {
  // A `?token=` on the login URL is how first-run setup is authorised when the
  // server is already exposed — capture it before the setup request goes out.
  useTokenBootstrap();

  const [account, setAccount] = useState<AccountState | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  // Sticky: once the account exists, a retry must go straight to sign-in.
  // Re-POSTing would 409 and strand the operator on the setup form.
  const [accountCreated, setAccountCreated] = useState(false);

  useEffect(() => {
    authFetch('/api/account')
      .then((res) => (res.ok ? (res.json() as Promise<AccountState>) : null))
      .then(setAccount)
      .catch(() => setAccount(null));
  }, []);

  const isSetup = account !== null && !account.hasAccount && !accountCreated;

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError(null);

    if (isSetup) {
      if (password !== confirm) {
        setError('Passwords do not match.');
        setPending(false);
        return;
      }
      const res = await authFetch('/api/account', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      if (!res.ok) {
        const { error: message } = (await res.json().catch(() => ({}))) as { error?: string };
        setError(message ?? 'Could not create the account.');
        setPending(false);
        return;
      }
      setAccountCreated(true);
    }

    const result = await signIn('credentials', { username, password, redirect: false });
    if (!result || result.error) {
      // The account may well exist by now — say "sign in failed" rather than
      // "wrong password", which would be misleading right after creating it.
      setError(
        isSetup
          ? 'Account created, but signing in failed. Try signing in again.'
          : 'Incorrect username or password.',
      );
      setPassword('');
      setConfirm('');
      setPending(false);
      return;
    }

    // Pull the bearer token the rest of the app authenticates with before
    // leaving the login screen — the session cookie alone can't drive tRPC or
    // the WebSockets. A full navigation (not a router push) remounts the app
    // shell so every client picks the token up.
    await adoptSessionToken();
    window.location.assign('/');
  }

  if (account === null) return null;

  if (isSetup && !account.setupAllowed) {
    return (
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>Setup unavailable</CardTitle>
          <CardDescription>
            Engy has no account yet. Creating one requires your auth token — append{' '}
            <code>?token=</code> and the token to this URL. You&apos;ll find it in{' '}
            <code>{'{ENGY_DIR}'}/auth-token</code>.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <Card className="w-full max-w-sm">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <RiLock2Line className="size-4" aria-hidden />
          {isSetup ? 'Create your account' : 'Engy'}
        </CardTitle>
        <CardDescription>
          {isSetup
            ? 'Pick the credentials that will unlock this Engy instance.'
            : 'Sign in to continue.'}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="username">Username</Label>
            <Input
              id="username"
              name="username"
              autoComplete="username"
              autoFocus
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="password">Password</Label>
            <Input
              id="password"
              name="password"
              type="password"
              autoComplete={isSetup ? 'new-password' : 'current-password'}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? 'login-error' : undefined}
            />
          </div>
          {isSetup && (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="confirm">Confirm password</Label>
              <Input
                id="confirm"
                name="confirm"
                type="password"
                autoComplete="new-password"
                required
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
              />
            </div>
          )}
          {error && (
            <p id="login-error" role="alert" className="text-destructive text-xs">
              {error}
            </p>
          )}
          <Button type="submit" disabled={pending || !username || !password}>
            {isSetup ? 'Create account' : 'Sign in'}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
