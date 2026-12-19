import type { TaskSession } from '@/server/tasks/sessions';
import type { SessionPr } from '@/server/tasks/session-prs';

type TaskSessionAction = 'open' | 'resume';

export function taskSessionAction(session: TaskSession): TaskSessionAction | null {
  if (session.kind === 'execution') return null;
  if (!session.workspaceSlug) return null;
  if (session.state === 'ended') return session.agentType === 'claude' ? 'resume' : null;
  return 'open';
}

export function taskSessionStateLabel(session: TaskSession): string {
  if (session.kind === 'execution') return session.status;
  return session.state;
}

export function taskSessionTitle(session: TaskSession): string {
  if (session.kind === 'terminal') return session.label;
  const mode = session.executionMode ?? 'task';
  return `Background ${mode} run`;
}

export function taskPrs(sessions: readonly TaskSession[]): SessionPr[] {
  const oldestFirst = sessions
    .flatMap((session) => session.prs)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const byUrl = new Map<string, SessionPr>();
  for (const pr of oldestFirst) {
    if (!byUrl.has(pr.url)) byUrl.set(pr.url, pr);
  }
  return [...byUrl.values()];
}
