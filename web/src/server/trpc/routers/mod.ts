import path from 'node:path';
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { and, eq } from 'drizzle-orm';
import { router, publicProcedure } from '../trpc';
import type { AppState } from '../context';
import { getDb } from '../../db/client';
import { projects } from '../../db/schema';
import { getModById, listMods, modTrustHash, type ModInfo } from '../../mods/loader';
import { createModTicket } from '../../mods/session';
import {
  getModServerView,
  startModServer,
  stopModServer,
  stopStaleModServers,
} from '../../mods/servers';
import { resolveModsOrigin } from '../../lib/network-config';
import { isPathInside } from '../../lib/path-inside';
import {
  AGENT_STARTING_REASON,
  injectPromptToTerminal,
  isAgentStarting,
} from '../../terminal-dispatch';
import { dispatchFileReadRange, dispatchFileWrite, dispatchModDirList } from '../../ws/server';

const READ_CHUNK_BYTES = 4 * 1024 * 1024;
const MAX_MOD_FILE_BYTES = 32 * 1024 * 1024;

const modInput = z.object({ modId: z.string().min(1) });
const fileInput = z.object({ modId: z.string().min(1), path: z.string() });

async function requireMod(state: AppState, modId: string): Promise<ModInfo> {
  const mod = await getModById(state, modId);
  if (!mod) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: `Mod "${modId}" was not found. Reload the page to get the current mod list.`,
    });
  }
  return mod;
}

/** A static mod serves `rootDir`, while its `page` is relative to the mod folder. */
function defaultPagePath(mod: ModInfo): string {
  if (mod.kind === 'server') return mod.page;
  return path.relative(mod.rootDir, path.resolve(mod.dir, mod.page));
}

function modUrlPath(mod: ModInfo, pagePath: string): string {
  const base = `/m/${mod.id}/`;
  const url = new URL(base + pagePath.replace(/^\/+/, ''), 'http://mod');
  if (!url.pathname.startsWith(base)) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `Page "${pagePath}" is outside mod "${mod.name}". Use a path inside the served folder.`,
    });
  }
  return url.pathname + url.search + url.hash;
}

function requireEngyOrigin(headers: Headers | undefined): URL {
  const origin = headers?.get('origin');
  if (!origin) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'A mod can only be opened from the Engy page: the request has no Origin header.',
    });
  }
  return new URL(origin);
}

async function resolveModPath(state: AppState, modId: string, relPath: string) {
  const mod = await requireMod(state, modId);
  const fullPath = path.resolve(mod.containerDir, relPath);
  if (path.isAbsolute(relPath) || !isPathInside(mod.containerDir, fullPath)) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `Path "${relPath}" is not allowed. Use a path relative to ${mod.containerDir} that stays inside it.`,
    });
  }
  return { mod, containerDir: mod.containerDir, fullPath };
}

async function daemonCall<T>(action: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: `Cannot ${action}: ${err instanceof Error ? err.message : String(err)}`,
      cause: err,
    });
  }
}

function assertReadableSize(size: number, filePath: string): void {
  if (size <= MAX_MOD_FILE_BYTES) return;
  throw new TRPCError({
    code: 'PAYLOAD_TOO_LARGE',
    message: `"${filePath}" is ${size} bytes. A mod can read at most ${MAX_MOD_FILE_BYTES} bytes; use a smaller file.`,
  });
}

async function readWholeFile(state: AppState, containerDir: string, filePath: string) {
  const readChunk = (offset: number) =>
    daemonCall(`read "${filePath}"`, () =>
      dispatchFileReadRange(containerDir, filePath, offset, READ_CHUNK_BYTES, state),
    );

  let chunk = await readChunk(0);
  const { size, mtimeMs } = chunk;
  assertReadableSize(size, filePath);

  const chunks = [Buffer.from(chunk.base64, 'base64')];
  let received = chunks[0].length;
  while (received < size) {
    chunk = await readChunk(received);
    if (chunk.size !== size || chunk.mtimeMs !== mtimeMs) {
      throw new TRPCError({
        code: 'CONFLICT',
        message: `"${filePath}" changed while it was read. Read it again.`,
      });
    }
    const bytes = Buffer.from(chunk.base64, 'base64');
    chunks.push(bytes);
    received += bytes.length;
  }
  return { base64: Buffer.concat(chunks).toString('base64'), size: received };
}

export const modRouter = router({
  list: publicProcedure
    .input(z.object({ workspaceId: z.number(), projectId: z.number() }))
    .query(async ({ input, ctx }) => {
      const project = getDb()
        .select({ id: projects.id })
        .from(projects)
        .where(and(eq(projects.id, input.projectId), eq(projects.workspaceId, input.workspaceId)))
        .get();
      if (!project) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Project not found in this workspace' });
      }
      const listed = await listMods(ctx.state, input);
      void stopStaleModServers(ctx.state, listed.mods);
      const mods = listed.mods.map((mod) => ({ ...mod, trustHash: modTrustHash(mod) }));
      return { mods, errors: listed.errors };
    }),

  start: publicProcedure
    .input(modInput.extend({ trustHash: z.string().min(1) }))
    .mutation(({ input, ctx }) =>
      daemonCall('start the mod server', () =>
        startModServer(ctx.state, input.modId, input.trustHash),
      ),
    ),

  autoStart: publicProcedure
    .input(modInput)
    .mutation(({ input, ctx }) =>
      daemonCall('start the mod server', () => startModServer(ctx.state, input.modId)),
    ),

  stop: publicProcedure
    .input(modInput)
    .mutation(({ input, ctx }) =>
      daemonCall('stop the mod server', () => stopModServer(ctx.state, input.modId)),
    ),

  state: publicProcedure
    .input(modInput)
    .query(({ input, ctx }) =>
      daemonCall('read the mod server state', () => getModServerView(ctx.state, input.modId)),
    ),

  openTicket: publicProcedure
    .input(z.object({ modId: z.string().min(1), path: z.string().optional() }))
    .mutation(async ({ input, ctx }) => {
      const engy = requireEngyOrigin(ctx.headers);
      const mod = await requireMod(ctx.state, input.modId);
      const to = modUrlPath(mod, input.path ?? defaultPagePath(mod));
      const modsOrigin = resolveModsOrigin(engy.host, engy.protocol);
      if (!modsOrigin) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: `Mods have no address for ${engy.host}. Set ENGY_MODS_URL to the public address of the mod host.`,
        });
      }
      const ticket = createModTicket({ engyOrigin: engy.origin, path: to });
      const url = new URL('/_open', modsOrigin);
      url.searchParams.set('ticket', ticket);
      url.searchParams.set('to', to);
      return { url: url.href };
    }),

  fileList: publicProcedure.input(fileInput).query(async ({ input, ctx }) => {
    const { containerDir, fullPath } = await resolveModPath(ctx.state, input.modId, input.path);
    const { dirs, files } = await daemonCall(`list "${input.path}"`, () =>
      dispatchModDirList(containerDir, fullPath, ctx.state),
    );
    return {
      entries: [
        ...dirs.map((name) => ({ name, type: 'dir' as const })),
        ...files.map(({ name }) => ({ name, type: 'file' as const })),
      ],
    };
  }),

  fileRead: publicProcedure.input(fileInput).query(async ({ input, ctx }) => {
    const { containerDir } = await resolveModPath(ctx.state, input.modId, input.path);
    return readWholeFile(ctx.state, containerDir, input.path);
  }),

  fileWrite: publicProcedure
    .input(fileInput.extend({ base64: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const { mod, containerDir } = await resolveModPath(ctx.state, input.modId, input.path);
      if (Buffer.byteLength(input.base64, 'base64') > MAX_MOD_FILE_BYTES) {
        throw new TRPCError({
          code: 'PAYLOAD_TOO_LARGE',
          message: `A mod can write at most ${MAX_MOD_FILE_BYTES} bytes in one file.`,
        });
      }
      // A page of a server mod can hold npm code, so it writes only where its server may.
      const guard = { modDir: mod.dir, writeDirs: mod.server?.write };
      await daemonCall(`write "${input.path}"`, () =>
        dispatchFileWrite(
          containerDir,
          input.path,
          input.base64,
          ctx.state,
          undefined,
          'base64',
          guard,
        ),
      );
      return { ok: true as const };
    }),

  sendToTerminal: publicProcedure
    .input(z.object({ sessionId: z.string().min(1), text: z.string().trim().min(1) }))
    .mutation(({ input, ctx }) => {
      const meta = ctx.state.terminalSessionMeta.get(input.sessionId);
      if (!meta?.agentType || meta.dormant) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'No agent terminal to send to. Open an agent terminal and try again.',
        });
      }
      if (meta.agentExited) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'The agent in this terminal has ended. Open an agent terminal and send again.',
        });
      }
      if (isAgentStarting(meta)) {
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: AGENT_STARTING_REASON });
      }
      if (meta.activityState === 'waiting') {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message:
            'The agent waits for your answer, and Enter could answer that prompt. Answer it in the terminal, then send again.',
        });
      }
      const injected = injectPromptToTerminal(ctx.state, input.sessionId, input.text, {
        agentOnly: true,
      });
      if (!injected) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'No daemon connected. Start the Engy daemon and send again.',
        });
      }
      return { ok: true as const };
    }),
});
