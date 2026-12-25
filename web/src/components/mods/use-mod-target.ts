'use client';

import { useCallback, useEffect, useState } from 'react';
import { recentAgentTerminals } from '@/components/terminal/last-agent-terminal';
import { useAgentTerminals } from '@/components/terminal/use-agent-terminals';
import { useSendToTerminal } from '@/components/terminal/use-send-to-terminal';
import { useTerminalScope } from '@/components/terminal/use-terminal-scope';
import { useOptionalTab } from '@/components/tabs/tab-context';
import { resolveModTarget, type ModTarget, type TargetResolution } from './target';

const REFRESH_MS = 500;

export function useModTarget(workspaceSlug: string, projectSlug: string) {
  const { resolveShownTarget, focusTerminal } = useSendToTerminal();
  const { agents } = useAgentTerminals();
  const isTabActive = useOptionalTab()?.isActive ?? true;
  const { groupKey } = useTerminalScope();

  const resolve = useCallback(
    (): TargetResolution =>
      resolveModTarget({
        active: resolveShownTarget(),
        recent: recentAgentTerminals({ workspaceSlug, projectSlug }),
        agents,
        groupKey,
      }),
    [resolveShownTarget, agents, workspaceSlug, projectSlug, groupKey],
  );

  const [shown, setShown] = useState<ModTarget | null>(null);
  // Terminal focus, titles and docks change without one common event, so poll.
  useEffect(() => {
    if (!isTabActive) return;
    const refresh = () => {
      const { target } = resolve();
      setShown((prev) =>
        prev?.sessionId === target?.sessionId && prev?.title === target?.title ? prev : target,
      );
    };
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(timer);
  }, [resolve, isTabActive]);

  return { target: shown, resolve, focusTerminal };
}
