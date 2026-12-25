import type { Server as HttpServer, IncomingMessage, ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { eq, and, desc, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import path from 'node:path';
import { getDb } from '../db/client';
import { isRequestAuthorized, isSessionRequestAuthorized } from '../lib/network-config';
import {
  tasks,
  taskDependencies,
  taskGroups,
  fleetingMemories,
  permanentMemories,
  workspaces,
  projects,
  agentSessions,
  questions,
  frontmatter,
} from '../db/schema';
import { validateDependencies, attachBlockedBy } from '../tasks/validation';
import { nextNumInMilestone } from '../tasks/task-group-numbering';
import { bulkUpdateTasks, bulkDeleteTasks } from '../tasks/bulk';
import { linkTaskSessions, listTaskSessions } from '../tasks/sessions';
import { terminalSessionKey } from '../ws/terminal-session-history';
import { getWorkspaceDir, resolveProjectDir, writeWorkspaceYaml } from '../engy-dir/init';
import { readTaskPlan } from '../plan/service';
import { broadcastTaskChange, broadcastQuestionChange, broadcastMemoryChange } from '../ws/broadcast';
import {
  type SearchResult,
  type SearchResultGroup,
  titleFromPath,
  extractTitle,
  buildFrontmatterWhereCondition,
  groupFrontmatterRows,
  collectionFromVirtualPath,
  searchTasksByQuery,
  filterTasksByStatus,
  resolveDisplayMeta,
} from '../search/frontmatter-filter';
import { taskStatusSchema } from '@/lib/task-status';
import { taskTitleSchema } from '@/lib/task-title';
import { writePermanentMemory, rewritePermanentMemory, writeSourceSnapshot } from '../lib/memory-files';
import {
  update as indexerUpdate,
  forceFullReindex,
  updateAndEmbed,
  triggerMemoryIndexOnWrite,
} from '../search/indexer';
import { autoLink } from '../search/auto-linker';
import { validateWorkspace as runValidateWorkspace } from '../search/validate';
import { getStore } from '../search/qmd-store';
import { clusterReviewCandidates } from '../search/candidate-clusters';
import { runQmdSearch, isReadme, type QmdSearchMode } from '../search/qmd-search';
import { applySubtypeAffinity } from '../search/subtype-affinity';
import { projectCompletionService } from '../services/project-completion';
import { getSupersededMemoryPaths } from '../search/memory-queries';
import { traceWorkspace } from '../search/trace';
import { getAppState } from '../trpc/context';
import { chooseRepoAdapter } from '../search/repo-adapter';
import { resolveWorktreeRoots } from '../trpc/routers/shared';
import { mcpResult, mcpError } from './result';
import { createGameToken } from '../game-feedback/tokens';
import { isSandboxedSession } from '../terminal-spawn-scope';
import { registerTerminalTools } from './terminal-tools';
import { registerModTools } from './mod-tools';
import { registerVoiceTools } from './voice-tools';
import { registerCommentTools } from './comment-tools';
import { registerDiffReviewTools } from './diff-review-tools';
import { registerWorktreeTools } from './worktree-tools';

// ── MCP Response Helpers ──────────────────────────────────────────
// Envelope helpers live in ./result (shared with register*Tools modules).

function omitKey<T extends Record<string, unknown>, K extends keyof T>(
  rows: T[],
  key: K,
): Omit<T, K>[] {
  return rows.map((row) => {
    const copy = { ...row };
    delete copy[key];
    return copy;
  });
}

function omitNullValues(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null));
}

interface MemoryGraphNode {
  id: string;
  kind: 'permanent' | 'fleeting';
  dbId: number;
  title: string;
  subtype: string | null;
  type: string | null;
  tags: string[];
  themes: string[];
  repo: string | null;
  createdAt: string;
}

interface MemoryGraphLink {
  source: string;
  target: string;
}

function truncateForTitle(content: string): string {
  return content.length > 60 ? `${content.slice(0, 60)}…` : content;
}

function buildMemoryGraph(workspaceId: number): {
  nodes: MemoryGraphNode[];
  links: MemoryGraphLink[];
} {
  const db = getDb();

  const permanents = db
    .select()
    .from(permanentMemories)
    .where(
      and(eq(permanentMemories.workspaceId, workspaceId), isNull(permanentMemories.supersededById)),
    )
    .all();

  const pending = db
    .select()
    .from(fleetingMemories)
    .where(
      and(
        eq(fleetingMemories.workspaceId, workspaceId),
        sql`${fleetingMemories.promoted} = 0`,
        isNull(fleetingMemories.dismissedAt),
      ),
    )
    .all();

  const nodes: MemoryGraphNode[] = [];
  const nodeIdByFilePath = new Map<string, string>();

  for (const m of permanents) {
    const id = `p:${m.id}`;
    nodes.push({
      id,
      kind: 'permanent',
      dbId: m.id,
      title: m.title,
      subtype: m.subtype,
      type: null,
      tags: (m.tags as string[]) ?? [],
      themes: (m.themes as string[]) ?? [],
      repo: m.repo,
      createdAt: m.createdAt,
    });
    if (m.filePath) nodeIdByFilePath.set(m.filePath, id);
  }

  for (const m of pending) {
    nodes.push({
      id: `f:${m.id}`,
      kind: 'fleeting',
      dbId: m.id,
      title: truncateForTitle(m.content),
      subtype: null,
      type: m.type,
      tags: (m.tags as string[]) ?? [],
      themes: [],
      repo: null,
      createdAt: m.createdAt,
    });
  }

  // Links come only from permanent memories' linkedMemories[] (workspace-relative filePaths).
  // Bidirectional pairs are stored on both sides, so dedupe by the sorted id pair.
  const seenPairs = new Set<string>();
  const links: MemoryGraphLink[] = [];
  for (const m of permanents) {
    const sourceId = `p:${m.id}`;
    for (const linkedPath of (m.linkedMemories as string[]) ?? []) {
      const targetId = nodeIdByFilePath.get(linkedPath);
      if (!targetId || targetId === sourceId) continue;
      const [a, b] = [sourceId, targetId].sort();
      const pairKey = `${a}|${b}`;
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);
      links.push({ source: a, target: b });
    }
  }

  return { nodes, links };
}

// ── Tool Input Schemas ────────────────────────────────────────────
// Hoisted to module scope so each zod schema (and its closures) is built
// once and shared across every McpServer instance, instead of rebuilt on
// every session. Per-session rebuilds were the source of a closure leak.

const getWorkspaceDetailsInput = {
  workspaceId: z.number().describe('Workspace ID'),
};

const listProjectsInput = {
  workspaceId: z.number().optional().describe('Filter by workspace ID'),
};

const getProjectDetailsInput = {
  projectId: z.number().describe('Project ID'),
};

const createGameTokenInput = {
  projectId: z.number().describe('Project that receives the feedback'),
  name: z.string().min(1).describe('Label in the project settings, for example the game and device'),
};

const createTaskInput = {
  projectId: z.number().optional().describe('Project ID'),
  milestoneRef: z.string().optional().describe('Milestone ref (e.g. "m1")'),
  taskGroupId: z.number().optional().describe('Task group ID'),
  title: taskTitleSchema.describe('Task title'),
  description: z.string().optional().describe('Task description'),
  status: taskStatusSchema.optional().describe('Initial status (default todo)'),
  type: z.enum(['ai', 'human']).default('human').describe('Task type'),
  importance: z
    .enum(['important', 'not_important'])
    .default('not_important')
    .describe('Importance level'),
  urgency: z.enum(['urgent', 'not_urgent']).default('not_urgent').describe('Urgency level'),
  needsPlan: z.boolean().default(true).describe('Whether task needs a plan before implementation'),
  blockedBy: z.array(z.number()).default([]).describe('IDs of tasks that block this task'),
  specId: z.string().optional().describe('Specification ID'),
};

const listTasksInput = {
  projectId: z.number().optional().describe('Filter by project ID'),
  milestoneRef: z.string().optional().describe('Filter by milestone ref (e.g. "m1")'),
  taskGroupId: z.number().optional().describe('Filter by task group ID'),
  status: taskStatusSchema.optional().describe('Filter by status'),
  compact: z
    .boolean()
    .default(true)
    .describe('Return only id, title, status and blockedBy (default true); false returns full rows'),
};

const taskIdInput = {
  id: z.number().describe('Task ID'),
};

const bulkUpdateTasksInput = {
  ids: z.array(z.number()).describe('IDs of tasks to update; unknown IDs are skipped'),
  status: taskStatusSchema.optional().describe('New status'),
  milestoneRef: z.string().nullable().optional().describe('New milestone ref (e.g. "m1")'),
  taskGroupId: z.number().nullable().optional().describe('New task group ID'),
};

const bulkDeleteTasksInput = {
  ids: z.array(z.number()).describe('IDs of tasks to delete; unknown IDs are skipped'),
};

const createTaskGroupInput = {
  projectId: z.number().optional().describe('Project ID'),
  milestoneRef: z
    .string()
    .optional()
    .describe('Milestone ref (e.g. "m1"); omit for a standalone group'),
  name: z.string().describe('Task group name'),
  repos: z.array(z.string()).optional().describe('Repository paths'),
};

const listTaskGroupsInput = {
  projectId: z.number().optional().describe('Filter by project ID'),
  milestoneRef: z
    .string()
    .nullable()
    .optional()
    .describe('Filter by milestone ref (e.g. "m1"); null matches standalone groups'),
};

const taskGroupIdInput = {
  id: z.number().describe('Task group ID'),
};

const updateTaskGroupInput = {
  id: z.number().describe('Task group ID'),
  name: z.string().optional().describe('New name'),
  status: z.enum(['planned', 'active', 'review', 'complete']).optional().describe('New status'),
  repos: z.array(z.string()).optional().describe('New repository paths'),
};

const createFleetingMemoryInput = {
  workspaceId: z.number().describe('Workspace ID'),
  content: z
    .string()
    .min(1)
    .describe(
      'Memory body. Structure it as: Core claim / What surprised / Connects to / Contradicts (or "nothing identified").',
    ),
  type: z
    .enum(['capture', 'question', 'blocker', 'idea', 'reference'])
    .default('capture')
    .describe('Memory type'),
  source: z.enum(['agent', 'user', 'system']).default('agent').describe('Memory source'),
  tags: z.array(z.string()).default([]).describe('Tags for organization'),
  sources: z
    .array(z.string())
    .optional()
    .describe('Paths under memory/sources/ or memory/references/ that triggered this note'),
};

const listMemoriesInput = {
  workspaceId: z.number().optional().describe('Filter by workspace ID'),
  compact: z.boolean().default(true).describe('Omit content field (default true)'),
  scope: z
    .enum(['fleeting', 'permanent', 'both'])
    .default('fleeting')
    .describe("Which memory store to query: 'fleeting' (default), 'permanent', or 'both'"),
  includeDismissed: z
    .boolean()
    .default(false)
    .describe('Include dismissed fleeting memories (excluded by default)'),
  includeSuperseded: z
    .boolean()
    .default(false)
    .describe('Include superseded permanent memories (excluded by default)'),
};

const dismissFleetingMemoryInput = {
  id: z.number().describe('Fleeting memory ID'),
};

const deleteFleetingMemoryInput = {
  id: z.number().describe('Fleeting memory ID'),
};

const createPermanentMemoryInput = {
  workspaceId: z.number().describe('Workspace ID'),
  subtype: z
    .enum(['decision', 'pattern', 'fact', 'convention', 'insight'])
    .describe('Memory subtype'),
  title: z.string().describe('Memory title'),
  content: z.string().describe('Memory body content (markdown)'),
  repo: z.string().optional().describe('Optional repo provenance (e.g. "api-server")'),
  confidence: z.number().min(0).max(1).optional().describe('Confidence score 0–1'),
  keywords: z.array(z.string()).optional().describe('Low-level retrieval terms'),
  themes: z.array(z.string()).optional().describe('High-level conceptual themes'),
  tags: z.array(z.string()).optional().describe('Organizational tags'),
  scenarioIds: z.array(z.string()).optional().describe('FR/scenario ID anchors'),
  sources: z
    .array(z.string())
    .optional()
    .describe('Paths to memory/sources/ or memory/references/ records that triggered this note'),
  linkedMemories: z
    .array(z.string())
    .optional()
    .describe('Paths to related permanent memory files (memory/{subtype}/...)'),
};

const updatePermanentMemoryInput = {
  id: z.number().describe('Permanent memory ID'),
  subtype: z
    .enum(['decision', 'pattern', 'fact', 'convention', 'insight'])
    .optional()
    .describe('New memory subtype'),
  title: z.string().optional().describe('New title'),
  content: z.string().optional().describe('New body content (markdown)'),
  repo: z.string().nullable().optional().describe('New repo provenance'),
  confidence: z.number().min(0).max(1).nullable().optional().describe('New confidence score'),
  keywords: z.array(z.string()).optional().describe('New keywords'),
  themes: z.array(z.string()).optional().describe('New themes'),
  tags: z.array(z.string()).optional().describe('New tags'),
  scenarioIds: z.array(z.string()).optional().describe('New scenario ID anchors'),
  sources: z.array(z.string()).optional().describe('New source paths'),
  linkedMemories: z.array(z.string()).optional().describe('New linked memory paths'),
  supersededById: z.number().nullable().optional().describe('ID of the memory that supersedes this one'),
};

const promoteMemoryInput = {
  fleetingMemoryId: z.number().describe('Fleeting memory ID to promote'),
  subtype: z
    .enum(['decision', 'pattern', 'fact', 'convention', 'insight'])
    .describe('Permanent memory subtype'),
  title: z.string().describe('Title for the permanent memory'),
  content: z.string().optional().describe('Override content (defaults to fleeting content)'),
  repo: z.string().optional().describe('Optional repo provenance'),
  confidence: z.number().min(0).max(1).optional().describe('Confidence score 0–1'),
  keywords: z.array(z.string()).optional().describe('Low-level retrieval terms'),
  themes: z.array(z.string()).optional().describe('High-level conceptual themes'),
  tags: z.array(z.string()).optional().describe('Organizational tags'),
  scenarioIds: z.array(z.string()).optional().describe('FR/scenario ID anchors'),
  sources: z.array(z.string()).optional().describe('Source paths'),
  linkedMemories: z.array(z.string()).optional().describe('Linked memory paths'),
};

const listReviewClustersInput = {
  workspaceId: z.number().describe('Workspace ID'),
};

const getMemoryGraphInput = {
  workspaceId: z.number().describe('Workspace ID'),
};

const writeSourceSnapshotInput = {
  workspaceId: z.number().describe('Workspace ID'),
  title: z.string().describe('Title for the source snapshot'),
  content: z.string().describe('Full text content of the source'),
  url: z.string().optional().describe('Source URL'),
  origin: z.string().optional().describe('Origin identifier (e.g. domain or tool name)'),
  sourceType: z.string().describe('Source type (e.g. "web", "file", "paste")'),
  ingestedAt: z.string().optional().describe('ISO timestamp of ingestion (defaults to now)'),
};

// ── McpServer Factory ─────────────────────────────────────────────

export function getMcpServer(callerTerminalSessionId?: string): McpServer {
  const mcp = new McpServer(
    { name: 'engy', version: '0.1.0' },
    { capabilities: { tools: {} } },
  );

  registerWorkspaceTools(mcp);
  registerGameTools(mcp, callerTerminalSessionId);
  registerTaskTools(mcp, callerTerminalSessionId);
  registerTaskGroupTools(mcp);
  registerMemoryTools(mcp);
  registerQuestionTools(mcp, callerTerminalSessionId);
  registerIndexTools(mcp);
  registerSearchTools(mcp);
  registerTerminalTools(mcp, callerTerminalSessionId);
  registerVoiceTools(mcp, callerTerminalSessionId);
  registerCommentTools(mcp);
  registerDiffReviewTools(mcp, callerTerminalSessionId);
  registerWorktreeTools(mcp);
  registerModTools(mcp, callerTerminalSessionId);

  return mcp;
}

// ── HTTP Mount ─────────────────────────────────────────────────────

export const activeSessions = new Map<string, StreamableHTTPServerTransport>();

// Last request time per session id, consulted by the idle reaper below.
const lastActivity = new Map<string, number>();

export function touchSession(sessionId: string): void {
  lastActivity.set(sessionId, Date.now());
}

export function isMcpPath(pathname: string): boolean {
  return pathname === '/mcp' || pathname.startsWith('/mcp/');
}

/**
 * Extract the terminal session token from an `/mcp/<token>` path. Plain `/mcp`
 * and the empty-token `/mcp/` both resolve to undefined (anonymous caller).
 * Throws URIError on invalid percent-encoding — callers must map that to 400.
 */
export function parseMcpSessionToken(pathname: string): string | undefined {
  if (pathname === '/mcp') return undefined;
  return decodeURIComponent(pathname.slice('/mcp/'.length)) || undefined;
}

/**
 * Validate a parsed path token against the live terminal session map.
 * Returns the token only when it corresponds to a known live session.
 * An unrecognised token is silently demoted to anonymous (undefined) —
 * a benign misconfiguration should not be a hard failure, but an unverified
 * token must never grant identified-caller privileges.
 */
export function resolveCallerTerminalSessionId(
  token: string | undefined,
  terminalSessionMeta: Map<string, unknown>,
): string | undefined {
  if (token === undefined) return undefined;
  return terminalSessionMeta.has(token) ? token : undefined;
}

export function attachMCP(server: HttpServer): void {
  startSessionReaper();

  server.on('request', (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://localhost');

    // Agents registered by Engy get a per-session endpoint `/mcp/<terminalSessionId>`
    // so the server can attribute their tool calls to a specific terminal (and thus
    // agent type). Plain `/mcp` stays anonymous — hand-configured agents, the daemon.
    // The path token is the ONLY identity channel that every MCP client honors,
    // because a client always POSTs to the endpoint URL it was configured with.
    if (!isMcpPath(url.pathname)) return;

    let rawToken: string | undefined;
    try {
      rawToken = parseMcpSessionToken(url.pathname);
    } catch {
      res.writeHead(400).end(JSON.stringify({ error: 'Invalid percent-encoding in MCP path' }));
      return;
    }

    // MCP tools mutate project state and can dispatch prompts into live agents.
    const authorized =
      rawToken === undefined
        ? isRequestAuthorized(req)
        : isSessionRequestAuthorized(req, rawToken, (id) =>
            getAppState().terminalSessionMeta.has(id),
          );
    if (!authorized) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }

    // M3: Validate the path token against live terminal sessions before trusting
    // it as the caller's identity. An unknown token is demoted to anonymous so
    // a forged or stale session id cannot impersonate a real agent.
    const callerTerminalSessionId = resolveCallerTerminalSessionId(
      rawToken,
      getAppState().terminalSessionMeta,
    );

    const sessionId = req.headers['mcp-session-id'] as string | undefined;

    if (req.method === 'POST') {
      if (!sessionId) {
        handleNewSession(req, res, callerTerminalSessionId);
        return;
      }
      const transport = activeSessions.get(sessionId);
      if (!transport) {
        rejectUnknownSession(res);
        return;
      }
      touchSession(sessionId);
      transport.handleRequest(req, res);
    } else if (req.method === 'GET' || req.method === 'DELETE') {
      if (!sessionId) {
        res.writeHead(400).end(JSON.stringify({ error: 'Missing mcp-session-id header' }));
        return;
      }
      const transport = activeSessions.get(sessionId);
      if (!transport) {
        rejectUnknownSession(res);
        return;
      }
      if (req.method === 'DELETE') {
        activeSessions.delete(sessionId);
        lastActivity.delete(sessionId);
        transport.close();
        res.writeHead(200).end();
      } else {
        touchSession(sessionId);
        transport.handleRequest(req, res);
      }
    } else {
      res.writeHead(405).end('Method Not Allowed');
    }
  });
}

// MCP spec: 404 tells the client to start a new session. The SDK's 400 for an
// uninitialized transport leaves Codex's call pending until its tool timeout.
function rejectUnknownSession(res: ServerResponse): void {
  res.writeHead(404).end(JSON.stringify({ error: 'Session not found' }));
}

// ── Idle Session Reaper ─────────────────────────────────────────────
// MCP clients (Claude Code CLI, the reconnecting daemon) routinely drop the
// connection without a DELETE, and in SDK 1.27 transport `onclose` is coupled
// to TCP keepalive rather than true session end (upstream issue #1852), so it
// fires unpredictably. Without a reaper, every agent run would leak a full
// McpServer + zod graph forever. This is the authoritative cleanup path.

const SESSION_IDLE_TTL_MS = 30 * 60_000;
const SESSION_SWEEP_MS = 5 * 60_000;
const REAPER_KEY = '__engy_mcp_session_reaper__' as const;

export function evictIdleSessions(now: number = Date.now()): void {
  for (const [sessionId, transport] of activeSessions) {
    const last = lastActivity.get(sessionId) ?? now;
    if (now - last <= SESSION_IDLE_TTL_MS) continue;

    const idleMin = Math.round((now - last) / 60_000);
    console.log(`[mcp] evicting idle session ${sessionId} (idle ${idleMin}m)`);
    transport.close();
    activeSessions.delete(sessionId);
    lastActivity.delete(sessionId);
  }
}

// Started once from attachMCP; guarded on globalThis so Next.js HMR re-imports
// don't register a second interval (same pattern as the AppState singleton).
function startSessionReaper(): void {
  const g = globalThis as Record<string, unknown>;
  if (g[REAPER_KEY]) return;
  const timer = setInterval(() => evictIdleSessions(), SESSION_SWEEP_MS);
  timer.unref();
  g[REAPER_KEY] = timer;
}

async function handleNewSession(
  req: IncomingMessage,
  res: ServerResponse,
  callerTerminalSessionId?: string,
): Promise<void> {
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
    onsessioninitialized: (sessionId) => {
      activeSessions.set(sessionId, transport);
      touchSession(sessionId);
    },
  });

  transport.onclose = () => {
    if (transport.sessionId) {
      activeSessions.delete(transport.sessionId);
      lastActivity.delete(transport.sessionId);
    }
  };

  // The McpServer is created per connection, so the caller's terminal identity
  // (from the path token) can be closed over — every tool call on this session
  // knows who's calling without relying on non-standard headers/query params.
  const mcp = getMcpServer(callerTerminalSessionId);
  await mcp.connect(transport);
  await transport.handleRequest(req, res);
}

// ── Path Helpers ────────────────────────────────────────────────────

type WorkspaceRow = { slug: string; docsDir: string | null };

function resolveWorkspacePaths(ws: WorkspaceRow) {
  const workspaceDir = getWorkspaceDir(ws);
  return {
    workspaceDir,
    specsDir: path.join(workspaceDir, 'projects'),
    docsDir: path.join(workspaceDir, 'docs'),
    memoryDir: path.join(workspaceDir, 'memory'),
    systemDir: path.join(workspaceDir, 'system'),
  };
}

function resolveSpecPath(ws: WorkspaceRow, specId: string): string {
  const { specsDir } = resolveWorkspacePaths(ws);
  return path.join(specsDir, specId);
}

function attachSpecPaths<T extends { projectId: number | null; specId: string | null }>(
  rows: T[],
): (T & { specPath: string | null })[] {
  const projectIds = [...new Set(rows.map((r) => r.projectId).filter((id): id is number => id != null))];
  if (projectIds.length === 0) return rows.map((r) => ({ ...r, specPath: null }));

  const db = getDb();
  const wsCache = new Map<number, WorkspaceRow>();
  const projectWsMap = new Map<number, WorkspaceRow>();

  const projectRows = projectIds
    .map((id) => db.select().from(projects).where(eq(projects.id, id)).get())
    .filter((p): p is NonNullable<typeof p> => p != null);
  for (const p of projectRows) {
    if (!wsCache.has(p.workspaceId)) {
      const ws = db.select().from(workspaces).where(eq(workspaces.id, p.workspaceId)).get();
      if (ws) wsCache.set(p.workspaceId, ws);
    }
    const ws = wsCache.get(p.workspaceId);
    if (ws) projectWsMap.set(p.id, ws);
  }

  return rows.map((r) => {
    if (!r.specId || !r.projectId) return { ...r, specPath: null };
    const ws = projectWsMap.get(r.projectId);
    if (!ws) return { ...r, specPath: null };
    return { ...r, specPath: resolveSpecPath(ws, r.specId) };
  });
}

// ── Tool Registration ──────────────────────────────────────────────

function registerWorkspaceTools(mcp: McpServer): void {
  mcp.tool(
    'listWorkspaces',
    'List all workspaces with id, name, and slug for discovery',
    {},
    async () => {
      const db = getDb();
      const rows = db.select().from(workspaces).all();
      return mcpResult(rows.map((w) => ({ id: w.id, name: w.name, slug: w.slug })));
    },
  );

  mcp.tool(
    'getWorkspaceDetails',
    'Get workspace details with filesystem paths for direct file access',
    getWorkspaceDetailsInput,
    async ({ workspaceId }) => {
      const db = getDb();
      const ws = db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).get();
      if (!ws) return mcpError('Workspace not found');

      const projectRows = db.select().from(projects).where(eq(projects.workspaceId, workspaceId)).all();

      const wsPaths = resolveWorkspacePaths(ws);
      // L2: Absolute filesystem paths (workspaceDir, specsDir, docsDir, memoryDir,
      // systemDir, projectDir) are intentionally exposed — agents need them to
      // navigate and read workspace files. This is a localhost-only tool endpoint.
      return mcpResult({
        ...ws,
        paths: wsPaths,
        projects: projectRows.map((p) => ({
          ...p,
          projectDir: p.projectDir ? path.join(wsPaths.specsDir, p.projectDir) : null,
        })),
      });
    },
  );

  mcp.tool(
    'listProjects',
    'List projects (id, name, slug) optionally filtered by workspace',
    listProjectsInput,
    async ({ workspaceId }) => {
      const db = getDb();
      const rows = workspaceId
        ? db.select().from(projects).where(eq(projects.workspaceId, workspaceId)).all()
        : db.select().from(projects).all();
      return mcpResult(rows);
    },
  );

  mcp.tool(
    'getProjectDetails',
    'Get project details with workspace context and filesystem paths',
    getProjectDetailsInput,
    async ({ projectId }) => {
      const db = getDb();
      const project = db.select().from(projects).where(eq(projects.id, projectId)).get();
      if (!project) return mcpError('Project not found');

      const ws = db.select().from(workspaces).where(eq(workspaces.id, project.workspaceId)).get();
      if (!ws) return mcpError('Parent workspace not found');

      const wsPaths = resolveWorkspacePaths(ws);

      // Fetch execution data: sessions linked to this project's task groups
      const projectTasks = db.select().from(tasks).where(eq(tasks.projectId, projectId)).all();
      const taskGroupIds = [
        ...new Set(
          projectTasks.map((t) => t.taskGroupId).filter((id): id is number => id != null),
        ),
      ];

      const projectTaskIds = projectTasks.map((t) => t.id);

      const groupSessions =
        taskGroupIds.length > 0
          ? db
              .select()
              .from(agentSessions)
              .where(inArray(agentSessions.taskGroupId, taskGroupIds))
              .orderBy(desc(agentSessions.createdAt))
              .all()
          : [];

      const taskSessions =
        projectTaskIds.length > 0
          ? db
              .select()
              .from(agentSessions)
              .where(
                and(
                  inArray(agentSessions.taskId, projectTaskIds),
                  eq(agentSessions.executionMode, 'task'),
                ),
              )
              .orderBy(desc(agentSessions.createdAt))
              .all()
          : [];

      const sessions = [...groupSessions, ...taskSessions];

      // Build per-taskGroup execution summary (latest session wins)
      const taskGroupExecution: Record<
        number,
        {
          status: string;
          sessionId: string;
          worktreePath: string | null;
          currentTaskId: number | null;
          currentTaskTitle: string | null;
        }
      > = {};

      for (const tgId of taskGroupIds) {
        const latestSession = sessions.find((s) => s.taskGroupId === tgId);
        if (!latestSession) continue;

        // Find the current task: the one with a subStatus set in this group
        const currentTask = projectTasks.find(
          (t) => t.taskGroupId === tgId && t.subStatus != null,
        );

        taskGroupExecution[tgId] = {
          status: latestSession.status,
          sessionId: latestSession.sessionId,
          worktreePath: latestSession.worktreePath,
          currentTaskId: currentTask?.id ?? null,
          currentTaskTitle: currentTask?.title ?? null,
        };
      }

      const activeExecutionSessions = sessions
        .filter((s) => s.status === 'active')
        .map((s) => ({
          sessionId: s.sessionId,
          status: s.status,
          worktreePath: s.worktreePath,
          taskId: s.taskId,
          taskGroupId: s.taskGroupId,
        }));

      // L2: Absolute filesystem paths (workspaceDir, projectDir, worktree paths)
      // are intentionally exposed — agents need real paths to cd into repos and
      // read spec/plan files. This is a localhost-only tool endpoint.
      return mcpResult({
        ...project,
        workspace: { id: ws.id, name: ws.name, slug: ws.slug },
        paths: {
          ...wsPaths,
          projectDir: project.projectDir
            ? path.join(wsPaths.specsDir, project.projectDir)
            : null,
          specDir: project.slug
            ? path.join(wsPaths.specsDir, project.slug)
            : null,
        },
        execution: {
          taskGroups: taskGroupExecution,
          activeSessions: activeExecutionSessions,
        },
      });
    },
  );

  mcp.tool(
    'startProjectCompletion',
    'Begin project completion flow — sets status to `completing` and returns ranked candidate fleeting memories for distillation review.',
    {
      projectId: z.number().describe('Project ID'),
    },
    async ({ projectId }) => {
      try {
        return mcpResult(projectCompletionService.startCompletion(projectId));
      } catch (err) {
        return mcpError((err as Error).message);
      }
    },
  );

  mcp.tool(
    'archiveProject',
    'Archive a project — marks status `archived` and removes associated agent sessions. Plan, tasks, and promoted memories are preserved.',
    {
      projectId: z.number().describe('Project ID'),
    },
    async ({ projectId }) => {
      try {
        return mcpResult(projectCompletionService.archive(projectId));
      } catch (err) {
        return mcpError((err as Error).message);
      }
    },
  );

  mcp.tool(
    'setWorkspaceEarsBdd',
    'Enable or disable EARS-BDD mode for a workspace — controls whether the EARS → BDD requirements flow is injected into the agent system prompt.',
    {
      workspaceId: z.number().describe('Workspace ID'),
      enabled: z.boolean().describe('Whether to enable EARS-BDD mode'),
    },
    async ({ workspaceId, enabled }) => {
      const db = getDb();
      const ws = db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).get();
      if (!ws) return mcpError('Workspace not found');

      const updated = db
        .update(workspaces)
        .set({ earsBdd: enabled, updatedAt: new Date().toISOString() })
        .where(eq(workspaces.id, workspaceId))
        .returning()
        .get();

      // Keep workspace.yaml in sync with the DB, mirroring the tRPC update path.
      const dir = getWorkspaceDir(updated);
      writeWorkspaceYaml(dir, updated.name, updated.slug, updated.repos ?? [], updated.docsDir, {
        planSkill: updated.planSkill,
        implementSkill: updated.implementSkill,
        earsBdd: updated.earsBdd ?? false,
      });

      return mcpResult({ id: updated.id, slug: updated.slug, earsBdd: updated.earsBdd });
    },
  );
}

function registerGameTools(mcp: McpServer, callerTerminalSessionId?: string): void {
  mcp.tool(
    'createGameToken',
    'Create a game token that can only send game feedback to one project. The token is returned once and cannot be read again.',
    createGameTokenInput,
    async ({ projectId, name }) => {
      const callerMeta = callerTerminalSessionId
        ? getAppState().terminalSessionMeta.get(callerTerminalSessionId)
        : undefined;
      if (callerMeta && isSandboxedSession(callerMeta)) {
        return mcpError(
          'This terminal runs in a sandbox and cannot create game tokens. Run the publish command from a terminal on the host.',
        );
      }
      const created = createGameToken(projectId, name);
      return created ? mcpResult(created) : mcpError('Project not found');
    },
  );
}

function registerTaskTools(mcp: McpServer, callerTerminalSessionId?: string): void {
  mcp.tool(
    'createTask',
    'Create a new task',
    createTaskInput,
    async ({ blockedBy: rawBlockedBy, ...values }) => {
      let dedupedBlockedBy: number[];
      try {
        dedupedBlockedBy = validateDependencies(null, rawBlockedBy);
      } catch (err) {
        return mcpError((err as Error).message);
      }

      const db = getDb();
      const task = db.transaction((tx) => {
        const t = tx.insert(tasks).values(values).returning().get();
        for (const blockerId of dedupedBlockedBy) {
          tx.insert(taskDependencies).values({ taskId: t.id, blockerTaskId: blockerId }).run();
        }
        return t;
      });

      broadcastTaskChange('created', task.id, task.projectId ?? undefined);
      return mcpResult({ id: task.id });
    },
  );

  mcp.tool(
    'updateTask',
    'Update an existing task. Optionally pass memories[] to capture learnings from the task implementation as fleeting memories scoped to the task\'s workspace.',
    {
      id: z.number().describe('Task ID'),
      title: taskTitleSchema.optional().describe('New title'),
      description: z.string().optional().describe('New description'),
      status: taskStatusSchema.optional().describe('New status'),
      type: z.enum(['ai', 'human']).optional().describe('New type'),
      importance: z.enum(['important', 'not_important']).optional().describe('New importance'),
      urgency: z.enum(['urgent', 'not_urgent']).optional().describe('New urgency'),
      needsPlan: z.boolean().optional().describe('Whether task needs a plan before implementation'),
      blockedBy: z.array(z.number()).optional().describe('IDs of tasks that block this task'),
      milestoneRef: z.string().nullable().optional().describe('New milestone ref (e.g. "m1")'),
      taskGroupId: z.number().nullable().optional().describe('New task group ID'),
      projectId: z.number().nullable().optional().describe('New project ID'),
      specId: z.string().nullable().optional().describe('New specification ID'),
      memories: z
        .array(
          z.object({
            content: z.string().describe('Memory content'),
            type: z
              .enum(['capture', 'question', 'blocker', 'idea', 'reference'])
              .optional()
              .describe('Memory type (default: capture)'),
          }),
        )
        .optional()
        .describe('Learnings captured during task implementation — stored as fleeting memories on the workspace'),
    },
    async ({ id, blockedBy, memories, ...updates }) => {
      const db = getDb();

      let dedupedBlockedBy: number[] | undefined;
      if (blockedBy !== undefined) {
        try {
          dedupedBlockedBy = validateDependencies(id, blockedBy);
        } catch (err) {
          return mcpError((err as Error).message);
        }
      }

      const result = db.transaction((tx) => {
        if (dedupedBlockedBy !== undefined) {
          tx.delete(taskDependencies).where(eq(taskDependencies.taskId, id)).run();
          for (const blockerId of dedupedBlockedBy) {
            tx.insert(taskDependencies).values({ taskId: id, blockerTaskId: blockerId }).run();
          }
        }

        const updated = tx
          .update(tasks)
          .set({ ...updates, updatedAt: new Date().toISOString() })
          .where(eq(tasks.id, id))
          .returning()
          .get();

        if (!updated) return null;

        if (memories && memories.length > 0 && updated.projectId != null) {
          const project = tx
            .select()
            .from(projects)
            .where(eq(projects.id, updated.projectId))
            .get();
          if (project) {
            for (const mem of memories) {
              if (mem.content.length === 0) continue;
              tx
                .insert(fleetingMemories)
                .values({
                  workspaceId: project.workspaceId,
                  content: mem.content,
                  type: mem.type ?? 'capture',
                  source: 'agent',
                  tags: [],
                })
                .run();
            }
          }
        }

        return updated;
      });
      if (!result) return mcpError('Task not found');

      if (callerTerminalSessionId) {
        const callerMeta = getAppState().terminalSessionMeta.get(callerTerminalSessionId);
        linkTaskSessions([id], {
          sessionKey: terminalSessionKey(callerTerminalSessionId, callerMeta),
          kind: 'terminal',
          source: 'mcp',
        });
      }
      broadcastTaskChange('updated', id, result.projectId ?? undefined);
      return mcpResult({ success: true });
    },
  );

  mcp.tool(
    'listTasks',
    'List tasks with combined filters (AND logic). Compact mode (default) returns only id, title, status and blockedBy; use getTask for full details.',
    listTasksInput,
    async ({ projectId, milestoneRef, taskGroupId, status, compact }) => {
      const db = getDb();

      const conditions: SQL[] = [];
      if (projectId !== undefined) conditions.push(eq(tasks.projectId, projectId));
      if (milestoneRef !== undefined) conditions.push(eq(tasks.milestoneRef, milestoneRef));
      if (taskGroupId !== undefined) conditions.push(eq(tasks.taskGroupId, taskGroupId));
      if (status !== undefined) conditions.push(eq(tasks.status, status));

      const rows = conditions.length > 0
        ? db.select().from(tasks).where(and(...conditions)).all()
        : db.select().from(tasks).all();

      const withBlockers = attachBlockedBy(rows);
      if (compact !== false) {
        return mcpResult(
          withBlockers.map(({ id, title, status, blockedBy }) => ({ id, title, status, blockedBy })),
        );
      }
      return mcpResult(attachSpecPaths(withBlockers));
    },
  );

  mcp.tool(
    'getTask',
    'Get full task details by ID, including planContent. Fields with a null value are omitted.',
    taskIdInput,
    async ({ id }) => {
      const db = getDb();
      const task = db.select().from(tasks).where(eq(tasks.id, id)).get();
      if (!task) return mcpError('Task not found');

      const enriched = attachSpecPaths(attachBlockedBy([task]))[0];

      let planContent: string | null = null;
      if (task.projectId) {
        const project = db.select().from(projects).where(eq(projects.id, task.projectId)).get();
        if (project) {
          const ws = db
            .select()
            .from(workspaces)
            .where(eq(workspaces.id, project.workspaceId))
            .get();
          if (ws) {
            planContent = readTaskPlan(resolveProjectDir(ws, project), ws.slug, id);
          }
        }
      }

      const details = omitNullValues({ ...enriched, planContent });
      delete details.sessionId;
      return mcpResult(details);
    },
  );

  mcp.tool(
    'listTaskSessions',
    'List every session linked to a task, newest first: live, parked and ended agent terminals, and background executions, each with the GitHub PRs it created. A session links to a task when it was opened for the task or called updateTask on it.',
    taskIdInput,
    async ({ id }) => mcpResult(listTaskSessions(getAppState(), id)),
  );

  mcp.tool(
    'deleteTask',
    'Delete a task by ID',
    taskIdInput,
    async ({ id }) => {
      const db = getDb();
      const deleted = db.delete(tasks).where(eq(tasks.id, id)).returning().get();
      if (!deleted) return mcpError('Task not found');
      broadcastTaskChange('deleted', id, deleted.projectId ?? undefined);
      return mcpResult({ success: true });
    },
  );

  mcp.tool(
    'bulkUpdateTasks',
    'Set the same status, milestone ref, or task group on many tasks in one call. Returns the count of updated tasks.',
    bulkUpdateTasksInput,
    async ({ ids, ...updates }) => mcpResult(bulkUpdateTasks(ids, updates)),
  );

  mcp.tool(
    'bulkDeleteTasks',
    'Delete many tasks in one call. Returns the count of deleted tasks.',
    bulkDeleteTasksInput,
    async ({ ids }) => mcpResult(bulkDeleteTasks(ids)),
  );
}

function registerTaskGroupTools(mcp: McpServer): void {
  mcp.tool(
    'createTaskGroup',
    'Create a new task group, optionally within a milestone. Returns the new group ID.',
    createTaskGroupInput,
    async ({ projectId, milestoneRef, name, repos }) => {
      const db = getDb();
      const group = db.transaction((tx) => {
        const numInMilestone = nextNumInMilestone(tx, projectId, milestoneRef);
        return tx
          .insert(taskGroups)
          .values({ projectId, milestoneRef, name, repos, numInMilestone })
          .returning()
          .get();
      });
      return mcpResult({ id: group.id });
    },
  );

  mcp.tool(
    'listTaskGroups',
    'List task groups with combined filters (AND logic)',
    listTaskGroupsInput,
    async ({ projectId, milestoneRef }) => {
      const db = getDb();
      const conditions: SQL[] = [];
      if (projectId !== undefined) conditions.push(eq(taskGroups.projectId, projectId));
      if (milestoneRef !== undefined) {
        conditions.push(
          milestoneRef === null
            ? isNull(taskGroups.milestoneRef)
            : eq(taskGroups.milestoneRef, milestoneRef),
        );
      }

      const rows = conditions.length > 0
        ? db.select().from(taskGroups).where(and(...conditions)).all()
        : db.select().from(taskGroups).all();
      return mcpResult(rows);
    },
  );

  mcp.tool(
    'getTaskGroup',
    'Get a task group by ID',
    taskGroupIdInput,
    async ({ id }) => {
      const db = getDb();
      const group = db.select().from(taskGroups).where(eq(taskGroups.id, id)).get();
      if (!group) return mcpError('Task group not found');
      return mcpResult(group);
    },
  );

  mcp.tool(
    'updateTaskGroup',
    'Update an existing task group',
    updateTaskGroupInput,
    async ({ id, ...updates }) => {
      const db = getDb();
      const result = db
        .update(taskGroups)
        .set({ ...updates, updatedAt: new Date().toISOString() })
        .where(eq(taskGroups.id, id))
        .returning()
        .get();
      if (!result) return mcpError('Task group not found');
      return mcpResult({ success: true });
    },
  );

  mcp.tool(
    'deleteTaskGroup',
    'Delete a task group by ID',
    taskGroupIdInput,
    async ({ id }) => {
      const db = getDb();
      const deleted = db.delete(taskGroups).where(eq(taskGroups.id, id)).returning().get();
      if (!deleted) return mcpError('Task group not found');
      return mcpResult({ success: true });
    },
  );
}

function registerMemoryTools(mcp: McpServer): void {
  mcp.tool(
    'createFleetingMemory',
    'Capture a durable, non-obvious learning the repo itself will not record — a decision made in conversation and its rationale, a gotcha found the hard way, a rejected approach and why, or a convention not enforced by code. Skip anything already in the diff or commit message. One claim per note — capture liberally; dedup happens later. Drafts are promoted later via the review-memories flow. Pass sources[] with paths under memory/sources/ or memory/references/ that triggered this note.',
    createFleetingMemoryInput,
    async ({ sources, ...rest }) => {
      const db = getDb();
      const memory = db
        .insert(fleetingMemories)
        .values({ ...rest, sources: sources ?? [] })
        .returning()
        .get();
      return mcpResult(memory);
    },
  );

  mcp.tool(
    'dismissFleetingMemory',
    'Dismiss a fleeting memory from the review queue without deleting it (suppress-and-preserve tombstone). Cannot dismiss a memory that has already been promoted.',
    dismissFleetingMemoryInput,
    async ({ id }) => {
      const db = getDb();
      const existing = db.select().from(fleetingMemories).where(eq(fleetingMemories.id, id)).get();
      if (!existing) return mcpError('Fleeting memory not found');
      if (existing.promoted) return mcpError('Cannot dismiss a memory that has already been promoted');

      const updated = db
        .update(fleetingMemories)
        .set({ dismissedAt: new Date().toISOString() })
        .where(eq(fleetingMemories.id, id))
        .returning()
        .get()!;

      broadcastMemoryChange('dismissed', existing.workspaceId, id);

      return mcpResult(updated);
    },
  );

  mcp.tool(
    'deleteFleetingMemory',
    'Permanently delete a fleeting memory. Not allowed for memories that have already been promoted — those are the audit trail.',
    deleteFleetingMemoryInput,
    async ({ id }) => {
      const db = getDb();
      const existing = db.select().from(fleetingMemories).where(eq(fleetingMemories.id, id)).get();
      if (!existing) return mcpError('Fleeting memory not found');
      if (existing.promoted) return mcpError('Cannot delete a memory that has already been promoted');

      db.delete(fleetingMemories).where(eq(fleetingMemories.id, id)).run();

      broadcastMemoryChange('deleted', existing.workspaceId, id);

      return mcpResult({ success: true });
    },
  );

  mcp.tool(
    'listMemories',
    'List memories for a workspace. Compact mode (default) omits content. Use scope to include permanent memories. Dismissed fleeting memories are excluded unless includeDismissed is set; superseded permanent memories are excluded unless includeSuperseded is set.',
    listMemoriesInput,
    async ({ workspaceId, compact, scope, includeDismissed, includeSuperseded }) => {
      const db = getDb();
      const result: Record<string, unknown> = {};

      if (scope === 'fleeting' || scope === 'both') {
        const conditions = [];
        if (workspaceId !== undefined) conditions.push(eq(fleetingMemories.workspaceId, workspaceId));
        if (!includeDismissed) conditions.push(isNull(fleetingMemories.dismissedAt));
        const rows =
          conditions.length > 0
            ? db.select().from(fleetingMemories).where(and(...conditions)).all()
            : db.select().from(fleetingMemories).all();
        result.fleeting = compact !== false ? omitKey(rows, 'content') : rows;
      }

      if (scope === 'permanent' || scope === 'both') {
        const conditions = [];
        if (workspaceId !== undefined) conditions.push(eq(permanentMemories.workspaceId, workspaceId));
        if (!includeSuperseded) conditions.push(isNull(permanentMemories.supersededById));
        const rows =
          conditions.length > 0
            ? db.select().from(permanentMemories).where(and(...conditions)).all()
            : db.select().from(permanentMemories).all();
        result.permanent = compact !== false ? omitKey(rows, 'content') : rows;
      }

      // Back-compat: fleeting-only scope returns a flat array (same as before)
      if (scope === 'fleeting') {
        return mcpResult(result.fleeting);
      }
      return mcpResult(result);
    },
  );

  mcp.tool(
    'createPermanentMemory',
    'Create a permanent memory with full metadata — writes a DB row and a markdown file in the workspace memory directory',
    createPermanentMemoryInput,
    async ({ workspaceId, subtype, title, content, ...metadata }) => {
      const db = getDb();
      const ws = db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).get();
      if (!ws) return mcpError('Workspace not found');

      const workspaceDir = getWorkspaceDir(ws);

      // Insert DB row first so a file-write failure can be compensated by
      // deleting the row (workspace.create reference pattern).
      const memory = db
        .insert(permanentMemories)
        .values({
          workspaceId,
          subtype,
          title,
          content,
          repo: metadata.repo,
          confidence: metadata.confidence,
          keywords: metadata.keywords ?? [],
          themes: metadata.themes ?? [],
          tags: metadata.tags ?? [],
          scenarioIds: metadata.scenarioIds ?? [],
          sources: metadata.sources ?? [],
          linkedMemories: metadata.linkedMemories ?? [],
          filePath: null,
        })
        .returning()
        .get();

      let filePath: string;
      try {
        filePath = await writePermanentMemory(
          workspaceDir,
          { subtype, title, ...metadata },
          content,
          'create',
        );
      } catch (err) {
        db.delete(permanentMemories).where(eq(permanentMemories.id, memory.id)).run();
        return mcpError(`Failed to write memory file: ${(err as Error).message}`);
      }

      const updated = db
        .update(permanentMemories)
        .set({ filePath })
        .where(eq(permanentMemories.id, memory.id))
        .returning()
        .get()!;

      broadcastMemoryChange('created', workspaceId, updated.id);

      autoLink(updated.id, ws.slug).catch((err) =>
        console.error('[autoLink] createPermanentMemory failed:', err),
      );

      triggerMemoryIndexOnWrite(ws.slug);

      return mcpResult({ id: updated.id, filePath });
    },
  );

  mcp.tool(
    'updatePermanentMemory',
    'Update a permanent memory by ID — syncs both the DB record and the markdown file',
    updatePermanentMemoryInput,
    async ({ id, ...updates }) => {
      const db = getDb();
      const existing = db
        .select()
        .from(permanentMemories)
        .where(eq(permanentMemories.id, id))
        .get();
      if (!existing) return mcpError('Permanent memory not found');

      const ws = db.select().from(workspaces).where(eq(workspaces.id, existing.workspaceId)).get();
      if (!ws) return mcpError('Workspace not found');

      const workspaceDir = getWorkspaceDir(ws);

      if (!existing.filePath) {
        return mcpError('Memory has no file path — cannot update in place');
      }

      const resolvedTitle = updates.title ?? existing.title;
      const resolvedContent = updates.content ?? existing.content;
      const resolvedSubtype = updates.subtype ?? existing.subtype;

      // Resolve supersededBy path for frontmatter. Use the explicitly-passed
      // supersededById when present; otherwise carry the existing value so an
      // unrelated edit (e.g. retitle) does not strip supersededBy from the file.
      const effectiveSupersededById =
        'supersededById' in updates ? updates.supersededById : existing.supersededById;
      let supersededByPath: string | undefined;
      if (effectiveSupersededById != null) {
        const superseder = db
          .select({ filePath: permanentMemories.filePath })
          .from(permanentMemories)
          .where(eq(permanentMemories.id, effectiveSupersededById))
          .get();
        supersededByPath = superseder?.filePath ?? undefined;
      }

      const resolvedRepo = 'repo' in updates ? updates.repo : existing.repo;
      const resolvedConfidence = 'confidence' in updates ? updates.confidence : existing.confidence;

      const fm = {
        subtype: resolvedSubtype,
        title: resolvedTitle,
        keywords: (updates.keywords ?? existing.keywords ?? []) as string[],
        themes: (updates.themes ?? existing.themes ?? []) as string[],
        tags: (updates.tags ?? existing.tags ?? []) as string[],
        scenarioIds: (updates.scenarioIds ?? existing.scenarioIds ?? []) as string[],
        sources: (updates.sources ?? existing.sources ?? []) as string[],
        linkedMemories: (updates.linkedMemories ?? existing.linkedMemories ?? []) as string[],
        ...(resolvedRepo != null ? { repo: resolvedRepo as string } : {}),
        ...(resolvedConfidence != null ? { confidence: resolvedConfidence as number } : {}),
        ...(supersededByPath != null ? { supersededBy: supersededByPath } : {}),
      };

      let filePath: string;
      try {
        filePath = await rewritePermanentMemory(workspaceDir, existing.filePath, fm, resolvedContent);
      } catch (err) {
        return mcpError(`Failed to rewrite memory file: ${(err as Error).message}`);
      }

      const supersededByIdUpdate =
        'supersededById' in updates ? { supersededById: updates.supersededById } : {};

      db.update(permanentMemories)
        .set({ ...updates, ...supersededByIdUpdate, filePath, updatedAt: new Date().toISOString() })
        .where(eq(permanentMemories.id, id))
        .run();

      broadcastMemoryChange('updated', existing.workspaceId, id);

      triggerMemoryIndexOnWrite(ws.slug);

      return mcpResult({ success: true, filePath });
    },
  );

  mcp.tool(
    'promoteMemory',
    'Promote a fleeting memory to a permanent memory — creates the permanent record and file, then marks the fleeting as promoted',
    promoteMemoryInput,
    async ({ fleetingMemoryId, subtype, title, ...metadata }) => {
      const db = getDb();
      const fleeting = db
        .select()
        .from(fleetingMemories)
        .where(eq(fleetingMemories.id, fleetingMemoryId))
        .get();
      if (!fleeting) return mcpError('Fleeting memory not found');
      if (fleeting.promoted) return mcpError('Fleeting memory is already promoted');

      const ws = db.select().from(workspaces).where(eq(workspaces.id, fleeting.workspaceId)).get();
      if (!ws) return mcpError('Workspace not found');

      const workspaceDir = getWorkspaceDir(ws);

      const content = metadata.content ?? fleeting.content;

      // Preserve the fleeting's own sources when the caller doesn't supply them,
      // so the ingest→distillation→permanent provenance chain is never severed.
      const fleetingSources = (fleeting.sources as string[] | null) ?? [];
      const callerSources = metadata.sources ?? null;
      const promoteSources =
        callerSources !== null
          ? [...new Set([...callerSources, ...fleetingSources])]
          : fleetingSources;

      // Insert DB rows first so a file-write failure can be compensated by rollback.
      const result = db.transaction((tx) => {
        const permanent = tx
          .insert(permanentMemories)
          .values({
            workspaceId: fleeting.workspaceId,
            subtype,
            title,
            content,
            repo: metadata.repo,
            confidence: metadata.confidence,
            keywords: metadata.keywords ?? [],
            themes: metadata.themes ?? [],
            tags: metadata.tags ?? [],
            scenarioIds: metadata.scenarioIds ?? [],
            sources: promoteSources,
            linkedMemories: metadata.linkedMemories ?? [],
            filePath: null,
          })
          .returning()
          .get();

        tx.update(fleetingMemories)
          .set({
            promoted: true,
            promotedFromId: permanent.id,
            promotedAt: new Date().toISOString(),
            // Promoting from the dismissed view is a valid restore path.
            dismissedAt: null,
          })
          .where(eq(fleetingMemories.id, fleetingMemoryId))
          .run();

        return permanent;
      });

      const { content: _, ...metadataWithoutContent } = metadata;
      let filePath: string;
      try {
        filePath = await writePermanentMemory(
          workspaceDir,
          { subtype, title, ...metadataWithoutContent, sources: promoteSources },
          content,
        );
      } catch (err) {
        db.transaction((tx) => {
          tx.delete(permanentMemories).where(eq(permanentMemories.id, result.id)).run();
          tx
            .update(fleetingMemories)
            .set({
              promoted: false,
              promotedAt: null,
              promotedFromId: null,
              dismissedAt: fleeting.dismissedAt,
            })
            .where(eq(fleetingMemories.id, fleetingMemoryId))
            .run();
        });
        return mcpError(`Failed to write memory file: ${(err as Error).message}`);
      }

      db.update(permanentMemories)
        .set({ filePath })
        .where(eq(permanentMemories.id, result.id))
        .run();

      broadcastMemoryChange('promoted', fleeting.workspaceId, result.id);

      try {
        await autoLink(result.id, ws.slug);
      } catch (err) {
        console.error('[autoLink] promoteMemory failed:', err);
      }

      triggerMemoryIndexOnWrite(ws.slug);

      // Re-read the row so linkedMemories reflects whatever autoLink wrote.
      const promoted = db
        .select()
        .from(permanentMemories)
        .where(eq(permanentMemories.id, result.id))
        .get();
      const linkedMemories = (promoted?.linkedMemories as string[]) ?? [];

      return mcpResult({ permanentMemoryId: result.id, filePath, linkedMemories });
    },
  );

  mcp.tool(
    'writeSourceSnapshot',
    'Write a source snapshot to memory/sources/ — deduplicates by SHA-256 of content. Returns the file path and whether the content was reused.',
    writeSourceSnapshotInput,
    async ({ workspaceId, title, content, url, origin, sourceType, ingestedAt }) => {
      const db = getDb();
      const ws = db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).get();
      if (!ws) return mcpError('Workspace not found');

      const workspaceDir = getWorkspaceDir(ws);

      let result: { filePath: string; reused: boolean };
      try {
        const snapshotFm: Parameters<typeof writeSourceSnapshot>[1] = {
          title,
          source_type: sourceType,
          ingester: 'mcp',
          ingested_at: ingestedAt ?? new Date().toISOString(),
        };
        if (url !== undefined) snapshotFm.url = url;
        if (origin !== undefined) snapshotFm.origin = origin;
        const { filePath, deduplicated } = await writeSourceSnapshot(
          workspaceDir,
          snapshotFm,
          content,
        );
        result = { filePath, reused: deduplicated };
      } catch (err) {
        return mcpError(`Failed to write source snapshot: ${(err as Error).message}`);
      }

      return mcpResult(result);
    },
  );

  mcp.tool(
    'listReviewClusters',
    'Group pending (non-dismissed, non-promoted) fleeting memories into similarity clusters for batch review — embeddings are computed ad-hoc and nothing is persisted to the search index. Degrades to one singleton cluster per memory when the embedded LLM is unavailable; `degraded: true` marks that case, so an all-singleton result is not mistaken for "no near-duplicates found".',
    listReviewClustersInput,
    async ({ workspaceId }) => {
      const db = getDb();
      const ws = db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).get();
      if (!ws) return mcpError('Workspace not found');

      const { clusters, truncated, degraded } = await clusterReviewCandidates(ws);
      return mcpResult({ clusters, truncated, degraded });
    },
  );

  mcp.tool(
    'getMemoryGraph',
    "Return a workspace's memory graph for visualization: nodes for non-superseded permanent memories and pending (non-dismissed, non-promoted) fleeting memories, and links resolved from permanent memories' linkedMemories[] paths (deduped, unresolvable paths dropped).",
    getMemoryGraphInput,
    async ({ workspaceId }) => {
      const db = getDb();
      const ws = db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).get();
      if (!ws) return mcpError('Workspace not found');

      return mcpResult(buildMemoryGraph(workspaceId));
    },
  );
}

function registerIndexTools(mcp: McpServer): void {
  mcp.tool(
    'reindex',
    'Re-index workspace content into the qmd hybrid search store. Returns per-collection counts.',
    {
      workspaceId: z.number().describe('Workspace ID'),
      collection: z
        .enum(['system', 'docs', 'projects', 'memory'])
        .optional()
        .describe('Limit to one collection (default: all four)'),
      full: z
        .boolean()
        .default(false)
        .describe('Force full rebuild — clears and re-adds every collection from scratch'),
    },
    async ({ workspaceId, collection, full }) => {
      const db = getDb();
      const ws = db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).get();
      if (!ws) return mcpError('Workspace not found');

      const started = Date.now();
      let results;
      try {
        if (full) {
          results = await forceFullReindex(ws.slug);
          // Trigger embed pass after full rebuild; errors are non-fatal
          getStore(ws)
            .then((store) => store.embed())
            .catch((err) => console.error('[reindex] embed error after full reindex:', err));
        } else {
          results = await updateAndEmbed(ws.slug, collection);
        }
      } catch (err) {
        return mcpError(`Reindex failed: ${(err as Error).message}`);
      }

      return mcpResult({
        durationMs: Date.now() - started,
        collections: results,
      });
    },
  );

  mcp.tool(
    'indexStatus',
    'Report per-collection index status without modifying content. unchanged === fileCount means up-to-date.',
    {
      workspaceId: z.number().describe('Workspace ID'),
    },
    async ({ workspaceId }) => {
      const db = getDb();
      const ws = db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).get();
      if (!ws) return mcpError('Workspace not found');

      const started = Date.now();
      let results;
      try {
        results = await indexerUpdate(ws.slug);
      } catch (err) {
        return mcpError(`Status check failed: ${(err as Error).message}`);
      }

      const totalNeedsEmbedding = results.reduce((sum, r) => sum + r.needsEmbedding, 0);
      return mcpResult({
        durationMs: Date.now() - started,
        upToDate: totalNeedsEmbedding === 0,
        needsEmbedding: totalNeedsEmbedding,
        collections: results,
      });
    },
  );

  mcp.tool(
    'validateWorkspace',
    'Run integrity checks on workspace knowledge files and report findings grouped by severity.',
    {
      workspaceId: z.number().describe('Workspace ID'),
      sessionId: z
        .string()
        .optional()
        .describe(
          'Agent session ID — scopes the requirements scan to the calling agent\'s worktree instead of ws.repos',
        ),
    },
    async ({ workspaceId, sessionId }) => {
      const db = getDb();
      const ws = db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).get();
      if (!ws) return mcpError('Workspace not found');

      try {
        const state = getAppState();
        const adapter = chooseRepoAdapter(state);
        const report = await runValidateWorkspace(ws, sessionId, adapter);
        return mcpResult(report);
      } catch (err) {
        return mcpError(`Validation failed: ${(err as Error).message}`);
      }
    },
  );
}

function registerQuestionTools(mcp: McpServer, callerTerminalSessionId?: string): void {
  mcp.tool(
    'askQuestion',
    'Ask the user 1-4 batched questions with selectable options. The call returns at once: end your turn after it. In an Engy terminal the answers arrive as your next prompt; a headless task run is resumed with them.',
    {
      sessionId: z
        .string()
        .optional()
        .describe(
          'Agent session ID asking the question. Omit it in an Engy terminal: the server uses that terminal session.',
        ),
      taskId: z
        .number()
        .optional()
        .describe('Task being worked on (optional for session-scoped questions)'),
      documentPath: z
        .string()
        .optional()
        .describe('Path to spec/plan doc for context tab'),
      context: z
        .string()
        .optional()
        .describe(
          'Why these questions matter and what you need to decide. Markdown; a ```mermaid fence renders as a diagram.',
        ),
      questions: z
        .array(
          z.object({
            question: z.string().describe('The question text'),
            header: z.string().max(12).describe('Short chip label for tab header'),
            multiSelect: z.boolean().optional().default(false),
            options: z.array(
              z.object({
                label: z.string(),
                description: z.string(),
                preview: z
                  .string()
                  .optional()
                  .describe(
                    'Markdown shown beside the options when this one is picked. A ```mermaid fence renders as a diagram.',
                  ),
              }),
            ),
          }),
        )
        .min(1)
        .max(4)
        .describe('1-4 batched questions per call'),
    },
    async ({ sessionId: givenSessionId, taskId, documentPath, context, questions: questionItems }) => {
      const sessionId = callerTerminalSessionId ?? givenSessionId;
      if (!sessionId) {
        return mcpError(
          'askQuestion needs a sessionId. Pass the agent session ID, or call it from an Engy terminal, where the server knows the session.',
        );
      }
      const db = getDb();

      const result = db.transaction((tx) => {
        const questionIds: number[] = [];

        for (const q of questionItems) {
          const row = tx
            .insert(questions)
            .values({
              sessionId,
              taskId: taskId ?? null,
              documentPath: documentPath ?? null,
              context: context ?? null,
              question: q.question,
              header: q.header,
              options: q.options,
              multiSelect: q.multiSelect,
            })
            .returning()
            .get();
          questionIds.push(row.id);
        }

        if (taskId !== undefined) {
          tx.update(tasks)
            .set({ subStatus: 'blocked', updatedAt: new Date().toISOString() })
            .where(eq(tasks.id, taskId))
            .run();
        }

        return questionIds;
      });

      broadcastQuestionChange('created', taskId, sessionId);
      return mcpResult({
        status: 'blocked',
        questionIds: result,
        next: 'End your turn now and wait. The answers arrive as your next prompt.',
      });
    },
  );
}

const searchFiltersSchema = z.object({
  type: z.string().optional(),
  subtype: z.string().optional(),
  repo: z.string().optional(),
  tags: z.array(z.string()).optional(),
  themes: z.array(z.string()).optional(),
  scenarioIds: z.array(z.string()).optional(),
  sources: z.array(z.string()).optional(),
  linkedMemories: z.array(z.string()).optional(),
  status: z.string().optional(),
});

function registerSearchTools(mcp: McpServer): void {
  mcp.tool(
    'search',
    'Unified search across all workspace collections. Supports semantic query, structured filters, or both. Replaces listMemories for discovery use cases.',
    {
      workspaceId: z.number().describe('Workspace ID'),
      query: z.string().optional().describe('Search query (lex BM25 by default; see mode)'),
      collection: z
        .enum(['system', 'docs', 'projects', 'memory', 'tasks'])
        .optional()
        .describe('Scope to a single collection'),
      filters: searchFiltersSchema
        .optional()
        .describe(
          'Structured filters on frontmatter: tags, themes, scenarioIds, sources, linkedMemories (array membership), type/subtype/repo (scalar), status (tasks only)',
        ),
      limit: z.number().min(1).max(500).default(50).describe('Max results per collection'),
      mode: z
        .enum(['hybrid', 'lex', 'vector'])
        .optional()
        .describe(
          "Search mode (default 'lex'). 'lex' = BM25, 'vector' = embedding similarity — both fast. " +
            "'hybrid' adds local LLM query expansion + reranking; it can take minutes on CPU-only hardware and times out after 30s.",
        ),
      intent: z
        .string()
        .optional()
        .describe(
          'Intent token for the qmd reranker. Only meaningful with hybrid mode, where it also disables ' +
            'the fast BM25 bypass and forces LLM query expansion — omit unless hybrid is intentional.',
        ),
    },
    async ({ workspaceId, query, collection, filters, limit, mode, intent }) => {
      const db = getDb();
      const ws = db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).get();
      if (!ws) return mcpError('Workspace not found');

      const hasQuery = typeof query === 'string' && query.trim().length > 0;
      const hasFilters =
        filters !== undefined && Object.values(filters).some((v) => v !== undefined);

      if (!hasQuery && !hasFilters) {
        return mcpError('Provide at least one of: query or filters');
      }

      try {
        const groups = await runMcpSearch(
          ws,
          query,
          collection,
          filters,
          limit,
          mode ?? 'lex',
          intent,
        );
        return mcpResult(groups);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes('Hybrid search timed out')) {
          return mcpError(message);
        }
        if (message.includes('download') || message.includes('model')) {
          return mcpError(
            'Embedding model not yet available. Run `reindex` to initialise the search index.',
          );
        }
        return mcpError(`Search failed: ${message}`);
      }
    },
  );

  mcp.tool(
    'trace',
    'Requirements traceability: map an EARS functional requirement (FR) to the tests that verify it and the source they cover, or vice versa. With no fr/file, returns a workspace coverage summary (uncovered FRs, orphan tags, malformed rows). Drives the EARS → BDD test → implement loop.',
    {
      workspaceId: z.number().describe('Workspace ID'),
      fr: z
        .string()
        .optional()
        .describe('FR id, e.g. FR-SEARCH-003 — returns its requirement text, tests, and source'),
      file: z
        .string()
        .optional()
        .describe('Source or test path — returns the FRs defined in or covered by that file'),
      sessionId: z
        .string()
        .optional()
        .describe(
          'Agent session ID — scopes the code scan to the calling agent\'s worktree instead of ws.repos',
        ),
    },
    async ({ workspaceId, fr, file, sessionId }) => {
      const db = getDb();
      const ws = db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).get();
      if (!ws) return mcpError('Workspace not found');

      try {
        const state = getAppState();
        const codeRootsOverride = resolveWorktreeRoots(sessionId);
        const adapter = chooseRepoAdapter(state);
        return mcpResult(await traceWorkspace(ws, { fr, file }, codeRootsOverride, adapter));
      } catch (err) {
        return mcpError(`Trace failed: ${(err as Error).message}`);
      }
    },
  );
}

async function runMcpSearch(
  ws: { id: number; slug: string; docsDir: string | null },
  query: string | undefined,
  collection: string | undefined,
  filters: Record<string, unknown> | undefined,
  limit: number,
  mode: QmdSearchMode,
  intent: string | undefined,
): Promise<SearchResultGroup[]> {
  const hasQuery = typeof query === 'string' && query.trim().length > 0;
  const hasFilters = filters !== undefined && Object.values(filters).some((v) => v !== undefined);

  if (hasQuery && !hasFilters) {
    return mcpQueryOnly(ws, query!, collection, limit, mode, intent);
  }
  if (!hasQuery && hasFilters) {
    return mcpFiltersOnly(ws.id, filters!, collection, limit);
  }
  return mcpQueryWithFilters(ws, query!, filters!, collection, limit, mode, intent);
}

async function mcpQueryOnly(
  ws: { id: number; slug: string; docsDir: string | null },
  query: string,
  collection: string | undefined,
  limit: number,
  mode: QmdSearchMode,
  intent: string | undefined,
): Promise<SearchResultGroup[]> {
  const groups: SearchResultGroup[] = [];

  if (!collection || collection === 'tasks') {
    const taskResults = searchTasksByQuery(ws.id, query, limit);
    if (taskResults.length > 0) groups.push({ collection: 'tasks', results: taskResults });
  }

  if (process.env.QMD_SKIP === '1') return groups;

  const rawHits = await runQmdSearch(ws, query, collection, limit, mode, intent);
  const qmdResults = applySubtypeAffinity(rawHits, query, ws.id);
  const supersededPaths = getSupersededMemoryPaths(ws.id);

  const visibleHits = qmdResults.filter((hit) => !supersededPaths.has(hit.displayPath));
  const fmMeta = resolveDisplayMeta(
    ws.id,
    visibleHits.map((h) => h.displayPath),
  );

  const byCollection = new Map<string, SearchResult[]>();
  for (const hit of visibleHits) {
    const col = collectionFromVirtualPath(hit.file);
    const meta = fmMeta.get(hit.displayPath);
    const group = byCollection.get(col) ?? [];
    group.push({
      path: hit.displayPath,
      title: meta?.title || hit.title || titleFromPath(hit.displayPath),
      snippet: hit.snippet,
      score: hit.score,
      subtype: meta?.subtype,
      tags: meta?.tags,
    });
    byCollection.set(col, group);
  }
  for (const [col, results] of byCollection.entries()) {
    groups.push({ collection: col, results });
  }
  return groups;
}

/**
 * Returns true when every set filter key is task-only (status).
 * Used to skip the frontmatter query when no file-collection filter is present —
 * a status-only frontmatter query degenerates to workspaceId = ? and returns all docs.
 */
function mcpHasOnlyTaskFilters(filters: Record<string, unknown>): boolean {
  return Object.entries(filters).every(([k, v]) => k === 'status' || v === undefined);
}

async function mcpFiltersOnly(
  workspaceId: number,
  filters: Record<string, unknown>,
  collection: string | undefined,
  limit: number,
): Promise<SearchResultGroup[]> {
  const db = getDb();
  const groups: SearchResultGroup[] = [];

  // Skip the frontmatter query when the only filter is status (a task-only field).
  const skipFrontmatter = mcpHasOnlyTaskFilters(filters);

  if (!skipFrontmatter && (!collection || collection !== 'tasks')) {
    const condition = buildFrontmatterWhereCondition(workspaceId, filters, collection);
    const rows = db
      .select({ collection: frontmatter.collection, path: frontmatter.path, data: frontmatter.data })
      .from(frontmatter)
      .where(condition)
      .limit(limit)
      .all();
    const supersededPaths = getSupersededMemoryPaths(workspaceId);
    groups.push(
      ...groupFrontmatterRows(
        rows.filter((r) => !supersededPaths.has(r.path) && !isReadme(r.path)),
      ),
    );
  }

  const statusVal = filters.status;
  if (typeof statusVal === 'string' && statusVal && (!collection || collection === 'tasks')) {
    const taskResults = filterTasksByStatus(workspaceId, statusVal, limit);
    if (taskResults.length > 0) groups.push({ collection: 'tasks', results: taskResults });
  }

  return groups;
}

async function mcpQueryWithFilters(
  ws: { id: number; slug: string; docsDir: string | null },
  query: string,
  filters: Record<string, unknown>,
  collection: string | undefined,
  limit: number,
  mode: QmdSearchMode,
  intent: string | undefined,
): Promise<SearchResultGroup[]> {
  const db = getDb();
  const groups: SearchResultGroup[] = [];

  const statusVal = filters.status;
  if (typeof statusVal === 'string' && statusVal && (!collection || collection === 'tasks')) {
    const taskResults = filterTasksByStatus(ws.id, statusVal, limit);
    if (taskResults.length > 0) groups.push({ collection: 'tasks', results: taskResults });
  }

  if (process.env.QMD_SKIP === '1') return groups;

  const subtypeFilter = typeof filters.subtype === 'string' && filters.subtype ? filters.subtype : null;
  // With a subtype filter the relevant subset is small; go wide so qmd scores cover it.
  const candidateLimit = subtypeFilter ? Math.min(500, limit * 8) : limit * 2;
  const rawHits = await runQmdSearch(ws, query, collection, candidateLimit, mode, intent);
  const qmdResults = applySubtypeAffinity(rawHits, query, ws.id);
  const supersededPaths = getSupersededMemoryPaths(ws.id);

  const scoreByPath = new Map<string, number>();
  for (const hit of qmdResults) {
    if (supersededPaths.has(hit.displayPath)) continue;
    scoreByPath.set(hit.displayPath, hit.score);
  }

  // Anchor on the filter: every filter-matching row is returned, with qmd score
  // where available and fallback ordering otherwise. Without this, any
  // filter-matching doc qmd missed in its top-N would silently disappear.
  const condition = buildFrontmatterWhereCondition(ws.id, filters, collection);
  const filteredRows = db
    .select({ collection: frontmatter.collection, path: frontmatter.path, data: frontmatter.data })
    .from(frontmatter)
    .where(condition)
    .all()
    .filter((r) => !supersededPaths.has(r.path) && !isReadme(r.path));

  const byCollection = new Map<string, SearchResult[]>();
  for (const row of filteredRows) {
    const group = byCollection.get(row.collection) ?? [];
    group.push({
      path: row.path,
      title: extractTitle(row.data, row.path),
      score: scoreByPath.get(row.path),
    });
    byCollection.set(row.collection, group);
  }

  for (const [col, results] of byCollection.entries()) {
    groups.push({
      collection: col,
      results: results
        .sort((a, b) => {
          const aScored = typeof a.score === 'number';
          const bScored = typeof b.score === 'number';
          if (aScored && bScored) return (b.score ?? 0) - (a.score ?? 0);
          if (aScored) return -1;
          if (bScored) return 1;
          return a.path.localeCompare(b.path);
        })
        .slice(0, limit),
    });
  }

  return groups;
}
