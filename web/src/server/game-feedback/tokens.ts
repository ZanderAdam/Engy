import { createHash, randomBytes } from 'node:crypto';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { getDb } from '../db/client';
import { gameTokens, projects, workspaces } from '../db/schema';

const TOKEN_PREFIX = 'engy_game_';

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function createGameToken(projectId: number, name: string) {
  const db = getDb();
  const project = db.select().from(projects).where(eq(projects.id, projectId)).get();
  if (!project) return null;
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
  const row = db
    .insert(gameTokens)
    .values({ projectId, name, tokenHash: hashToken(token) })
    .returning()
    .get();
  return { token, id: row.id, project: project.name };
}

export function listGameTokens(projectId: number) {
  return getDb()
    .select({
      id: gameTokens.id,
      name: gameTokens.name,
      createdAt: gameTokens.createdAt,
      lastUsedAt: gameTokens.lastUsedAt,
    })
    .from(gameTokens)
    .where(and(eq(gameTokens.projectId, projectId), isNull(gameTokens.revokedAt)))
    .orderBy(asc(gameTokens.id))
    .all();
}

export function revokeGameToken(id: number): boolean {
  const revoked = getDb()
    .update(gameTokens)
    .set({ revokedAt: new Date().toISOString() })
    .where(and(eq(gameTokens.id, id), isNull(gameTokens.revokedAt)))
    .run();
  return revoked.changes > 0;
}

export function authenticateGameToken(token: string | undefined) {
  if (!token) return null;
  const db = getDb();
  const found = db
    .select({ tokenId: gameTokens.id, project: projects, workspace: workspaces })
    .from(gameTokens)
    .innerJoin(projects, eq(gameTokens.projectId, projects.id))
    .innerJoin(workspaces, eq(projects.workspaceId, workspaces.id))
    .where(and(eq(gameTokens.tokenHash, hashToken(token)), isNull(gameTokens.revokedAt)))
    .get();
  if (!found) return null;
  db.update(gameTokens)
    .set({ lastUsedAt: new Date().toISOString() })
    .where(eq(gameTokens.id, found.tokenId))
    .run();
  return { project: found.project, workspace: found.workspace };
}

export type GameProject = NonNullable<ReturnType<typeof authenticateGameToken>>;
