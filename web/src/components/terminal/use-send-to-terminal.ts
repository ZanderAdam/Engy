'use client';

import { useCallback } from 'react';
import { useTerminalActive } from './use-terminal-active';
import { useTabId } from '@/components/tabs/tab-context';
import type { TerminalScope } from './types';

export interface ResolvedTarget {
  sessionId: string;
  /** False for a plain shell. */
  agent: boolean;
  title: string;
}

export function useSendToTerminal() {
  const terminalActive = useTerminalActive();
  const tabId = useTabId();

  const dispatchInject = useCallback(
    (context: string, terminalId?: string): boolean => {
      // useTabId() returns null outside a TabContext; only `undefined` means
      // "any tab may take this" — null would address a tab that doesn't exist.
      const detail: { context: string; terminalId?: string; tabId?: string; handled?: boolean } = {
        context,
        ...(terminalId ? { terminalId } : {}),
        ...(tabId ? { tabId } : {}),
      };
      window.dispatchEvent(new CustomEvent('terminal:inject', { detail }));
      // Listeners ran synchronously above, so this already reflects whether a
      // terminal took the text.
      return detail.handled === true;
    },
    [tabId],
  );

  const sendToTerminal = useCallback(
    (content: string, terminalId?: string) => {
      if (!content) return;
      dispatchInject(content, terminalId);
      // Send Enter as a separate event so the PTY processes the content first
      setTimeout(() => dispatchInject('\r', terminalId), 50);
    },
    [dispatchInject],
  );

  // Same wire event as sendToTerminal, minus the trailing \r — for callers
  // (voice dictation) that must never auto-submit into a live agent terminal.
  const insertToTerminal = useCallback(
    (content: string, terminalId?: string): boolean => {
      if (!content) return false;
      return dispatchInject(content, terminalId);
    },
    [dispatchInject],
  );

  // Just the Enter that insertToTerminal deliberately withholds, so voice can
  // dictate and submit as two separate spoken steps.
  const submitTerminal = useCallback(
    (terminalId?: string): boolean => dispatchInject('\r', terminalId),
    [dispatchInject],
  );

  // Asks the terminal managers which session an inject would land in, without
  // writing anything, so a send can go through the server by session id.
  const probeTarget = useCallback(
    (visibleOnly: boolean): ResolvedTarget | null => {
      const detail: {
        context: string;
        resolveOnly: true;
        visibleOnly: boolean;
        tabId?: string;
      } & Partial<ResolvedTarget> = {
        context: '',
        resolveOnly: true,
        visibleOnly,
        ...(tabId ? { tabId } : {}),
      };
      window.dispatchEvent(new CustomEvent('terminal:inject', { detail }));
      const { sessionId, agent = false, title = '' } = detail;
      return sessionId ? { sessionId, agent, title } : null;
    },
    [tabId],
  );

  const resolveTargetSession = useCallback(
    (): string | null => probeTarget(false)?.sessionId ?? null,
    [probeTarget],
  );

  // Only a dock on screen answers, so nothing lands where the user cannot see it.
  const resolveShownTarget = useCallback(() => probeTarget(true), [probeTarget]);

  const openNewTerminal = useCallback(
    (scope: TerminalScope) => {
      window.dispatchEvent(new CustomEvent('terminal:open', { detail: { scope, tabId } }));
    },
    [tabId],
  );

  const focusTerminal = useCallback(
    (sessionId: string, groupKey?: string) => {
      window.dispatchEvent(
        new CustomEvent('terminal:focus', {
          detail: { sessionId, ...(tabId ? { tabId } : {}), ...(groupKey ? { groupKey } : {}) },
        }),
      );
    },
    [tabId],
  );

  return {
    sendToTerminal,
    insertToTerminal,
    submitTerminal,
    resolveShownTarget,
    resolveTargetSession,
    openNewTerminal,
    focusTerminal,
    terminalActive,
  };
}
