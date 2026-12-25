'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { trpc } from '@/lib/trpc';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { formatRelativeTime } from '@/lib/relative-time';

export function GameFeedbackSettings({ projectId }: { projectId: number }) {
  const utils = trpc.useUtils();
  // godot-kit creates tokens outside this page, so a cached list goes stale.
  const { data: tokens } = trpc.project.listGameTokens.useQuery(
    { projectId },
    { refetchOnMount: 'always' },
  );
  const revoke = trpc.project.revokeGameToken.useMutation({
    onSuccess: () => utils.project.listGameTokens.invalidate({ projectId }),
    onError: (error) => toast.error(`Could not revoke the token: ${error.message}`),
  });
  const [revoking, setRevoking] = useState<{ id: number; name: string } | null>(null);

  if (!tokens) return null;

  return (
    <section aria-label="Game feedback" className="flex flex-col gap-2">
      <h3 className="text-xs font-semibold">Game feedback</h3>
      {tokens.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          No game tokens. The godot-kit publish command creates one, so a dev build can send
          feedback here.
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-border border border-border">
          {tokens.map((token) => (
            <li key={token.id} className="flex items-center gap-3 px-3 py-2 text-xs">
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-medium">{token.name}</span>
                <span className="text-muted-foreground">
                  Created {new Date(token.createdAt).toLocaleDateString()} · Last used{' '}
                  {token.lastUsedAt ? formatRelativeTime(token.lastUsedAt) : 'never'}
                </span>
              </div>
              <Button size="xs" variant="ghost" onClick={() => setRevoking(token)}>
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}
      <AlertDialog open={revoking !== null} onOpenChange={(open) => !open && setRevoking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke game token?</AlertDialogTitle>
            <AlertDialogDescription>
              Builds that use <span className="font-mono">{revoking?.name}</span> can no longer send
              feedback. Publish the game again to get a new token.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => revoking && revoke.mutate({ id: revoking.id })}
            >
              Revoke token
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
