import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import type { ModServerState } from '@engy/common';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebSocket } from 'ws';
import { projects, workspaces } from '../db/schema';
import { registerModTools } from '../mcp/mod-tools';
import { appRouter } from '../trpc/root';
import { setupTestDb, type TestContext } from '../trpc/test-helpers';
import { TEST_DAEMON_SECRET, connectDaemonSocket } from '../ws/daemon-handshake-test-helper';
import { createWebSocketServer } from '../ws/server';
import { getModServerState } from './server-state';

type Message = { type: string; payload: Record<string, unknown> };

let ctx: TestContext;
let server: Server;
let port: number;
let daemon: WebSocket;
let received: Message[];
/** What the fake daemon runs. It outlives a reconnect, as the real daemon does. */
let running: Map<string, ModServerState>;
let repo: string;
let workspaceId: number;
let projectId: number;

function modState(modId: string, status: ModServerState['status']): ModServerState {
  const isRunning = status === 'running';
  return { modId, status, port: isRunning ? 4100 : null, exitCode: null, error: null, log: [] };
}

function answer({ type, payload }: Message): object {
  const modId = payload.modId as string;
  switch (type) {
    case 'DIR_LIST_REQUEST': {
      const entries = fs.readdirSync(payload.dirPath as string, { withFileTypes: true });
      return {
        type: 'DIR_LIST_RESPONSE',
        payload: { dirs: entries.filter((e) => e.isDirectory()).map((e) => e.name), files: [] },
      };
    }
    case 'FILE_READ_REQUEST': {
      const file = path.join(payload.repoDir as string, payload.filePath as string);
      return {
        type: 'FILE_READ_RESPONSE',
        payload: { content: fs.readFileSync(file, 'utf-8') },
      };
    }
    case 'FILE_WRITE_REQUEST':
      return { type: 'FILE_WRITE_RESPONSE', payload: { success: true } };
    case 'MOD_SERVER_START_REQUEST':
      running.set(modId, modState(modId, 'running'));
      break;
    case 'MOD_SERVER_STOP_REQUEST':
      running.delete(modId);
      break;
  }
  return {
    type: 'MOD_SERVER_RESPONSE',
    payload: { state: running.get(modId) ?? modState(modId, 'stopped') },
  };
}

async function connectDaemon(): Promise<void> {
  daemon = await connectDaemonSocket(`ws://127.0.0.1:${port}/ws`, TEST_DAEMON_SECRET, () => {});
  daemon.on('message', (data) => {
    const message = JSON.parse(data.toString()) as Message;
    const { requestId } = message.payload;
    if (!requestId) return;
    received.push(message);
    const response = answer(message) as Message;
    response.payload.requestId = requestId;
    daemon.send(JSON.stringify(response));
  });
  daemon.send(JSON.stringify({ type: 'REGISTER', payload: {} }));
  await vi.waitFor(() => expect(ctx.state.daemon).not.toBeNull());
}

function sent(type: string): Message[] {
  return received.filter((message) => message.type === type);
}

function writeMod(folder: string, content: object): void {
  const dir = path.join(repo, '.engy', 'mods', folder);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'mod.json'), JSON.stringify(content));
}

const SOUNDS = { name: 'Sounds', server: { command: ['node', 'serve.js'], write: ['data'] } };

function caller() {
  return appRouter.createCaller({ state: ctx.state });
}

async function listMod(name: string) {
  const { mods } = await caller().mod.list({ workspaceId, projectId });
  return mods.find((mod) => mod.name === name)!;
}

async function clickStart(name = 'Sounds') {
  const { id, trustHash } = await listMod(name);
  return caller().mod.start({ modId: id, trustHash });
}

async function callTool(name: string, args: Record<string, unknown>) {
  const mcp = new McpServer({ name: 'test', version: '0.0.0' }, { capabilities: { tools: {} } });
  registerModTools(mcp, 't1');
  const tools = (
    mcp as unknown as {
      _registeredTools: Record<
        string,
        {
          handler: (
            args: unknown,
            extra: unknown,
          ) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;
        }
      >;
    }
  )._registeredTools;
  const result = await tools[name].handler(args, {});
  return { data: JSON.parse(result.content[0].text), isError: result.isError === true };
}

describe('mod servers', () => {
  let modId: string;

  beforeEach(async () => {
    ctx = setupTestDb();
    received = [];
    running = new Map();
    repo = path.join(ctx.tmpDir, 'repo');
    writeMod('sounds', SOUNDS);
    workspaceId = ctx.db
      .insert(workspaces)
      .values({ name: 'Game', slug: 'game', repos: [repo] })
      .returning()
      .get().id;
    projectId = ctx.db
      .insert(projects)
      .values({ workspaceId, name: 'P', slug: 'p', projectDir: 'p' })
      .returning()
      .get().id;

    server = createServer();
    const wss = createWebSocketServer(ctx.state, { daemonSecret: TEST_DAEMON_SECRET });
    server.on('upgrade', (req, socket, head) => {
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as { port: number }).port;
    await connectDaemon();
    modId = (await listMod('Sounds')).id;
  });

  afterEach(async () => {
    daemon.terminate();
    await new Promise((resolve) => server.close(resolve));
    ctx.cleanup();
  });

  describe('trust', () => {
    it('[FR-MODS-370] should refuse an automatic start before the first click', async () => {
      await expect(caller().mod.autoStart({ modId })).rejects.toThrow('press Start');

      expect(sent('MOD_SERVER_START_REQUEST')).toEqual([]);
      expect(await caller().mod.state({ modId })).toMatchObject({
        status: 'stopped',
        trusted: false,
        changed: false,
        command: ['node', 'serve.js'],
      });
    });

    it('[FR-MODS-370] should refuse a click on settings that changed after they were shown', async () => {
      const { trustHash } = await listMod('Sounds');
      writeMod('sounds', { ...SOUNDS, directSubmit: true });
      await listMod('Sounds');

      await expect(caller().mod.start({ modId, trustHash })).rejects.toThrow('changed after');

      expect(sent('MOD_SERVER_START_REQUEST')).toEqual([]);
      expect(await caller().mod.state({ modId })).toMatchObject({ trusted: false });
    });

    it('[FR-MODS-370] should start on the click, and by itself after that', async () => {
      await clickStart();
      await caller().mod.stop({ modId });

      await expect(caller().mod.autoStart({ modId })).resolves.toMatchObject({ status: 'running' });
      expect(sent('MOD_SERVER_START_REQUEST')[1].payload).toMatchObject({
        modId,
        containerDir: repo,
        modDir: path.join(repo, '.engy', 'mods', 'sounds'),
        command: ['node', 'serve.js'],
        basePath: `/m/${modId}`,
        write: [path.join(repo, '.engy', 'mods', 'sounds', 'data')],
        read: [],
      });
    });

    it('[FR-MODS-370][FR-MODS-400] should ask for a new click when mod.json changes, and stop the old server', async () => {
      await clickStart();
      writeMod('sounds', { ...SOUNDS, directSubmit: true });

      await caller().mod.list({ workspaceId, projectId });

      await vi.waitFor(() => expect(getModServerState(modId)?.status).toBe('stopped'));
      await expect(caller().mod.autoStart({ modId })).rejects.toThrow('press Start');
      expect(await caller().mod.state({ modId })).toMatchObject({ trusted: false, changed: true });
    });

    it('[FR-MODS-400] should stop the server of a deleted mod', async () => {
      await clickStart();
      fs.rmSync(path.join(repo, '.engy', 'mods', 'sounds'), { recursive: true });

      await caller().mod.list({ workspaceId, projectId });

      await vi.waitFor(() => expect(running.size).toBe(0));
    });
  });

  describe('daemon connection', () => {
    it('[FR-MODS-490] should keep the state that a daemon event sends', async () => {
      daemon.send(
        JSON.stringify({
          type: 'MOD_SERVER_STATE',
          payload: { state: { ...modState(modId, 'failed'), exitCode: 2 } },
        }),
      );

      await vi.waitFor(() => expect(getModServerState(modId)?.exitCode).toBe(2));
    });

    it('[FR-MODS-490] should clear the states on disconnect, and ask again on register', async () => {
      await clickStart();

      daemon.terminate();
      await vi.waitFor(() => expect(ctx.state.daemon).toBeNull());
      expect(getModServerState(modId)).toBeNull();

      await connectDaemon();
      await vi.waitFor(() => expect(getModServerState(modId)?.status).toBe('running'));
    });
  });

  describe('file writes', () => {
    const write = (id: string) =>
      caller().mod.fileWrite({ modId: id, path: 'a.txt', base64: 'aGk=' });

    it('[FR-MODS-360] should limit a server mod to its server.write folders', async () => {
      await write(modId);

      expect(sent('FILE_WRITE_REQUEST')[0].payload.modGuard).toEqual({
        modDir: path.join(repo, '.engy', 'mods', 'sounds'),
        writeDirs: [path.join(repo, '.engy', 'mods', 'sounds', 'data')],
      });
    });

    it('should give a static mod no folder limit, but keep the guard', async () => {
      writeMod('notes', { name: 'Notes' });

      await write((await listMod('Notes')).id);

      expect(sent('FILE_WRITE_REQUEST')[0].payload.modGuard).toEqual({
        modDir: path.join(repo, '.engy', 'mods', 'notes'),
      });
    });
  });

  describe('MCP tools', () => {
    beforeEach(() => {
      ctx.state.terminalSessionMeta.set('t1', {
        scopeType: 'project',
        scopeLabel: 'p',
        workingDir: repo,
        projectId,
        command: 'claude --mcp http://engy.test:4000/mcp/t1',
        cols: 80,
        rows: 24,
      });
    });

    it('[FR-MODS-540] should refuse startMod before the click', async () => {
      const { data, isError } = await callTool('startMod', { modId });

      expect(isError).toBe(true);
      expect(data.error).toContain('press Start');
      expect(sent('MOD_SERVER_START_REQUEST')).toEqual([]);
    });

    it('[FR-MODS-530][FR-MODS-540] should start, list and stop a trusted mod', async () => {
      await clickStart();
      await caller().mod.stop({ modId });

      expect((await callTool('startMod', { modId })).data.status).toBe('running');
      expect((await callTool('listMods', {})).data.mods).toEqual([
        {
          id: modId,
          name: 'Sounds',
          scope: 'project',
          kind: 'server',
          status: 'running',
          trusted: true,
          pageUrl: `http://engy.test:4000/w/game/projects/p/mods/${modId}`,
          localUrl: 'http://127.0.0.1:4100',
          dir: path.join(repo, '.engy', 'mods', 'sounds'),
        },
      ]);
      expect((await callTool('stopMod', { modId })).data.status).toBe('stopped');
    });

    it('[FR-MODS-530] should put the base path in localUrl when the server keeps it', async () => {
      writeMod('sounds', { ...SOUNDS, server: { ...SOUNDS.server, keepBasePath: true } });
      await clickStart();

      const { data } = await callTool('listMods', { projectId });

      expect(data.mods[0].localUrl).toBe(`http://127.0.0.1:4100/m/${modId}/`);
    });
  });
});
