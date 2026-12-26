'use client';

import { useCallback } from 'react';
import { resolveModTarget, type TargetResolution } from '@/components/mods/target';
import { useModTarget } from '@/components/mods/use-mod-target';
import { useVirtualParams } from '@/components/tabs/tab-context';
import { useAgentTerminals } from '@/components/terminal/use-agent-terminals';
import { useSendToTerminal } from '@/components/terminal/use-send-to-terminal';
import { useTerminalScope } from '@/components/terminal/use-terminal-scope';

/**
 * The mod target, plus any live agent of this scope when no dock shows and none is
 * remembered: a phone that never opened the terminal, or a page outside a project.
 */
export function useMediaTarget() {
  const params = useVirtualParams();
  const terminal = useModTarget(params.workspace ?? '', params.project ?? '');
  const { resolveShownTarget } = useSendToTerminal();
  const { agents } = useAgentTerminals();
  const { groupKey } = useTerminalScope();
  const { resolve: resolveRemembered } = terminal;

  const resolve = useCallback((): TargetResolution => {
    const found = resolveRemembered();
    // A shown terminal that cannot take the text keeps its own reason.
    if (found.target || resolveShownTarget()) return found;
    const recent = agents.map((agent) => agent.sessionId);
    return resolveModTarget({ active: null, recent, agents, groupKey });
  }, [resolveRemembered, resolveShownTarget, agents, groupKey]);

  return { ...terminal, resolve };
}
