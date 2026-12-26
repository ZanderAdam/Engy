import type { MediaThread } from '@/lib/media-feedback';

/** Per document: how many comments are open, and whether it has drawings. */
export function galleryBadges(threads: MediaThread[], marked: { documentPath: string }[]) {
  const openCounts = new Map<string, number>();
  for (const thread of threads) {
    if (thread.resolved) continue;
    openCounts.set(thread.documentPath, (openCounts.get(thread.documentPath) ?? 0) + 1);
  }
  return { openCounts, drawn: new Set(marked.map((entry) => entry.documentPath)) };
}
