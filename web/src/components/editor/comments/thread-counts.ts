export interface ThreadCounts {
  open: number;
  resolved: number;
}

export function countThreads(
  threads: Iterable<{ resolved?: boolean; deletedAt?: Date }>,
): ThreadCounts {
  const counts: ThreadCounts = { open: 0, resolved: 0 };
  for (const thread of threads) {
    if (thread.deletedAt) continue;
    if (thread.resolved) counts.resolved += 1;
    else counts.open += 1;
  }
  return counts;
}
