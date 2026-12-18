export type QuestionGroup = { taskId: number } | { sessionId: string };

export interface UnansweredGroupRow {
  taskId: number | null;
  sessionId: string;
  count: number;
}

export type QuestionListEntry =
  | { kind: 'task'; taskId: number; count: number }
  | { kind: 'session'; sessionId: string; count: number };

export function questionListEntries(rows: readonly UnansweredGroupRow[]): QuestionListEntry[] {
  const taskCounts = new Map<number, number>();
  const sessionEntries: QuestionListEntry[] = [];
  for (const row of rows) {
    if (row.taskId === null) {
      sessionEntries.push({ kind: 'session', sessionId: row.sessionId, count: row.count });
    } else {
      taskCounts.set(row.taskId, (taskCounts.get(row.taskId) ?? 0) + row.count);
    }
  }
  const taskEntries: QuestionListEntry[] = [...taskCounts].map(([taskId, count]) => ({
    kind: 'task',
    taskId,
    count,
  }));
  return [...taskEntries, ...sessionEntries];
}

export function unansweredCountForSession(
  rows: readonly UnansweredGroupRow[],
  sessionId: string,
): number {
  return rows
    .filter((row) => row.sessionId === sessionId)
    .reduce((total, row) => total + row.count, 0);
}
