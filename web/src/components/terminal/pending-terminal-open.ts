import type { TerminalScope } from './types';

export const PENDING_OPEN_TIMEOUT_MS = 10_000;

const requestedAt = new Map<string, number>();

export function requestTerminalOpen(groupKey: string, now: number = Date.now()): void {
  requestedAt.set(groupKey, now);
}

export function takeTerminalOpen(groupKey: string, now: number = Date.now()): boolean {
  const at = requestedAt.get(groupKey);
  if (at === undefined) return false;
  requestedAt.delete(groupKey);
  return now - at < PENDING_OPEN_TIMEOUT_MS;
}

function isResolvedScope(scope: TerminalScope): boolean {
  if (!scope.workingDir) return false;
  return scope.scopeType !== 'project' || scope.projectId !== undefined;
}

interface DockReadiness {
  receivesExternalEvents: boolean;
  sessionsRestored: boolean;
  tabActive: boolean;
  scope: TerminalScope | undefined;
}

export function canServeTerminalOpen(dock: DockReadiness): dock is DockReadiness & {
  scope: TerminalScope;
} {
  if (!dock.receivesExternalEvents || !dock.sessionsRestored || !dock.tabActive) return false;
  return dock.scope !== undefined && isResolvedScope(dock.scope);
}
