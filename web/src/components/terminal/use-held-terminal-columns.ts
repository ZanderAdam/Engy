'use client';

import { useEffect, useState } from 'react';
import type { SessionListItem } from './session-to-tab';
import {
  holdColumns,
  msUntilNextColumnChange,
  shownColumn,
  type ColumnHolds,
  type TerminalColumn,
} from './terminal-board-model';

export function useHeldTerminalColumns(
  sessions: SessionListItem[] | undefined,
): (session: SessionListItem) => TerminalColumn {
  const [holds, setHolds] = useState<ColumnHolds>({});

  useEffect(() => {
    if (!sessions) return;
    const now = performance.now();
    const holdsAreCurrent = holdColumns(holds, sessions, now) === holds;
    const delay = holdsAreCurrent ? msUntilNextColumnChange(holds, now) : 0;
    if (delay === null) return;
    const timer = setTimeout(
      () => setHolds((prev) => holdColumns(prev, sessions, performance.now())),
      delay,
    );
    return () => clearTimeout(timer);
  }, [sessions, holds]);

  return (session) => shownColumn(holds[session.sessionId], session);
}
