'use client';

import { createContext, useContext } from 'react';
import type { TerminalScope, TerminalStatus, SplitPosition, TerminalDropdownGroup } from './types';
import type { TerminalActions } from './terminal';

export interface TerminalDockContextValue {
  openTerminal: (scope?: TerminalScope, position?: SplitPosition) => void;
  handleStatusChange: (sessionId: string, status: TerminalStatus) => void;
  handleReady: (sessionId: string, actions: TerminalActions | null) => void;
  handleOscTitle: (sessionId: string, title: string) => void;
  renameTerminal: (sessionId: string, newLabel: string) => void;
  onCollapse: () => void;
  extraDropdownGroups?: TerminalDropdownGroup[];
  containerEnabled?: boolean;
  defaultScope?: TerminalScope;
  global?: boolean;
}

export const TerminalDockContext = createContext<TerminalDockContextValue | null>(null);

export function useTerminalDock(): TerminalDockContextValue {
  const ctx = useContext(TerminalDockContext);
  if (!ctx) throw new Error('useTerminalDock must be used within TerminalDockContext');
  return ctx;
}
