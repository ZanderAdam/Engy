import { and, eq, inArray } from 'drizzle-orm';
import { getDb } from '../db/client';
import { prs, sessionPrs } from '../db/schema';

export interface PrRef {
  repoFullName: string;
  number: number;
}

export interface SessionPr extends PrRef {
  url: string;
  title: string | null;
  createdAt: string;
}

const GITHUB_PR_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\/?$/;

export function parseGithubPrUrl(url: string): PrRef | null {
  const match = GITHUB_PR_URL.exec(url.trim());
  if (!match) return null;
  const number = Number(match[2]);
  return isPrNumber(number) ? { repoFullName: match[1], number } : null;
}

export function isPrNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function githubPrUrl({ repoFullName, number }: PrRef): string {
  return `https://github.com/${repoFullName}/pull/${number}`;
}

/** Returns false when the session already had this PR. */
export function recordSessionPr(sessionKey: string, pr: PrRef): boolean {
  const inserted = getDb()
    .insert(sessionPrs)
    .values({ sessionKey, repoFullName: pr.repoFullName, number: pr.number })
    .onConflictDoNothing()
    .returning({ id: sessionPrs.id })
    .all();
  return inserted.length > 0;
}

export function listSessionPrs(sessionKeys: readonly string[]): Map<string, SessionPr[]> {
  const bySession = new Map<string, SessionPr[]>();
  if (sessionKeys.length === 0) return bySession;

  const rows = getDb()
    .select({
      id: sessionPrs.id,
      sessionKey: sessionPrs.sessionKey,
      repoFullName: sessionPrs.repoFullName,
      number: sessionPrs.number,
      createdAt: sessionPrs.createdAt,
      title: prs.title,
    })
    .from(sessionPrs)
    .leftJoin(
      prs,
      and(eq(prs.repoFullName, sessionPrs.repoFullName), eq(prs.number, sessionPrs.number)),
    )
    .where(inArray(sessionPrs.sessionKey, [...sessionKeys]))
    .orderBy(sessionPrs.createdAt, sessionPrs.id)
    .all();

  // `prs` has one row per local clone of a repo, so the join can repeat a session PR.
  const seen = new Set<number>();
  for (const { id, sessionKey, title, ...pr } of rows) {
    if (seen.has(id)) continue;
    seen.add(id);
    const list = bySession.get(sessionKey) ?? [];
    list.push({ ...pr, url: githubPrUrl(pr), title });
    bySession.set(sessionKey, list);
  }
  return bySession;
}
