import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getDb } from '../db/client';
import { projects, workspaces } from '../db/schema';
import { listMods, type ModInfo } from '../mods/loader';
import { getModServerState } from '../mods/server-state';
import {
  isModTrusted,
  startModServer,
  stopModServer,
  stopStaleModServers,
  stoppedModState,
} from '../mods/servers';
import { deriveMcpOrigin } from '../terminal-link';
import { getAppState, type AppState } from '../trpc/context';
import { mcpError, mcpResult } from './result';

const START_WAIT_MS = 60_000;
const START_POLL_MS = 200;

const listModsInput = {
  projectId: z
    .number()
    .optional()
    .describe('Project whose mods to list. Defaults to the project of the calling terminal'),
};

const modInput = {
  modId: z.string().min(1).describe('Mod id from listMods'),
};

function findProject(state: AppState, projectId: number | undefined, callerId?: string) {
  const meta = callerId ? state.terminalSessionMeta.get(callerId) : undefined;
  const id = projectId ?? meta?.projectId;
  const rows = getDb()
    .select({
      id: projects.id,
      slug: projects.slug,
      workspaceId: projects.workspaceId,
      workspaceSlug: workspaces.slug,
    })
    .from(projects)
    .innerJoin(workspaces, eq(projects.workspaceId, workspaces.id));
  if (id !== undefined) return rows.where(eq(projects.id, id)).get();
  return rows
    .all()
    .find((p) => p.slug === meta?.projectSlug && p.workspaceSlug === meta?.workspaceSlug);
}

function localUrl(mod: ModInfo): string | null {
  const state = getModServerState(mod.id);
  if (state?.status !== 'running') return null;
  const basePath = mod.server?.keepBasePath ? `/m/${mod.id}/` : '';
  return `http://127.0.0.1:${state.port}${basePath}`;
}

function describeMod(mod: ModInfo, projectUrl: string) {
  const isServer = mod.kind === 'server';
  return {
    id: mod.id,
    name: mod.label,
    scope: mod.scope,
    kind: mod.kind,
    status: isServer ? (getModServerState(mod.id)?.status ?? 'stopped') : null,
    trusted: !isServer || isModTrusted(mod),
    pageUrl: `${projectUrl}/mods/${mod.id}`,
    localUrl: localUrl(mod),
    dir: mod.dir,
  };
}

async function waitForStart(modId: string) {
  const deadline = Date.now() + START_WAIT_MS;
  let state = getModServerState(modId) ?? stoppedModState(modId);
  while (state.status === 'starting' && Date.now() < deadline) {
    await sleep(START_POLL_MS);
    state = getModServerState(modId) ?? stoppedModState(modId);
  }
  return state;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function registerModTools(mcp: McpServer, callerTerminalSessionId?: string): void {
  mcp.tool(
    'listMods',
    'List the mods (small apps inside Engy) of a project, with their page URL and, for a running server mod, the local server URL. Add ?path=<URL-encoded path inside the mod> to pageUrl to open one page of the mod.',
    listModsInput,
    async ({ projectId }) => {
      const state = getAppState();
      const project = findProject(state, projectId, callerTerminalSessionId);
      if (!project) return mcpError('Project not found. Pass the projectId of the project.');

      const { mods, errors } = await listMods(state, {
        workspaceId: project.workspaceId,
        projectId: project.id,
      });
      void stopStaleModServers(state, mods);

      const command = callerTerminalSessionId
        ? state.terminalSessionMeta.get(callerTerminalSessionId)?.command
        : undefined;
      const projectUrl = `${deriveMcpOrigin(command)}/w/${project.workspaceSlug}/projects/${project.slug}`;
      return mcpResult({ mods: mods.map((mod) => describeMod(mod, projectUrl)), errors });
    },
  );

  mcp.tool(
    'startMod',
    'Start the server of a mod that the user already started once in Engy, and wait until it runs or fails.',
    modInput,
    async ({ modId }) => {
      try {
        await startModServer(getAppState(), modId);
        return mcpResult(await waitForStart(modId));
      } catch (err) {
        return mcpError(errorText(err));
      }
    },
  );

  mcp.tool('stopMod', 'Stop the server of a mod.', modInput, async ({ modId }) => {
    try {
      return mcpResult(await stopModServer(getAppState(), modId));
    } catch (err) {
      return mcpError(errorText(err));
    }
  });
}
