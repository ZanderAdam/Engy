import type { SessionPr } from '@/server/tasks/session-prs';

export function uniquePrs(prs: readonly SessionPr[]): SessionPr[] {
  const oldestFirst = [...prs].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const byUrl = new Map<string, SessionPr>();
  for (const pr of oldestFirst) {
    if (!byUrl.has(pr.url)) byUrl.set(pr.url, pr);
  }
  return [...byUrl.values()];
}
