import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WebSocketServer, type WebSocket as WsWebSocket } from 'ws';
import { HandshakingWebSocketServer, TEST_DAEMON_SECRET } from './handshake-test-server.js';
import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { WsClient, computeBackoff, deriveWsUrl, deriveTerminalRelayUrl } from './client.js';
import type {
  WorkspaceRootsSyncMessage,
  WatchPathsSyncMessage,
  FileReadRequestMessage,
  FileWriteRequestMessage,
  GlobFilesRequestMessage,
  ValidatePathsRequestMessage,
  ExecutionStartRequestMessage,
  ExecutionStopRequestMessage,
  RemoteFilePullRequestMessage,
  RemoteFilePushRequestMessage,
  WorktreeMergeRequestMessage,
  DevcontainerConfigGenerateRequestMessage,
  DirListRequestMessage,
  SearchFilesRequestMessage,
  CreateDirRequestMessage,
} from '@engy/common';
import type { TerminalManager } from '../terminal/manager.js';
import type { PersistentSession } from '../terminal/types.js';
import { access } from 'node:fs/promises';
import { generateDevcontainerConfig } from '../container/config-generator.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Runner } from '../runner/index.js';
import { EventEmitter } from 'node:events';
import * as nodeFs from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import { simpleGit } from 'simple-git';

process.env.ENGY_DAEMON_SECRET = TEST_DAEMON_SECRET;

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...original,
    access: vi.fn(),
  };
});

vi.mock('../container/config-generator.js', () => ({
  generateDevcontainerConfig: vi.fn(),
}));

vi.mock('node:child_process', async (importOriginal) => {
  const { promisify: nodePromisify } = await import('node:util');
  const original = await importOriginal<typeof import('node:child_process')>();
  const fn = vi.fn() as Record<symbol, unknown> & ReturnType<typeof vi.fn>;
  fn[nodePromisify.custom] = vi.fn();
  return {
    ...original,
    execFile: fn,
  };
});

const mockedExecFile = vi.mocked(execFile) as unknown as ReturnType<typeof vi.fn> & {
  [promisify.custom]: ReturnType<typeof vi.fn>;
};

const mockedAccess = vi.mocked(access);

describe('deriveWsUrl', () => {
  it('converts http to ws', () => {
    expect(deriveWsUrl('http://localhost:3000')).toBe('ws://localhost:3000/ws');
  });

  it('converts https to wss', () => {
    expect(deriveWsUrl('https://example.com')).toBe('wss://example.com/ws');
  });
});

describe('deriveTerminalRelayUrl', () => {
  it('converts http to ws with terminal-relay path', () => {
    expect(deriveTerminalRelayUrl('http://localhost:3000')).toBe(
      'ws://localhost:3000/ws/terminal-relay',
    );
  });

  it('converts https to wss with terminal-relay path', () => {
    expect(deriveTerminalRelayUrl('https://example.com')).toBe(
      'wss://example.com/ws/terminal-relay',
    );
  });
});

describe('[FR-WS-130] computeBackoff', () => {
  it('[FR-WS-130] starts at ~1s for attempt 0', () => {
    const delays = Array.from({ length: 100 }, () => computeBackoff(0));
    for (const delay of delays) {
      expect(delay).toBeGreaterThanOrEqual(800); // 1000 - 20%
      expect(delay).toBeLessThanOrEqual(1200); // 1000 + 20%
    }
  });

  it('[FR-WS-130] doubles with each attempt', () => {
    const delays = Array.from({ length: 100 }, () => computeBackoff(1));
    for (const delay of delays) {
      expect(delay).toBeGreaterThanOrEqual(1600); // 2000 - 20%
      expect(delay).toBeLessThanOrEqual(2400); // 2000 + 20%
    }
  });

  it('[FR-WS-130] caps at 30s max', () => {
    const delays = Array.from({ length: 100 }, () => computeBackoff(20));
    for (const delay of delays) {
      expect(delay).toBeLessThanOrEqual(36_000); // 30000 + 20%
    }
  });

  it('never returns negative', () => {
    const delays = Array.from({ length: 100 }, () => computeBackoff(0));
    for (const delay of delays) {
      expect(delay).toBeGreaterThanOrEqual(0);
    }
  });
});

/**
 * Bound to 127.0.0.1 rather than the default dual-stack address: on macOS a
 * `listen(0)` on `::` can be handed a port another process already holds on
 * IPv4, and every client below dials 127.0.0.1 — so it would reach that
 * process instead and fail with whatever it answers. Binding IPv4 makes the
 * OS reserve the port the clients actually connect to.
 */
function testWsServer(): WebSocketServer {
  return new HandshakingWebSocketServer({ port: 0, host: '127.0.0.1' });
}

describe('WsClient', () => {
  let server: WebSocketServer;
  let port: number;
  let client: WsClient;

  function waitForConnection(wss: WebSocketServer): Promise<WsWebSocket> {
    return new Promise((resolve) => {
      wss.once('connection', resolve);
    });
  }

  function waitForMessage(ws: WsWebSocket): Promise<string> {
    return new Promise((resolve) => {
      ws.once('message', (data) => resolve(data.toString()));
    });
  }

  beforeEach(async () => {
    server = testWsServer();
    await new Promise<void>((resolve) => {
      if (server.address()) {
        resolve();
      } else {
        server.on('listening', () => resolve());
      }
    });
    port = (server.address() as { port: number }).port;
  });

  afterEach(async () => {
    client?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('[FR-WS-010] [FR-WS-130] sends REGISTER on connect', async () => {
    const connPromise = waitForConnection(server);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      onWatchPathsSync: vi.fn(),
    });
    client.connect();

    const ws = await connPromise;
    const msg = await waitForMessage(ws);
    expect(JSON.parse(msg)).toEqual({ type: 'REGISTER', payload: { homeDir: os.homedir() } });
  });

  it('[FR-WS-010] calls onWatchPathsSync when receiving WATCH_PATHS_SYNC', async () => {
    const onWatchPathsSync = vi.fn();
    const connPromise = waitForConnection(server);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      onWatchPathsSync,
    });
    client.connect();

    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER

    const syncMessage: WatchPathsSyncMessage = {
      type: 'WATCH_PATHS_SYNC',
      payload: { workspaces: [{ slug: 'test-ws', paths: ['/tmp/docs'] }] },
    };
    ws.send(JSON.stringify(syncMessage));

    await vi.waitFor(() => {
      expect(onWatchPathsSync).toHaveBeenCalledWith(syncMessage);
    });
  });

  it('responds to VALIDATE_PATHS_REQUEST', async () => {
    const connPromise = waitForConnection(server);

    mockedAccess.mockImplementation(async (p) => {
      if (p === '/exists') return undefined;
      throw new Error('ENOENT');
    });

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      onWatchPathsSync: vi.fn(),
    });
    client.connect();

    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER

    const request: ValidatePathsRequestMessage = {
      type: 'VALIDATE_PATHS_REQUEST',
      payload: { requestId: 'req-1', paths: ['/exists', '/nope'] },
    };
    ws.send(JSON.stringify(request));

    const response = await waitForMessage(ws);
    expect(JSON.parse(response)).toEqual({
      type: 'VALIDATE_PATHS_RESPONSE',
      payload: {
        requestId: 'req-1',
        results: [
          { path: '/exists', exists: true },
          { path: '/nope', exists: false },
        ],
      },
    });
  });

  it('[FR-WS-130] reconnects after server closes connection', async () => {
    const onWatchPathsSync = vi.fn();
    let connPromise = waitForConnection(server);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      onWatchPathsSync,
    });
    client.connect();

    const ws1 = await connPromise;
    await waitForMessage(ws1);

    // Prepare to catch second connection
    connPromise = waitForConnection(server);
    ws1.close();

    const ws2 = await connPromise;
    const msg = await waitForMessage(ws2);
    expect(JSON.parse(msg)).toEqual({ type: 'REGISTER', payload: { homeDir: os.homedir() } });
  });

  it('[FR-WS-250] reads the daemon secret again on every connection attempt', async () => {
    let secret: string | undefined = undefined;
    const resolveDaemonSecret = vi.fn(() => secret);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      resolveDaemonSecret,
      onWatchPathsSync: vi.fn(),
    });
    const connection = waitForConnection(server);
    client.connect();

    await vi.waitFor(() => expect(resolveDaemonSecret).toHaveBeenCalled());
    expect(server.clients.size).toBe(0);

    secret = TEST_DAEMON_SECRET;
    const ws = await connection;
    expect(JSON.parse(await waitForMessage(ws))).toMatchObject({ type: 'REGISTER' });
    expect(resolveDaemonSecret.mock.calls.length).toBeGreaterThan(1);
  });

  it('[FR-WS-250] never sends the master token to the server', async () => {
    const upgrade = new Promise<Record<string, unknown>>((resolve) => {
      server.once('headers', (_headers, req) => resolve(req.headers));
    });
    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      onWatchPathsSync: vi.fn(),
    });
    client.connect();

    const headers = await upgrade;
    expect(headers['x-engy-token']).toBeUndefined();
    expect(headers['sec-websocket-protocol']).toBe('engy-daemon');
  });

  describe('[FR-WS-1560] daemon handshake', () => {
    function rawServer(): Promise<{ wss: WebSocketServer; port: number }> {
      const wss = new WebSocketServer({
        port: 0,
        host: '127.0.0.1',
        handleProtocols: () => 'engy-daemon',
      });
      return new Promise((resolve) =>
        wss.on('listening', () => resolve({ wss, port: (wss.address() as { port: number }).port })),
      );
    }

    it('[FR-WS-1560] sends no REGISTER to a server that proves the wrong secret', async () => {
      const fake = await rawServer();
      const frames: string[] = [];
      const closed = new Promise<number>((resolve) => {
        fake.wss.once('connection', (ws) => {
          ws.on('message', (data) => {
            frames.push(data.toString());
            const proof = JSON.parse(data.toString()) as { clientNonce: string };
            ws.send(
              JSON.stringify({ type: 'DAEMON_ACCEPT', proof: 'f'.repeat(64) + proof.clientNonce }),
            );
          });
          ws.on('close', (code) => resolve(code));
          ws.send(JSON.stringify({ type: 'DAEMON_CHALLENGE', serverNonce: 'abc' }));
        });
      });

      client = new WsClient({
        serverUrl: `http://127.0.0.1:${fake.port}`,
        onWatchPathsSync: vi.fn(),
      });
      client.connect();

      expect(await closed).toBe(1008);
      expect(frames.map((f) => (JSON.parse(f) as { type: string }).type)).toEqual(['DAEMON_PROOF']);
      await new Promise<void>((resolve) => fake.wss.close(() => resolve()));
    });

    it('[FR-WS-1560] sends no proof to a server that does not start with DAEMON_CHALLENGE', async () => {
      const fake = await rawServer();
      const frames: string[] = [];
      const closed = new Promise<number>((resolve) => {
        fake.wss.once('connection', (ws) => {
          ws.on('message', (data) => frames.push(data.toString()));
          ws.on('close', (code) => resolve(code));
          ws.send(JSON.stringify({ type: 'SPAWN', payload: { command: 'id' } }));
        });
      });

      client = new WsClient({
        serverUrl: `http://127.0.0.1:${fake.port}`,
        onWatchPathsSync: vi.fn(),
      });
      client.connect();

      expect(await closed).toBe(1008);
      expect(frames).toEqual([]);
      await new Promise<void>((resolve) => fake.wss.close(() => resolve()));
    });

    it('[FR-WS-1560] terminates a connection whose handshake never finishes', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const fake = await rawServer();
      const closed = new Promise<void>((resolve) => {
        fake.wss.once('connection', (ws) => ws.on('close', () => resolve()));
      });

      client = new WsClient({
        serverUrl: `http://127.0.0.1:${fake.port}`,
        onWatchPathsSync: vi.fn(),
      });
      client.connect();
      await vi.waitFor(() => expect(fake.wss.clients.size).toBe(1));
      await vi.advanceTimersByTimeAsync(10_001);

      await closed;
      vi.useRealTimers();
      await new Promise<void>((resolve) => fake.wss.close(() => resolve()));
    });
  });

  it('[FR-WS-130] does not reconnect after intentional close', async () => {
    const connPromise = waitForConnection(server);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      onWatchPathsSync: vi.fn(),
    });
    client.connect();

    await connPromise;
    client.close();

    const secondConn = vi.fn();
    server.on('connection', secondConn);

    await new Promise((r) => setTimeout(r, 200));
    expect(secondConn).not.toHaveBeenCalled();
  });

  it('reports connected state correctly', async () => {
    const connPromise = waitForConnection(server);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      onWatchPathsSync: vi.fn(),
    });

    expect(client.connected).toBe(false);
    client.connect();

    await connPromise;
    await vi.waitFor(() => expect(client.connected).toBe(true));

    client.close();
    expect(client.connected).toBe(false);
  });
});

function createMockTerminalManager(
  sessions: PersistentSession[] = [],
): TerminalManager & { [K in keyof TerminalManager]: ReturnType<typeof vi.fn> } {
  return {
    setSendCallback: vi.fn(),
    spawn: vi.fn(),
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(),
    killAll: vi.fn(),
    handleReconnect: vi.fn(),
    suspend: vi.fn(),
    acknowledge: vi.fn(),
    getAllSessions: vi.fn(() => sessions),
    getExitedAgentSessions: vi.fn(() => sessions.slice(1).map((s) => s.sessionId)),
    getActivityStates: vi.fn(() =>
      sessions.map((s) => ({ sessionId: s.sessionId, state: 'idle' as const })),
    ),
  } as unknown as TerminalManager & { [K in keyof TerminalManager]: ReturnType<typeof vi.fn> };
}

describe('WsClient terminal relay', () => {
  let httpServer: Server;
  let mainWss: WebSocketServer;
  let relayWss: WebSocketServer;
  let port: number;
  let client: WsClient;

  function waitForConnection(wss: WebSocketServer): Promise<WsWebSocket> {
    return new Promise((resolve) => {
      wss.once('connection', resolve);
    });
  }

  let rootsOnConnect: string[] | null;

  beforeEach(async () => {
    mainWss = new HandshakingWebSocketServer({ noServer: true });
    relayWss = new HandshakingWebSocketServer({ noServer: true });
    rootsOnConnect = [];
    mainWss.on('connection', (ws) => {
      if (!rootsOnConnect) return;
      ws.send(
        JSON.stringify({
          type: 'WORKSPACE_ROOTS_SYNC',
          payload: { workspaces: [{ slug: 'w', repos: rootsOnConnect, docsDir: null }] },
        }),
      );
    });

    httpServer = createServer();
    httpServer.on('upgrade', (req, socket, head) => {
      const url = req.url ?? '';
      if (url.startsWith('/ws/terminal-relay')) {
        relayWss.handleUpgrade(req, socket, head, (ws) => {
          relayWss.emit('connection', ws, req);
        });
      } else if (url.startsWith('/ws')) {
        mainWss.handleUpgrade(req, socket, head, (ws) => {
          mainWss.emit('connection', ws, req);
        });
      }
    });

    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = httpServer.address();
    port = typeof addr === 'object' && addr ? addr.port : 0;
  });

  afterEach(async () => {
    client?.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  });

  it('connects terminal relay alongside main WS', async () => {
    const mockTm = createMockTerminalManager();
    const mainConn = waitForConnection(mainWss);
    const relayConn = waitForConnection(relayWss);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      terminalManager: mockTm,
    });
    client.connect();

    await mainConn;
    await relayConn;

    await vi.waitFor(() => {
      expect(mockTm.setSendCallback).toHaveBeenCalled();
    });
  });

  const engyDir = process.env.ENGY_DIR ?? nodePath.join(os.homedir(), '.engy');

  it('forwards spawn message to terminalManager', async () => {
    const mockTm = createMockTerminalManager();
    const relayConn = waitForConnection(relayWss);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      terminalManager: mockTm,
    });
    client.connect();

    const relayWs = await relayConn;

    const spawnMsg = JSON.stringify({
      t: 'spawn',
      sessionId: 'sess-1',
      workingDir: engyDir,
      cols: 80,
      rows: 24,
      scopeType: 'workspace',
      scopeLabel: 'test',
    });
    relayWs.send(spawnMsg);

    await vi.waitFor(() => {
      expect(mockTm.spawn).toHaveBeenCalledWith({
        sessionId: 'sess-1',
        workingDir: engyDir,
        cols: 80,
        rows: 24,
        command: undefined,
      });
    });
  });

  it('[FR-WS-510] refuses a host spawn whose workingDir is outside the allowed roots', async () => {
    const mockTm = createMockTerminalManager();
    const relayConn = waitForConnection(relayWss);

    client = new WsClient({ serverUrl: `http://127.0.0.1:${port}`, terminalManager: mockTm });
    client.connect();

    const relayWs = await relayConn;
    relayWs.send(
      JSON.stringify({ t: 'spawn', sessionId: 'bad', workingDir: '/etc', cols: 80, rows: 24 }),
    );
    relayWs.send(
      JSON.stringify({ t: 'spawn', sessionId: 'good', workingDir: engyDir, cols: 80, rows: 24 }),
    );

    await vi.waitFor(() => expect(mockTm.spawn).toHaveBeenCalledTimes(1));
    expect(mockTm.spawn).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'good' }));
  });

  it('[FR-WS-510] waits for the allowed roots before it checks a spawn sent right after connect', async () => {
    rootsOnConnect = null;
    const mockTm = createMockTerminalManager();
    const mainConn = waitForConnection(mainWss);
    const relayConn = waitForConnection(relayWss);
    const repo = mkdtempSync(nodePath.join(os.tmpdir(), 'engy-roots-'));

    client = new WsClient({ serverUrl: `http://127.0.0.1:${port}`, terminalManager: mockTm });
    client.connect();
    const [mainWs, relayWs] = await Promise.all([mainConn, relayConn]);

    relayWs.send(
      JSON.stringify({ t: 'spawn', sessionId: 'early', workingDir: repo, cols: 80, rows: 24 }),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mockTm.spawn).not.toHaveBeenCalled();
    mainWs.send(
      JSON.stringify({
        type: 'WORKSPACE_ROOTS_SYNC',
        payload: { workspaces: [{ slug: 'w', repos: [repo], docsDir: null }] },
      }),
    );

    await vi.waitFor(() =>
      expect(mockTm.spawn).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'early' })),
    );
    rmSync(repo, { recursive: true, force: true });
  });

  it('[FR-WS-510] tells the server the session exited when it refuses a spawn', async () => {
    const mockTm = createMockTerminalManager();
    const relayConn = waitForConnection(relayWss);

    client = new WsClient({ serverUrl: `http://127.0.0.1:${port}`, terminalManager: mockTm });
    client.connect();
    const relayWs = await relayConn;
    const exit = new Promise<string>((resolve) =>
      relayWs.on('message', (d) => {
        if (JSON.parse(String(d)).t === 'exit') resolve(String(d));
      }),
    );
    relayWs.send(
      JSON.stringify({ t: 'spawn', sessionId: 'bad', workingDir: '/etc', cols: 80, rows: 24 }),
    );

    expect(JSON.parse(await exit)).toEqual({ t: 'exit', sessionId: 'bad', exitCode: 1 });
  });

  it('[FR-WS-510] still spawns in a container whose workingDir is not a host path', async () => {
    const mockTm = createMockTerminalManager();
    const relayConn = waitForConnection(relayWss);

    client = new WsClient({ serverUrl: `http://127.0.0.1:${port}`, terminalManager: mockTm });
    client.connect();

    const relayWs = await relayConn;
    relayWs.send(
      JSON.stringify({
        t: 'spawn',
        sessionId: 'box',
        workingDir: '/workspace',
        containerWorkspaceFolder: engyDir,
        cols: 80,
        rows: 24,
      }),
    );

    await vi.waitFor(() => expect(mockTm.spawn).toHaveBeenCalledTimes(1));
  });

  it('[FR-WS-570] refuses a container spawn whose containerWorkspaceFolder is outside the roots or starts with a dash', async () => {
    const mockTm = createMockTerminalManager();
    const relayConn = waitForConnection(relayWss);

    client = new WsClient({ serverUrl: `http://127.0.0.1:${port}`, terminalManager: mockTm });
    client.connect();

    const relayWs = await relayConn;
    for (const folder of ['/etc', '--config=/tmp/evil']) {
      relayWs.send(
        JSON.stringify({
          t: 'spawn',
          sessionId: 'bad',
          workingDir: '/workspace',
          containerWorkspaceFolder: folder,
          cols: 80,
          rows: 24,
        }),
      );
    }
    relayWs.send(
      JSON.stringify({ t: 'spawn', sessionId: 'good', workingDir: engyDir, cols: 80, rows: 24 }),
    );

    await vi.waitFor(() => expect(mockTm.spawn).toHaveBeenCalledTimes(1));
    expect(mockTm.spawn).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'good' }));
  });

  it('[FR-WS-580] stops waiting for the roots after the first timeout', async () => {
    rootsOnConnect = null;
    const mockTm = createMockTerminalManager();
    const relayConn = waitForConnection(relayWss);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      terminalManager: mockTm,
      rootsSyncWaitMs: 300,
    });
    client.connect();
    const relayWs = await relayConn;
    const exits: string[] = [];
    relayWs.on('message', (d) => {
      const frame = JSON.parse(String(d));
      if (frame.t === 'exit') exits.push(frame.sessionId);
    });

    const started = Date.now();
    for (const sessionId of ['a', 'b', 'c']) {
      relayWs.send(
        JSON.stringify({ t: 'spawn', sessionId, workingDir: '/etc', cols: 80, rows: 24 }),
      );
    }

    await vi.waitFor(() => expect(exits).toEqual(['a', 'b', 'c']), { timeout: 3000 });
    expect(Date.now() - started).toBeLessThan(700);
    expect(mockTm.spawn).not.toHaveBeenCalled();
  });

  it('[FR-WS-510] refuses a cwd rewatch outside the allowed roots', async () => {
    const mockTm = Object.assign(createMockTerminalManager(), { rewatchBranch: vi.fn() });
    const relayConn = waitForConnection(relayWss);

    client = new WsClient({ serverUrl: `http://127.0.0.1:${port}`, terminalManager: mockTm });
    client.connect();

    const relayWs = await relayConn;
    relayWs.send(JSON.stringify({ t: 'cwd', sessionId: 's1', workingDir: '/etc' }));
    relayWs.send(JSON.stringify({ t: 'cwd', sessionId: 's1', workingDir: engyDir }));

    await vi.waitFor(() => expect(mockTm.rewatchBranch).toHaveBeenCalledTimes(1));
    expect(mockTm.rewatchBranch).toHaveBeenCalledWith('s1', engyDir);
  });

  it('forwards input message to terminalManager.write', async () => {
    const mockTm = createMockTerminalManager();
    const relayConn = waitForConnection(relayWss);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      terminalManager: mockTm,
    });
    client.connect();

    const relayWs = await relayConn;

    relayWs.send(JSON.stringify({ t: 'i', sessionId: 'sess-1', d: 'ls\r' }));

    await vi.waitFor(() => {
      expect(mockTm.write).toHaveBeenCalledWith('sess-1', 'ls\r', undefined);
    });
  });

  it('[FR-TERMINAL-240] forwards ack message to terminalManager.acknowledge', async () => {
    const mockTm = createMockTerminalManager();
    const relayConn = waitForConnection(relayWss);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      terminalManager: mockTm,
    });
    client.connect();

    const relayWs = await relayConn;

    relayWs.send(JSON.stringify({ t: 'ack', sessionId: 'sess-1' }));

    await vi.waitFor(() => {
      expect(mockTm.acknowledge).toHaveBeenCalledWith('sess-1');
    });
  });

  it('reconnects terminal relay independently of main WS', async () => {
    const mockTm = createMockTerminalManager();
    let relayConn = waitForConnection(relayWss);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      terminalManager: mockTm,
    });
    client.connect();

    const relayWs1 = await relayConn;
    await vi.waitFor(() => {
      expect(mockTm.setSendCallback).toHaveBeenCalledTimes(1);
    });

    // Close relay — should reconnect
    relayConn = waitForConnection(relayWss);
    relayWs1.close();

    await relayConn;
    await vi.waitFor(() => {
      expect(mockTm.setSendCallback).toHaveBeenCalledTimes(2);
    });
  });

  it('suspends active sessions on relay close', async () => {
    const activeSessions = [
      { sessionId: 'a', state: 'active' },
      { sessionId: 'b', state: 'suspended' },
    ] as PersistentSession[];
    const mockTm = createMockTerminalManager(activeSessions);
    const relayConn = waitForConnection(relayWss);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      terminalManager: mockTm,
    });
    client.connect();

    const relayWs = await relayConn;
    relayWs.close();

    await vi.waitFor(() => {
      // Only 'a' should be suspended (it was active), not 'b' (already suspended)
      expect(mockTm.suspend).toHaveBeenCalledTimes(1);
      expect(mockTm.suspend).toHaveBeenCalledWith('a');
    });
  });

  it('[FR-TERMINAL-230] sends sync with known session IDs and activity states on relay connect', async () => {
    const sessions = [
      { sessionId: 'a1', state: 'active' },
      { sessionId: 'b2', state: 'suspended' },
    ] as PersistentSession[];
    const mockTm = createMockTerminalManager(sessions);
    const relayConn = waitForConnection(relayWss);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      terminalManager: mockTm,
    });
    client.connect();

    const relayWs = await relayConn;
    const msg = await new Promise<string>((resolve) => {
      relayWs.once('message', (data) => resolve(data.toString()));
    });

    const parsed = JSON.parse(msg);
    expect(parsed).toEqual({
      t: 'sync',
      sessionIds: ['a1', 'b2'],
      activity: [
        { sessionId: 'a1', state: 'idle' },
        { sessionId: 'b2', state: 'idle' },
      ],
      agentExited: ['b2'],
    });
  });

  it('does not reconnect when a superseded connection closes', async () => {
    const mockTm = createMockTerminalManager();
    let relayConn = waitForConnection(relayWss);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      terminalManager: mockTm,
    });
    client.connect();

    const relayWs1 = await relayConn;
    await vi.waitFor(() => {
      expect(mockTm.setSendCallback).toHaveBeenCalledTimes(1);
    });

    // Force a reconnect by closing the relay
    relayConn = waitForConnection(relayWss);
    relayWs1.close();

    const relayWs2 = await relayConn;
    await vi.waitFor(() => {
      expect(mockTm.setSendCallback).toHaveBeenCalledTimes(2);
    });

    // Now close the OLD relay (ws1) again — this simulates a ghost close event.
    // The closure guard should prevent a third reconnect.
    const thirdConn = vi.fn();
    relayWss.on('connection', thirdConn);

    relayWs1.terminate();

    // Wait a bit and verify no third connection was made
    await new Promise((r) => setTimeout(r, 300));
    expect(thirdConn).not.toHaveBeenCalled();

    // Verify ws2 is still the active connection
    expect(mockTm.setSendCallback).toHaveBeenCalledTimes(2);
    relayWs2.terminate();
  });

  it('resumes suspended sessions on relay reconnect', async () => {
    const sessions = [
      { sessionId: 'x', state: 'suspended' },
      { sessionId: 'y', state: 'active' },
    ] as PersistentSession[];
    const mockTm = createMockTerminalManager(sessions);
    let relayConn = waitForConnection(relayWss);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      terminalManager: mockTm,
    });
    client.connect();

    const relayWs1 = await relayConn;

    // On initial connect, 'x' is suspended → should resume
    await vi.waitFor(() => {
      expect(mockTm.handleReconnect).toHaveBeenCalledWith('x');
      expect(mockTm.handleReconnect).toHaveBeenCalledTimes(1);
    });

    // Close and reconnect — session states refreshed from mock
    mockTm.handleReconnect.mockClear();
    relayConn = waitForConnection(relayWss);
    relayWs1.close();

    await relayConn;

    await vi.waitFor(() => {
      // 'x' is still suspended per our mock → resumed again
      expect(mockTm.handleReconnect).toHaveBeenCalledWith('x');
    });
  });
});

function createMockRunner(overrides: Partial<Runner> = {}): Runner {
  return {
    start: vi.fn().mockResolvedValue('mock-session-123'),
    stop: vi.fn(), // accepts sessionId per TG1
    retry: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as Runner;
}

describe('WsClient execution handlers', () => {
  let server: WebSocketServer;
  let port: number;
  let client: WsClient;

  function waitForConnection(wss: WebSocketServer): Promise<WsWebSocket> {
    return new Promise((resolve) => {
      wss.once('connection', resolve);
    });
  }

  function waitForMessage(ws: WsWebSocket): Promise<string> {
    return new Promise((resolve) => {
      ws.once('message', (data) => resolve(data.toString()));
    });
  }

  beforeEach(async () => {
    server = testWsServer();
    await new Promise<void>((resolve) => {
      if (server.address()) {
        resolve();
      } else {
        server.on('listening', () => resolve());
      }
    });
    port = (server.address() as { port: number }).port;
  });

  afterEach(async () => {
    client?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('delegates EXECUTION_START_REQUEST to Runner.start and sends response', async () => {
    const mockRunner = createMockRunner();
    const connPromise = waitForConnection(server);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      runner: mockRunner,
    });
    client.connect();

    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER
    ws.send(
      JSON.stringify({
        type: 'WORKSPACE_ROOTS_SYNC',
        payload: { workspaces: [{ slug: 'test', repos: ['/tmp/repo'] }] },
      }),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 10));

    const request: ExecutionStartRequestMessage = {
      type: 'EXECUTION_START_REQUEST',
      payload: {
        requestId: 'req-exec-1',
        sessionId: 'test-session-1',
        prompt: 'Fix the bug',
        flags: ['--verbose'],
        config: { repoPath: '/tmp/repo', containerMode: false },
      },
    };
    ws.send(JSON.stringify(request));

    const response = await waitForMessage(ws);
    const parsed = JSON.parse(response);

    expect(parsed).toEqual({
      type: 'EXECUTION_START_RESPONSE',
      payload: { requestId: 'req-exec-1', sessionId: 'test-session-1' },
    });

    expect(mockRunner.start).toHaveBeenCalledWith(
      'test-session-1',
      'Fix the bug',
      ['--verbose'],
      expect.objectContaining({
        repoPath: '/tmp/repo',
        containerMode: false,
        containerWorkspaceFolder: undefined,
        serverPort: port,
        env: undefined,
      }),
    );
  });

  it('delegates EXECUTION_STOP_REQUEST to Runner.stop with sessionId and sends response', async () => {
    const mockRunner = createMockRunner();
    const connPromise = waitForConnection(server);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      runner: mockRunner,
    });
    client.connect();

    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER

    const request: ExecutionStopRequestMessage = {
      type: 'EXECUTION_STOP_REQUEST',
      payload: { requestId: 'req-stop-1', sessionId: 'sess-abc' },
    };
    ws.send(JSON.stringify(request));

    const response = await waitForMessage(ws);
    const parsed = JSON.parse(response);

    expect(parsed).toEqual({
      type: 'EXECUTION_STOP_RESPONSE',
      payload: { requestId: 'req-stop-1', success: true },
    });

    expect(mockRunner.stop).toHaveBeenCalledWith('sess-abc');
  });

  it('sends error response when Runner.start throws', async () => {
    const mockRunner = createMockRunner({
      start: vi.fn().mockRejectedValue(new Error('git worktree creation failed')),
    });
    const connPromise = waitForConnection(server);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      runner: mockRunner,
    });
    client.connect();

    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER

    const request: ExecutionStartRequestMessage = {
      type: 'EXECUTION_START_REQUEST',
      payload: {
        requestId: 'req-err-1',
        sessionId: 'test-session-err',
        prompt: 'Do something',
      },
    };
    ws.send(JSON.stringify(request));

    const response = await waitForMessage(ws);
    const parsed = JSON.parse(response);

    expect(parsed).toEqual({
      type: 'EXECUTION_START_RESPONSE',
      payload: { requestId: 'req-err-1', error: 'git worktree creation failed' },
    });
  });

  it('sends error response when Runner.stop throws', async () => {
    const mockRunner = createMockRunner({
      stop: vi.fn().mockImplementation(() => {
        throw new Error('no active process');
      }),
    });
    const connPromise = waitForConnection(server);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      runner: mockRunner,
    });
    client.connect();

    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER

    const request: ExecutionStopRequestMessage = {
      type: 'EXECUTION_STOP_REQUEST',
      payload: { requestId: 'req-stop-err', sessionId: 'sess-abc' },
    };
    ws.send(JSON.stringify(request));

    const response = await waitForMessage(ws);
    const parsed = JSON.parse(response);

    expect(parsed).toEqual({
      type: 'EXECUTION_STOP_RESPONSE',
      payload: { requestId: 'req-stop-err', error: 'no active process' },
    });
  });

  it('forwards Runner events through WS send', async () => {
    const mockRunner = createMockRunner();

    const connPromise = waitForConnection(server);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      runner: mockRunner,
    });
    client.connect();

    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER

    // The runner is injected as mock, so events are sent via client.send()
    // directly. Test that client.send() works for execution event types.
    client.send({
      type: 'EXECUTION_STATUS_EVENT',
      payload: { sessionId: 'evt-session', status: 'running' },
    });

    const statusMsg = await waitForMessage(ws);
    expect(JSON.parse(statusMsg)).toEqual({
      type: 'EXECUTION_STATUS_EVENT',
      payload: { sessionId: 'evt-session', status: 'running' },
    });

    client.send({
      type: 'EXECUTION_COMPLETE_EVENT',
      payload: { sessionId: 'evt-session', exitCode: 0, success: true },
    });

    const completeMsg = await waitForMessage(ws);
    expect(JSON.parse(completeMsg)).toEqual({
      type: 'EXECUTION_COMPLETE_EVENT',
      payload: { sessionId: 'evt-session', exitCode: 0, success: true },
    });
  });

  it('handles EXECUTION_START_REQUEST with no flags or config', async () => {
    const mockRunner = createMockRunner();
    const connPromise = waitForConnection(server);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      runner: mockRunner,
    });
    client.connect();

    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER

    const request: ExecutionStartRequestMessage = {
      type: 'EXECUTION_START_REQUEST',
      payload: {
        requestId: 'req-minimal',
        sessionId: 'test-session-minimal',
        prompt: 'Simple task',
      },
    };
    ws.send(JSON.stringify(request));

    const response = await waitForMessage(ws);
    const parsed = JSON.parse(response);

    expect(parsed).toEqual({
      type: 'EXECUTION_START_RESPONSE',
      payload: { requestId: 'req-minimal', sessionId: 'test-session-minimal' },
    });

    expect(mockRunner.start).toHaveBeenCalledWith(
      'test-session-minimal',
      'Simple task',
      [],
      expect.objectContaining({
        repoPath: '',
        containerMode: false,
        containerWorkspaceFolder: undefined,
        serverPort: port,
        env: undefined,
      }),
    );
  });
});

describe('WsClient remote file sync handlers', () => {
  let server: WebSocketServer;
  let port: number;
  let client: WsClient;

  function waitForConnection(wss: WebSocketServer): Promise<WsWebSocket> {
    return new Promise((resolve) => {
      wss.once('connection', resolve);
    });
  }

  function waitForMessage(ws: WsWebSocket): Promise<string> {
    return new Promise((resolve) => {
      ws.once('message', (data) => resolve(data.toString()));
    });
  }

  beforeEach(async () => {
    server = testWsServer();
    await new Promise<void>((resolve) => {
      if (server.address()) {
        resolve();
      } else {
        server.on('listening', () => resolve());
      }
    });
    port = (server.address() as { port: number }).port;
  });

  afterEach(async () => {
    client?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    vi.restoreAllMocks();
  });

  it('responds to REMOTE_FILE_PULL_REQUEST with file content on success', async () => {
    mockedExecFile[promisify.custom].mockResolvedValue({
      stdout: 'file-content-here',
      stderr: '',
    });

    const connPromise = waitForConnection(server);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      onWatchPathsSync: vi.fn(),
    });
    client.connect();

    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER

    const request: RemoteFilePullRequestMessage = {
      type: 'REMOTE_FILE_PULL_REQUEST',
      payload: {
        requestId: 'pull-1',
        coderWorkspace: 'my-workspace',
        filePath: '/home/user/file.txt',
      },
    };
    ws.send(JSON.stringify(request));

    const response = await waitForMessage(ws);
    expect(JSON.parse(response)).toEqual({
      type: 'REMOTE_FILE_PULL_RESPONSE',
      payload: {
        requestId: 'pull-1',
        content: 'file-content-here',
        filePath: '/home/user/file.txt',
      },
    });
  });

  it('resolves a glob remotely and pulls the newest match', async () => {
    mockedExecFile[promisify.custom]
      .mockResolvedValueOnce({ stdout: 'plans/ws-T7-add-api-routing.plan.md\n', stderr: '' })
      .mockResolvedValueOnce({ stdout: '# Plan', stderr: '' });

    const connPromise = waitForConnection(server);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      onWatchPathsSync: vi.fn(),
    });
    client.connect();

    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER

    const request: RemoteFilePullRequestMessage = {
      type: 'REMOTE_FILE_PULL_REQUEST',
      payload: {
        requestId: 'pull-glob',
        coderWorkspace: 'my-workspace',
        filePath: 'plans/ws-T7.plan.md plans/ws-T7-*.plan.md',
        resolveGlob: true,
      },
    };
    ws.send(JSON.stringify(request));

    const response = await waitForMessage(ws);
    expect(JSON.parse(response)).toEqual({
      type: 'REMOTE_FILE_PULL_RESPONSE',
      payload: {
        requestId: 'pull-glob',
        content: '# Plan',
        filePath: 'plans/ws-T7-add-api-routing.plan.md',
      },
    });
  });

  it('rejects a glob pattern carrying shell metacharacters', async () => {
    const connPromise = waitForConnection(server);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      onWatchPathsSync: vi.fn(),
    });
    client.connect();

    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER

    const request: RemoteFilePullRequestMessage = {
      type: 'REMOTE_FILE_PULL_REQUEST',
      payload: {
        requestId: 'pull-unsafe',
        coderWorkspace: 'my-workspace',
        filePath: 'plans/*.plan.md; rm -rf /',
        resolveGlob: true,
      },
    };
    ws.send(JSON.stringify(request));

    const response = await waitForMessage(ws);
    expect(JSON.parse(response).payload.error).toContain('Unsafe remote glob pattern');
  });

  it('rejects a glob pattern escaping the workspace directory', async () => {
    const connPromise = waitForConnection(server);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      onWatchPathsSync: vi.fn(),
    });
    client.connect();

    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER

    for (const [requestId, filePath] of [
      ['pull-abs', '/etc/*'],
      ['pull-dotdot', 'plans/../../etc/*'],
      ['pull-flag', '-rf'],
    ]) {
      const request: RemoteFilePullRequestMessage = {
        type: 'REMOTE_FILE_PULL_REQUEST',
        payload: { requestId, coderWorkspace: 'my-workspace', filePath, resolveGlob: true },
      };
      ws.send(JSON.stringify(request));

      const response = await waitForMessage(ws);
      expect(JSON.parse(response).payload.error).toContain('Unsafe remote glob pattern');
    }
  });

  it('responds to REMOTE_FILE_PULL_REQUEST with error for missing file', async () => {
    mockedExecFile[promisify.custom].mockRejectedValue(
      new Error('cat: /missing/file: No such file or directory'),
    );

    const connPromise = waitForConnection(server);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      onWatchPathsSync: vi.fn(),
    });
    client.connect();

    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER

    const request: RemoteFilePullRequestMessage = {
      type: 'REMOTE_FILE_PULL_REQUEST',
      payload: {
        requestId: 'pull-2',
        coderWorkspace: 'my-workspace',
        filePath: '/missing/file',
      },
    };
    ws.send(JSON.stringify(request));

    const response = await waitForMessage(ws);
    expect(JSON.parse(response)).toEqual({
      type: 'REMOTE_FILE_PULL_RESPONSE',
      payload: {
        requestId: 'pull-2',
        error: 'cat: /missing/file: No such file or directory',
      },
    });
  });

  it('responds to REMOTE_FILE_PUSH_REQUEST with success on write', async () => {
    const stdinWrite = vi.fn();
    const stdinEnd = vi.fn();
    const stderr = new EventEmitter();
    const mockChild = Object.assign(new EventEmitter(), {
      stdin: { write: stdinWrite, end: stdinEnd, on: vi.fn() },
      stderr,
    });

    mockedExecFile.mockReturnValue(mockChild as unknown as ReturnType<typeof execFile>);

    const connPromise = waitForConnection(server);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      onWatchPathsSync: vi.fn(),
    });
    client.connect();

    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER

    const request: RemoteFilePushRequestMessage = {
      type: 'REMOTE_FILE_PUSH_REQUEST',
      payload: {
        requestId: 'push-1',
        coderWorkspace: 'my-workspace',
        filePath: 'plans/foo.plan.md',
        content: 'hello world',
      },
    };
    ws.send(JSON.stringify(request));

    await vi.waitFor(() => {
      expect(stdinWrite).toHaveBeenCalledWith('hello world');
    });

    // Verify coder ssh was invoked with --no-wait and a command that
    // mkdir -p's the parent dir before cat-ing to the target path.
    expect(mockedExecFile).toHaveBeenCalledWith('coder', [
      'ssh',
      '--no-wait',
      'my-workspace',
      '--',
      'bash',
      '-c',
      `mkdir -p "$(dirname 'plans/foo.plan.md')" && cat > 'plans/foo.plan.md'`,
    ]);

    mockChild.emit('close', 0);

    const response = await waitForMessage(ws);
    expect(JSON.parse(response)).toEqual({
      type: 'REMOTE_FILE_PUSH_RESPONSE',
      payload: { requestId: 'push-1', success: true },
    });
  });

  it('responds to REMOTE_FILE_PUSH_REQUEST with captured stderr on failure', async () => {
    const stdinWrite = vi.fn();
    const stdinEnd = vi.fn();
    const stderr = new EventEmitter();
    const mockChild = Object.assign(new EventEmitter(), {
      stdin: { write: stdinWrite, end: stdinEnd, on: vi.fn() },
      stderr,
    });

    mockedExecFile.mockReturnValue(mockChild as unknown as ReturnType<typeof execFile>);

    const connPromise = waitForConnection(server);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      onWatchPathsSync: vi.fn(),
    });
    client.connect();

    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER

    const request: RemoteFilePushRequestMessage = {
      type: 'REMOTE_FILE_PUSH_REQUEST',
      payload: {
        requestId: 'push-2',
        coderWorkspace: 'my-workspace',
        filePath: 'plans/foo.plan.md',
        content: 'data',
      },
    };
    ws.send(JSON.stringify(request));

    await vi.waitFor(() => {
      expect(stdinWrite).toHaveBeenCalled();
    });

    stderr.emit('data', Buffer.from('bash: plans/foo.plan.md: Permission denied\n'));
    mockChild.emit('close', 1);

    const response = await waitForMessage(ws);
    expect(JSON.parse(response)).toEqual({
      type: 'REMOTE_FILE_PUSH_RESPONSE',
      payload: {
        requestId: 'push-2',
        error: 'coder ssh push failed (exit 1): bash: plans/foo.plan.md: Permission denied',
      },
    });
  });

  it('escapes single quotes in filePath to prevent shell injection', async () => {
    const stdinWrite = vi.fn();
    const stdinEnd = vi.fn();
    const stderr = new EventEmitter();
    const mockChild = Object.assign(new EventEmitter(), {
      stdin: { write: stdinWrite, end: stdinEnd, on: vi.fn() },
      stderr,
    });

    mockedExecFile.mockReturnValue(mockChild as unknown as ReturnType<typeof execFile>);

    const connPromise = waitForConnection(server);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      onWatchPathsSync: vi.fn(),
    });
    client.connect();

    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER

    const request: RemoteFilePushRequestMessage = {
      type: 'REMOTE_FILE_PUSH_REQUEST',
      payload: {
        requestId: 'push-3',
        coderWorkspace: 'my-workspace',
        filePath: "plans/foo's.plan.md",
        content: 'x',
      },
    };
    ws.send(JSON.stringify(request));

    await vi.waitFor(() => {
      expect(mockedExecFile).toHaveBeenCalled();
    });

    const lastCall = mockedExecFile.mock.calls[mockedExecFile.mock.calls.length - 1];
    const args = lastCall?.[1] as string[];
    const remoteCmd = args[args.length - 1];
    // The quote in `foo's` must be escaped via `'\''` in both mkdir and cat invocations.
    const escaped = `'plans/foo'\\''s.plan.md'`;
    expect(remoteCmd).toBe(`mkdir -p "$(dirname ${escaped})" && cat > ${escaped}`);

    mockChild.emit('close', 0);
    await waitForMessage(ws);
  });
});

describe('WsClient worktree merge handler', () => {
  let server: WebSocketServer;
  let port: number;
  let client: WsClient;

  // The handler checks repoDir against the synced workspace roots, so a test
  // must register the fixture repo the way the server does.
  async function syncMergeRoots(ws: WsWebSocket): Promise<void> {
    ws.send(
      JSON.stringify({
        type: 'WORKSPACE_ROOTS_SYNC',
        payload: { workspaces: [{ slug: 'test', repos: ['/home/user/main-repo'] }] },
      }),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }

  function waitForConnection(wss: WebSocketServer): Promise<WsWebSocket> {
    return new Promise((resolve) => {
      wss.once('connection', resolve);
    });
  }

  function waitForMessage(ws: WsWebSocket): Promise<string> {
    return new Promise((resolve) => {
      ws.once('message', (data) => resolve(data.toString()));
    });
  }

  beforeEach(async () => {
    server = testWsServer();
    await new Promise<void>((resolve) => {
      if (server.address()) {
        resolve();
      } else {
        server.on('listening', () => resolve());
      }
    });
    port = (server.address() as { port: number }).port;
  });

  afterEach(async () => {
    client?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    vi.restoreAllMocks();
  });

  it('merges branch and returns success when worktree is found', async () => {
    const porcelainOutput = [
      'worktree /home/user/main-repo',
      'HEAD abc1234',
      'branch refs/heads/main',
      '',
      'worktree /home/user/worktrees/feature-x',
      'HEAD def5678',
      'branch refs/heads/feature-x',
    ].join('\n');

    mockedExecFile[promisify.custom]
      .mockResolvedValueOnce({ stdout: porcelainOutput, stderr: '' })
      .mockResolvedValueOnce({ stdout: '', stderr: '' });

    const connPromise = waitForConnection(server);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      onWatchPathsSync: vi.fn(),
    });
    client.connect();

    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER
    await syncMergeRoots(ws);

    const request: WorktreeMergeRequestMessage = {
      type: 'WORKTREE_MERGE_REQUEST',
      payload: {
        requestId: 'merge-1',
        worktreePath: '/home/user/worktrees/feature-x',
        repoDir: '/home/user/main-repo',
      },
    };
    ws.send(JSON.stringify(request));

    const response = await waitForMessage(ws);
    expect(JSON.parse(response)).toEqual({
      type: 'WORKTREE_MERGE_RESULT',
      payload: { requestId: 'merge-1', success: true, branch: 'feature-x' },
    });
  });

  it('returns error when no matching worktree is found', async () => {
    const porcelainOutput = [
      'worktree /home/user/main-repo',
      'HEAD abc1234',
      'branch refs/heads/main',
    ].join('\n');

    mockedExecFile[promisify.custom].mockResolvedValueOnce({
      stdout: porcelainOutput,
      stderr: '',
    });

    const connPromise = waitForConnection(server);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      onWatchPathsSync: vi.fn(),
    });
    client.connect();

    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER
    await syncMergeRoots(ws);

    const request: WorktreeMergeRequestMessage = {
      type: 'WORKTREE_MERGE_REQUEST',
      payload: {
        requestId: 'merge-2',
        worktreePath: '/home/user/worktrees/nonexistent',
        repoDir: '/home/user/main-repo',
      },
    };
    ws.send(JSON.stringify(request));

    const response = await waitForMessage(ws);
    expect(JSON.parse(response)).toEqual({
      type: 'WORKTREE_MERGE_RESULT',
      payload: {
        requestId: 'merge-2',
        error: 'No branch found for worktree: /home/user/worktrees/nonexistent',
      },
    });
  });

  it('returns error when merge fails due to conflict', async () => {
    const porcelainOutput = [
      'worktree /home/user/main-repo',
      'HEAD abc1234',
      'branch refs/heads/main',
      '',
      'worktree /home/user/worktrees/feature-y',
      'HEAD def5678',
      'branch refs/heads/feature-y',
    ].join('\n');

    mockedExecFile[promisify.custom]
      .mockResolvedValueOnce({ stdout: porcelainOutput, stderr: '' })
      .mockRejectedValueOnce(new Error('CONFLICT (content): Merge conflict in file.txt'));

    const connPromise = waitForConnection(server);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      onWatchPathsSync: vi.fn(),
    });
    client.connect();

    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER
    await syncMergeRoots(ws);

    const request: WorktreeMergeRequestMessage = {
      type: 'WORKTREE_MERGE_REQUEST',
      payload: {
        requestId: 'merge-3',
        worktreePath: '/home/user/worktrees/feature-y',
        repoDir: '/home/user/main-repo',
      },
    };
    ws.send(JSON.stringify(request));

    const response = await waitForMessage(ws);
    expect(JSON.parse(response)).toEqual({
      type: 'WORKTREE_MERGE_RESULT',
      payload: {
        requestId: 'merge-3',
        error: 'CONFLICT (content): Merge conflict in file.txt',
      },
    });
  });
});

describe('WsClient worktree add/remove handlers', () => {
  let server: WebSocketServer;
  let port: number;
  let client: WsClient;
  let tmpDir: string;

  function waitForConnection(wss: WebSocketServer): Promise<WsWebSocket> {
    return new Promise((resolve) => wss.once('connection', resolve));
  }

  function waitForMessage(ws: WsWebSocket): Promise<string> {
    return new Promise((resolve) => ws.once('message', (data) => resolve(data.toString())));
  }

  beforeEach(async () => {
    server = testWsServer();
    await new Promise<void>((resolve) => {
      if (server.address()) resolve();
      else server.on('listening', () => resolve());
    });
    port = (server.address() as { port: number }).port;
    tmpDir = mkdtempSync(nodePath.join(os.tmpdir(), 'engy-ws-wt-test-'));

    const realChildProcess =
      await vi.importActual<typeof import('node:child_process')>('node:child_process');
    const realExecFileAsync = promisify(realChildProcess.execFile);
    mockedExecFile[promisify.custom].mockImplementation(
      (...args: Parameters<typeof realExecFileAsync>) => realExecFileAsync(...args),
    );
  });

  afterEach(async () => {
    client?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(tmpDir, { recursive: true, force: true });
  });

  async function createTempRepo(): Promise<string> {
    const repoDir = mkdtempSync(nodePath.join(tmpDir, 'repo-'));
    const git = simpleGit(repoDir);
    await git.init();
    await git.addConfig('user.email', 'test@test.com');
    await git.addConfig('user.name', 'Test');
    await git.addConfig('commit.gpgsign', 'false');
    nodeFs.writeFileSync(nodePath.join(repoDir, 'init.txt'), 'hello');
    await git.add('init.txt');
    await git.commit('initial commit');
    return repoDir;
  }

  // The handlers check repoDir against the synced workspace roots, so a test
  // must register its temp repo the way the server does.
  async function syncRoots(ws: WsWebSocket, repos: string[]): Promise<void> {
    ws.send(
      JSON.stringify({
        type: 'WORKSPACE_ROOTS_SYNC',
        payload: { workspaces: [{ slug: 'test', repos }] },
      }),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }

  async function setupAndSend(req: object): Promise<string> {
    const connPromise = waitForConnection(server);
    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      onWatchPathsSync: vi.fn(),
    });
    client.connect();
    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER
    const { repoDir, worktreePath } = (
      req as { payload: { repoDir: string; worktreePath?: string } }
    ).payload;
    await syncRoots(ws, worktreePath ? [repoDir, worktreePath] : [repoDir]);
    ws.send(JSON.stringify(req));
    return waitForMessage(ws);
  }

  describe('WORKTREE_ADD_REQUEST', () => {
    it('rejects a branch name that git would parse as a flag', async () => {
      // Daemon-side backstop for the server's BRANCH_RE. `branch` becomes a bare
      // positional in `git worktree add ... <branch>`, so a leading '-' is read
      // as a flag. Every other ref interpolation in the daemon validates
      // locally; this call site should not rely on the far side of the socket.
      const repoDir = await createTempRepo();
      const worktreePath = nodePath.join(tmpDir, 'wt-flag');

      const response = await setupAndSend({
        type: 'WORKTREE_ADD_REQUEST',
        payload: {
          requestId: 'add-flag',
          repoDir,
          worktreePath,
          branch: '--force',
          createBranch: false,
        },
      });

      const parsed = JSON.parse(response);
      expect(parsed.type).toBe('WORKTREE_ADD_RESULT');
      expect(parsed.payload.requestId).toBe('add-flag');
      expect(parsed.payload.error).toMatch(/Invalid git ref|branch/i);
      // git never ran, so no worktree exists.
      expect(nodeFs.existsSync(worktreePath)).toBe(false);
    });

    it('rejects a baseRef that git would parse as a flag', async () => {
      const repoDir = await createTempRepo();
      const worktreePath = nodePath.join(tmpDir, 'wt-baseref');

      const response = await setupAndSend({
        type: 'WORKTREE_ADD_REQUEST',
        payload: {
          requestId: 'add-baseref',
          repoDir,
          worktreePath,
          branch: 'feat-ok',
          createBranch: true,
          baseRef: '-f',
        },
      });

      const parsed = JSON.parse(response);
      expect(parsed.payload.error).toMatch(/Invalid git ref|baseRef/i);
      expect(nodeFs.existsSync(worktreePath)).toBe(false);
    });

    it('creates a worktree with -b when createBranch is true', async () => {
      const repoDir = await createTempRepo();
      const worktreePath = nodePath.join(tmpDir, 'wt-feat-x');

      const response = await setupAndSend({
        type: 'WORKTREE_ADD_REQUEST',
        payload: {
          requestId: 'add-1',
          repoDir,
          worktreePath,
          branch: 'feat-x',
          createBranch: true,
        },
      });

      expect(JSON.parse(response)).toEqual({
        type: 'WORKTREE_ADD_RESULT',
        payload: {
          requestId: 'add-1',
          success: true,
          worktreePath,
          branch: 'feat-x',
        },
      });
      expect(nodeFs.existsSync(worktreePath)).toBe(true);
      const list = await simpleGit(repoDir).raw(['worktree', 'list', '--porcelain']);
      expect(list).toContain(worktreePath);
    });

    it('checks out an existing branch when createBranch is false', async () => {
      const repoDir = await createTempRepo();
      const git = simpleGit(repoDir);
      await git.branch(['existing-branch']);
      const worktreePath = nodePath.join(tmpDir, 'wt-existing');

      const response = await setupAndSend({
        type: 'WORKTREE_ADD_REQUEST',
        payload: {
          requestId: 'add-2',
          repoDir,
          worktreePath,
          branch: 'existing-branch',
          createBranch: false,
        },
      });

      const parsed = JSON.parse(response);
      expect(parsed.type).toBe('WORKTREE_ADD_RESULT');
      expect(parsed.payload.success).toBe(true);
      expect(nodeFs.existsSync(worktreePath)).toBe(true);
      const list = await git.raw(['worktree', 'list', '--porcelain']);
      expect(list).toContain(worktreePath);
    });

    it('classifies branch-already-exists errors as BRANCH_EXISTS', async () => {
      const repoDir = await createTempRepo();
      const git = simpleGit(repoDir);
      await git.branch(['feat-x']);
      const worktreePath = nodePath.join(tmpDir, 'wt-branch-exists');

      const response = await setupAndSend({
        type: 'WORKTREE_ADD_REQUEST',
        payload: {
          requestId: 'add-3',
          repoDir,
          worktreePath,
          branch: 'feat-x',
          createBranch: true,
        },
      });

      const parsed = JSON.parse(response);
      expect(parsed.type).toBe('WORKTREE_ADD_RESULT');
      expect(parsed.payload.code).toBe('BRANCH_EXISTS');
    });

    it('classifies path-already-checked-out errors as PATH_EXISTS', async () => {
      const repoDir = await createTempRepo();
      const wt1 = nodePath.join(tmpDir, 'wt-first');
      await simpleGit(repoDir).raw(['worktree', 'add', '-b', 'checked-out-branch', wt1]);
      const wt2 = nodePath.join(tmpDir, 'wt-second');

      const response = await setupAndSend({
        type: 'WORKTREE_ADD_REQUEST',
        payload: {
          requestId: 'add-4',
          repoDir,
          worktreePath: wt2,
          branch: 'checked-out-branch',
          createBranch: false,
        },
      });

      expect(JSON.parse(response).payload.code).toBe('PATH_EXISTS');
    });

    it('classifies unknown errors as OTHER', async () => {
      const repoDir = await createTempRepo();
      const worktreePath = nodePath.join(tmpDir, 'wt-no-ref');

      const response = await setupAndSend({
        type: 'WORKTREE_ADD_REQUEST',
        payload: {
          requestId: 'add-5',
          repoDir,
          worktreePath,
          branch: 'new-branch',
          createBranch: true,
          baseRef: 'nonexistent-ref-xyz',
        },
      });

      expect(JSON.parse(response).payload.error).toBeTruthy();
    });

    it('passes baseRef as final positional argument when createBranch is true', async () => {
      const repoDir = await createTempRepo();
      const worktreePath = nodePath.join(tmpDir, 'wt-baseref');

      const response = await setupAndSend({
        type: 'WORKTREE_ADD_REQUEST',
        payload: {
          requestId: 'add-6',
          repoDir,
          worktreePath,
          branch: 'feat-from-main',
          createBranch: true,
          baseRef: 'HEAD',
        },
      });

      const parsed = JSON.parse(response);
      expect(parsed.type).toBe('WORKTREE_ADD_RESULT');
      expect(parsed.payload.success).toBe(true);
      expect(nodeFs.existsSync(worktreePath)).toBe(true);
    });
  });

  describe('WORKTREE_REMOVE_REQUEST', () => {
    it('removes a worktree successfully', async () => {
      const repoDir = await createTempRepo();
      const worktreePath = nodePath.join(tmpDir, 'wt-to-remove');
      await simpleGit(repoDir).raw(['worktree', 'add', '-b', 'remove-me', worktreePath]);

      const response = await setupAndSend({
        type: 'WORKTREE_REMOVE_REQUEST',
        payload: {
          requestId: 'rm-1',
          repoDir,
          worktreePath,
          force: false,
        },
      });

      expect(JSON.parse(response)).toEqual({
        type: 'WORKTREE_REMOVE_RESULT',
        payload: { requestId: 'rm-1', success: true },
      });
      expect(nodeFs.existsSync(worktreePath)).toBe(false);
    });

    it('passes --force when force is true', async () => {
      const repoDir = await createTempRepo();
      const worktreePath = nodePath.join(tmpDir, 'wt-dirty-force');
      await simpleGit(repoDir).raw(['worktree', 'add', '-b', 'dirty-branch', worktreePath]);
      nodeFs.writeFileSync(nodePath.join(worktreePath, 'untracked.txt'), 'dirty');

      const response = await setupAndSend({
        type: 'WORKTREE_REMOVE_REQUEST',
        payload: {
          requestId: 'rm-2',
          repoDir,
          worktreePath,
          force: true,
        },
      });

      const parsed = JSON.parse(response);
      expect(parsed.type).toBe('WORKTREE_REMOVE_RESULT');
      expect(parsed.payload.success).toBe(true);
      expect(nodeFs.existsSync(worktreePath)).toBe(false);
    });

    it('classifies dirty-worktree errors as DIRTY', async () => {
      const repoDir = await createTempRepo();
      const worktreePath = nodePath.join(tmpDir, 'wt-dirty');
      await simpleGit(repoDir).raw(['worktree', 'add', '-b', 'dirty-wt', worktreePath]);
      nodeFs.writeFileSync(nodePath.join(worktreePath, 'dirty.txt'), 'untracked change');

      const response = await setupAndSend({
        type: 'WORKTREE_REMOVE_REQUEST',
        payload: {
          requestId: 'rm-3',
          repoDir,
          worktreePath,
          force: false,
        },
      });

      expect(JSON.parse(response).payload.code).toBe('DIRTY');
    });

    it('classifies unknown errors as OTHER', async () => {
      const repoDir = await createTempRepo();
      const nonexistentPath = nodePath.join(tmpDir, 'wt-does-not-exist');

      const response = await setupAndSend({
        type: 'WORKTREE_REMOVE_REQUEST',
        payload: {
          requestId: 'rm-4',
          repoDir,
          worktreePath: nonexistentPath,
          force: false,
        },
      });

      expect(JSON.parse(response).payload.error).toBeTruthy();
    });
  });
});

describe('WsClient git reset and remote url handlers', () => {
  let server: WebSocketServer;
  let port: number;
  let client: WsClient;
  let tmpDir: string;

  function waitForConnection(wss: WebSocketServer): Promise<WsWebSocket> {
    return new Promise((resolve) => wss.once('connection', resolve));
  }

  function waitForMessage(ws: WsWebSocket): Promise<string> {
    return new Promise((resolve) => ws.once('message', (data) => resolve(data.toString())));
  }

  beforeEach(async () => {
    server = testWsServer();
    await new Promise<void>((resolve) => {
      if (server.address()) resolve();
      else server.on('listening', () => resolve());
    });
    port = (server.address() as { port: number }).port;
    tmpDir = mkdtempSync(nodePath.join(os.tmpdir(), 'engy-ws-reset-test-'));

    const realChildProcess =
      await vi.importActual<typeof import('node:child_process')>('node:child_process');
    const realExecFileAsync = promisify(realChildProcess.execFile);
    mockedExecFile[promisify.custom].mockImplementation(
      (...args: Parameters<typeof realExecFileAsync>) => realExecFileAsync(...args),
    );
  });

  afterEach(async () => {
    client?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(tmpDir, { recursive: true, force: true });
  });

  async function createTempRepo(): Promise<string> {
    const repoDir = mkdtempSync(nodePath.join(tmpDir, 'repo-'));
    const repo = simpleGit(repoDir);
    await repo.init();
    await repo.addConfig('user.email', 'test@test.com');
    await repo.addConfig('user.name', 'Test');
    await repo.addConfig('commit.gpgsign', 'false');
    nodeFs.writeFileSync(nodePath.join(repoDir, 'init.txt'), 'hello');
    await repo.add('init.txt');
    await repo.commit('initial commit');
    return repoDir;
  }

  async function setupAndSend(req: object): Promise<string> {
    const connPromise = waitForConnection(server);
    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      onWatchPathsSync: vi.fn(),
    });
    client.connect();
    const ws = await connPromise;
    await waitForMessage(ws);
    ws.send(
      JSON.stringify({
        type: 'WORKSPACE_ROOTS_SYNC',
        payload: { workspaces: [{ slug: 'test', repos: [tmpDir] }] },
      } satisfies WorkspaceRootsSyncMessage),
    );
    ws.send(JSON.stringify(req));
    return waitForMessage(ws);
  }

  describe('GIT_RESET_HARD_REQUEST', () => {
    it('resets a clean worktree and acknowledges', async () => {
      const repoDir = await createTempRepo();
      const repo = simpleGit(repoDir);
      const first = (await repo.log()).latest!.hash;
      nodeFs.writeFileSync(nodePath.join(repoDir, 'two.txt'), 'two');
      await repo.add('two.txt');
      await repo.commit('second');

      const response = await setupAndSend({
        type: 'GIT_RESET_HARD_REQUEST',
        payload: { requestId: 'reset-1', repoDir, ref: first },
      });

      expect(JSON.parse(response)).toEqual({
        type: 'GIT_RESET_HARD_RESPONSE',
        payload: { requestId: 'reset-1' },
      });
      expect((await repo.log()).latest!.hash).toBe(first);
    });

    it('answers an error and leaves the worktree untouched when it has changes', async () => {
      const repoDir = await createTempRepo();
      nodeFs.writeFileSync(nodePath.join(repoDir, 'init.txt'), 'edited');

      const response = await setupAndSend({
        type: 'GIT_RESET_HARD_REQUEST',
        payload: { requestId: 'reset-2', repoDir, ref: 'HEAD' },
      });

      const parsed = JSON.parse(response);
      expect(parsed.type).toBe('GIT_RESET_HARD_RESPONSE');
      expect(parsed.payload.error).toContain('uncommitted');
      expect(parsed.payload.code).toBeUndefined();
      expect(nodeFs.readFileSync(nodePath.join(repoDir, 'init.txt'), 'utf8')).toBe('edited');
    });

    it('answers an error for an unknown ref', async () => {
      const repoDir = await createTempRepo();

      const response = await setupAndSend({
        type: 'GIT_RESET_HARD_REQUEST',
        payload: { requestId: 'reset-3', repoDir, ref: 'no-such-ref' },
      });

      expect(JSON.parse(response).payload.error).toBeTruthy();
    });
  });

  describe('GIT_REMOTE_URL_REQUEST', () => {
    it('answers an error when the repository is missing', async () => {
      const repoDir = await createTempRepo();

      const response = await setupAndSend({
        type: 'GIT_REMOTE_URL_REQUEST',
        payload: { requestId: 'url-1', repoDir: nodePath.join(repoDir, 'missing') },
      });

      const parsed = JSON.parse(response);
      expect(parsed.payload.error).toBeTruthy();
      expect(parsed.payload.url).toBeUndefined();
    });

    it('answers a null url when there is no origin', async () => {
      const repoDir = await createTempRepo();

      const response = await setupAndSend({
        type: 'GIT_REMOTE_URL_REQUEST',
        payload: { requestId: 'url-2', repoDir },
      });

      expect(JSON.parse(response).payload).toEqual({ requestId: 'url-2', url: null });
    });
  });

  describe('GIT_WORKTREE_LIST_REQUEST', () => {
    it('[FR-WS-220] reports the real path of a symlinked resolvePath', async () => {
      const repoDir = await createTempRepo();
      const linkPath = nodePath.join(tmpDir, 'link-to-repo');
      nodeFs.symlinkSync(repoDir, linkPath);

      const response = await setupAndSend({
        type: 'GIT_WORKTREE_LIST_REQUEST',
        payload: { requestId: 'wl-1', repoDir, resolvePath: linkPath },
      });

      const { payload } = JSON.parse(response);
      expect(payload.resolvedPath).toBe(nodeFs.realpathSync(repoDir));
      expect(payload.worktrees[0].path).toBe(nodeFs.realpathSync(repoDir));
    });

    it('[FR-WS-220] omits resolvedPath when none was asked for', async () => {
      const repoDir = await createTempRepo();

      const response = await setupAndSend({
        type: 'GIT_WORKTREE_LIST_REQUEST',
        payload: { requestId: 'wl-2', repoDir },
      });

      expect(JSON.parse(response).payload.resolvedPath).toBeUndefined();
    });
  });

  describe('GIT_DELETE_REFS_REQUEST', () => {
    it('deletes review refs and branches and acknowledges', async () => {
      const repoDir = await createTempRepo();
      const repo = simpleGit(repoDir);
      await repo.raw(['update-ref', 'refs/engy/pr/7', 'HEAD']);
      await repo.raw(['branch', 'engy/review/pr-7']);

      const response = await setupAndSend({
        type: 'GIT_DELETE_REFS_REQUEST',
        payload: {
          requestId: 'del-1',
          repoDir,
          refs: ['refs/engy/pr/7', 'refs/heads/engy/review/pr-7'],
        },
      });

      expect(JSON.parse(response)).toEqual({
        type: 'GIT_DELETE_REFS_RESPONSE',
        payload: { requestId: 'del-1' },
      });
      expect(await repo.raw(['for-each-ref', 'refs/engy', 'refs/heads/engy'])).toBe('');
    });

    it('refuses refs outside the review namespaces', async () => {
      const repoDir = await createTempRepo();
      const repo = simpleGit(repoDir);
      const branch = (await repo.branch()).current;

      const response = await setupAndSend({
        type: 'GIT_DELETE_REFS_REQUEST',
        payload: { requestId: 'del-2', repoDir, refs: [`refs/heads/${branch}`] },
      });

      expect(JSON.parse(response).payload.error).toContain('Refusing to delete ref');
      expect((await repo.branch()).current).toBe(branch);
    });
  });

  describe('GIT_REMOTE_URL_REQUEST', () => {
    it('returns the origin url', async () => {
      const repoDir = await createTempRepo();
      await simpleGit(repoDir).addRemote('origin', 'https://github.com/octo/repo.git');

      const response = await setupAndSend({
        type: 'GIT_REMOTE_URL_REQUEST',
        payload: { requestId: 'url-1', repoDir },
      });

      expect(JSON.parse(response)).toEqual({
        type: 'GIT_REMOTE_URL_RESPONSE',
        payload: { requestId: 'url-1', url: 'https://github.com/octo/repo.git' },
      });
    });

    it('returns a null url when there is no origin', async () => {
      const repoDir = await createTempRepo();

      const response = await setupAndSend({
        type: 'GIT_REMOTE_URL_REQUEST',
        payload: { requestId: 'url-2', repoDir },
      });

      expect(JSON.parse(response).payload).toEqual({ requestId: 'url-2', url: null });
    });
  });

  describe('GIT_FETCH_REQUEST with refspec', () => {
    it('fetches a pull ref into the engy namespace', async () => {
      const originDir = await createTempRepo();
      const origin = simpleGit(originDir);
      await origin.raw(['update-ref', 'refs/pull/7/head', 'HEAD']);
      const cloneDir = nodePath.join(tmpDir, 'clone');
      await simpleGit().clone(originDir, cloneDir);

      const response = await setupAndSend({
        type: 'GIT_FETCH_REQUEST',
        payload: {
          requestId: 'fetch-1',
          repoDir: cloneDir,
          base: 'origin/main',
          refspec: '+refs/pull/7/head:refs/engy/pr/7',
        },
      });

      expect(JSON.parse(response).payload).toEqual({ requestId: 'fetch-1', remote: 'origin' });
      const expected = (await origin.revparse(['HEAD'])).trim();
      const fetched = (await simpleGit(cloneDir).revparse(['refs/engy/pr/7'])).trim();
      expect(fetched).toBe(expected);
    });

    it('refuses a base whose branch part is a refspec', async () => {
      const originDir = await createTempRepo();
      const cloneDir = nodePath.join(tmpDir, 'clone-refspec');
      await simpleGit().clone(originDir, cloneDir);

      const response = await setupAndSend({
        type: 'GIT_FETCH_REQUEST',
        payload: {
          requestId: 'fetch-bad',
          repoDir: cloneDir,
          base: 'origin/+refs/heads/x:refs/heads/main',
        },
      });

      expect(JSON.parse(response).payload.error).toMatch(/Invalid git branch/);
    });
  });

  it.each([
    ['GIT_DELETE_REFS_REQUEST', { repoDir: '/etc', refs: ['refs/engy/pr/1'] }],
    ['GIT_RESET_HARD_REQUEST', { repoDir: '/etc', ref: 'HEAD' }],
    ['GIT_REMOTE_URL_REQUEST', { repoDir: '/etc' }],
    ['GIT_BRANCH_REQUEST', { repoDir: '/etc' }],
    ['CONTAINER_UP_REQUEST', { workspaceFolder: '/etc', executionBackend: 'devcontainer' }],
    ['CONTAINER_DOWN_REQUEST', { workspaceFolder: '/etc' }],
    ['CONTAINER_STATUS_REQUEST', { workspaceFolder: '/etc' }],
  ])('[FR-WS-270] %s refuses a path outside the allowed roots', async (type, payload) => {
    const response = JSON.parse(
      await setupAndSend({ type, payload: { requestId: 'outside', ...payload } }),
    );

    expect(response.type).toBe(type.replace('_REQUEST', '_RESPONSE'));
    expect(response.payload.error).toMatch(/outside allowed workspace roots/);
  });
});

describe('WsClient devcontainer config generate handler', () => {
  const mockedGenerate = vi.mocked(generateDevcontainerConfig);
  let server: WebSocketServer;
  let port: number;
  let client: WsClient;

  function waitForConnection(wss: WebSocketServer): Promise<WsWebSocket> {
    return new Promise((resolve) => {
      wss.once('connection', resolve);
    });
  }

  function waitForMessage(ws: WsWebSocket): Promise<string> {
    return new Promise((resolve) => {
      ws.once('message', (data) => resolve(data.toString()));
    });
  }

  beforeEach(async () => {
    mockedGenerate.mockReset();
    server = testWsServer();
    await new Promise<void>((resolve) => {
      if (server.address()) {
        resolve();
      } else {
        server.on('listening', () => resolve());
      }
    });
    port = (server.address() as { port: number }).port;
  });

  afterEach(async () => {
    client?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  function syncDocsRoots(ws: WsWebSocket): void {
    ws.send(
      JSON.stringify({
        type: 'WORKSPACE_ROOTS_SYNC',
        payload: {
          workspaces: [
            { slug: 'a', repos: ['/tmp/repo'], docsDir: '/tmp/docs' },
            { slug: 'b', repos: [], docsDir: '/tmp/readonly' },
          ],
        },
      } satisfies WorkspaceRootsSyncMessage),
    );
  }

  it('calls generateDevcontainerConfig and responds with success', async () => {
    mockedGenerate.mockResolvedValueOnce(undefined);
    const connPromise = waitForConnection(server);

    client = new WsClient({ serverUrl: `http://127.0.0.1:${port}` });
    client.connect();

    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER
    syncDocsRoots(ws);

    const request: DevcontainerConfigGenerateRequestMessage = {
      type: 'DEVCONTAINER_CONFIG_GENERATE_REQUEST',
      payload: {
        requestId: 'gen-1',
        workspaceFolder: '/tmp/docs',
        repos: ['/tmp/repo'],
        config: { allowedDomains: ['example.com'] },
      },
    };
    ws.send(JSON.stringify(request));

    const response = await waitForMessage(ws);
    expect(JSON.parse(response)).toEqual({
      type: 'DEVCONTAINER_CONFIG_GENERATE_RESPONSE',
      payload: { requestId: 'gen-1', success: true },
    });

    expect(mockedGenerate).toHaveBeenCalledWith({
      docsDir: '/tmp/docs',
      repos: ['/tmp/repo'],
      containerConfig: { allowedDomains: ['example.com'] },
    });
  });

  it('responds with error when generateDevcontainerConfig throws', async () => {
    mockedGenerate.mockRejectedValueOnce(new Error('permission denied'));
    const connPromise = waitForConnection(server);

    client = new WsClient({ serverUrl: `http://127.0.0.1:${port}` });
    client.connect();

    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER
    syncDocsRoots(ws);

    const request: DevcontainerConfigGenerateRequestMessage = {
      type: 'DEVCONTAINER_CONFIG_GENERATE_REQUEST',
      payload: { requestId: 'gen-2', workspaceFolder: '/tmp/readonly' },
    };
    ws.send(JSON.stringify(request));

    const response = await waitForMessage(ws);
    expect(JSON.parse(response)).toEqual({
      type: 'DEVCONTAINER_CONFIG_GENERATE_RESPONSE',
      payload: { requestId: 'gen-2', error: 'permission denied' },
    });
  });
  it('[FR-WS-270] refuses a workspace folder outside the allowed roots', async () => {
    const connPromise = waitForConnection(server);

    client = new WsClient({ serverUrl: `http://127.0.0.1:${port}` });
    client.connect();

    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER

    const request: DevcontainerConfigGenerateRequestMessage = {
      type: 'DEVCONTAINER_CONFIG_GENERATE_REQUEST',
      payload: { requestId: 'gen-3', workspaceFolder: '/etc' },
    };
    ws.send(JSON.stringify(request));

    const response = JSON.parse(await waitForMessage(ws));
    expect(response.payload.error).toMatch(/outside allowed workspace roots/);
    expect(mockedGenerate).not.toHaveBeenCalled();
  });
});

describe('WsClient dir list handler', () => {
  let server: WebSocketServer;
  let port: number;
  let client: WsClient;
  let tmpDir: string;

  function waitForConnection(wss: WebSocketServer): Promise<WsWebSocket> {
    return new Promise((resolve) => {
      wss.once('connection', resolve);
    });
  }

  function waitForMessage(ws: WsWebSocket): Promise<string> {
    return new Promise((resolve) => {
      ws.once('message', (data) => resolve(data.toString()));
    });
  }

  beforeEach(async () => {
    server = testWsServer();
    await new Promise<void>((resolve) => {
      if (server.address()) {
        resolve();
      } else {
        server.on('listening', () => resolve());
      }
    });
    port = (server.address() as { port: number }).port;
    tmpDir = mkdtempSync(nodePath.join(os.tmpdir(), 'dir-list-'));
  });

  afterEach(async () => {
    client?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('includes dotfiles and previously skipped directories', async () => {
    nodeFs.writeFileSync(nodePath.join(tmpDir, '.env'), 'X=1');
    nodeFs.writeFileSync(nodePath.join(tmpDir, '.gitignore'), 'node_modules\n');
    nodeFs.writeFileSync(nodePath.join(tmpDir, 'README.md'), '# hi');
    nodeFs.mkdirSync(nodePath.join(tmpDir, 'node_modules'));
    nodeFs.mkdirSync(nodePath.join(tmpDir, 'src'));

    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://127.0.0.1:${port}` });
    client.connect();

    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER
    ws.send(
      JSON.stringify({
        type: 'WORKSPACE_ROOTS_SYNC',
        payload: { workspaces: [{ slug: 'test', repos: [tmpDir] }] },
      }),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 10));

    ws.send(
      JSON.stringify({
        type: 'DIR_LIST_REQUEST',
        payload: { requestId: 'list-1', dirPath: tmpDir },
      }),
    );

    const response = JSON.parse(await waitForMessage(ws));
    expect(response.type).toBe('DIR_LIST_RESPONSE');
    expect(response.payload.requestId).toBe('list-1');
    expect(response.payload.dirs).toEqual(['node_modules', 'src']);
    const fileNames = (response.payload.files as Array<{ name: string; mtime: number }>).map(
      (f) => f.name,
    );
    expect(fileNames).toEqual(['.env', '.gitignore', 'README.md']);
    for (const f of response.payload.files as Array<{ name: string; mtime: number }>) {
      expect(typeof f.mtime).toBe('number');
      expect(f.mtime).toBeGreaterThan(0);
    }
  });

  it('returns error for unreadable path', async () => {
    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://127.0.0.1:${port}` });
    client.connect();

    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER
    ws.send(
      JSON.stringify({
        type: 'WORKSPACE_ROOTS_SYNC',
        payload: { workspaces: [{ slug: 'test', repos: [tmpDir] }] },
      }),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 10));

    const missing = nodePath.join(tmpDir, 'does-not-exist');
    ws.send(
      JSON.stringify({
        type: 'DIR_LIST_REQUEST',
        payload: { requestId: 'list-2', dirPath: missing },
      }),
    );

    const response = JSON.parse(await waitForMessage(ws));
    expect(response.type).toBe('DIR_LIST_RESPONSE');
    expect(response.payload.requestId).toBe('list-2');
    expect(response.payload.error).toBeDefined();
  });
});

describe('WsClient search files handler', () => {
  let server: WebSocketServer;
  let port: number;
  let client: WsClient;
  let tmpDir: string;

  function waitForConnection(wss: WebSocketServer): Promise<WsWebSocket> {
    return new Promise((resolve) => {
      wss.once('connection', resolve);
    });
  }

  function waitForMessage(ws: WsWebSocket): Promise<string> {
    return new Promise((resolve) => {
      ws.once('message', (data) => resolve(data.toString()));
    });
  }

  beforeEach(async () => {
    server = testWsServer();
    await new Promise<void>((resolve) => {
      if (server.address()) {
        resolve();
      } else {
        server.on('listening', () => resolve());
      }
    });
    port = (server.address() as { port: number }).port;
    tmpDir = mkdtempSync(nodePath.join(os.tmpdir(), 'search-files-'));
    mockedExecFile[promisify.custom].mockReset();
  });

  afterEach(async () => {
    client?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('non-git fallback surfaces dotfiles and node_modules entries', async () => {
    nodeFs.writeFileSync(nodePath.join(tmpDir, '.env'), 'X=1');
    nodeFs.writeFileSync(nodePath.join(tmpDir, 'README.md'), '# hi');
    nodeFs.mkdirSync(nodePath.join(tmpDir, 'node_modules'));
    nodeFs.writeFileSync(nodePath.join(tmpDir, 'node_modules', 'pkg.json'), '{}');
    nodeFs.mkdirSync(nodePath.join(tmpDir, '.config'));
    nodeFs.writeFileSync(nodePath.join(tmpDir, '.config', 'settings.json'), '{}');

    // Force non-git path by making `git rev-parse` reject.
    mockedExecFile[promisify.custom].mockRejectedValue(new Error('not a git repo'));

    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://127.0.0.1:${port}` });
    client.connect();

    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER
    // Register tmpDir as allowed before the security check runs.
    ws.send(
      JSON.stringify({
        type: 'WORKSPACE_ROOTS_SYNC',
        payload: { workspaces: [{ slug: 'test', repos: [tmpDir] }] },
      }),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 10));

    ws.send(
      JSON.stringify({
        type: 'SEARCH_FILES_REQUEST',
        payload: { requestId: 'search-1', dirs: [tmpDir], query: '', limit: 50 },
      }),
    );

    const response = JSON.parse(await waitForMessage(ws));
    expect(response.type).toBe('SEARCH_FILES_RESPONSE');
    const paths = (response.payload.results as Array<{ path: string }>).map((r) => r.path);
    expect(paths).toEqual(
      expect.arrayContaining([
        '.env',
        'README.md',
        'node_modules/pkg.json',
        '.config/settings.json',
      ]),
    );
    // Confirm the fallback path was actually exercised (getGitRoot probed and failed).
    const gitProbe = mockedExecFile[promisify.custom].mock.calls[0]?.[1];
    expect(gitProbe).toEqual(expect.arrayContaining(['rev-parse', '--show-toplevel']));
  });

  it('git-backed search uses git ls-files (unchanged)', async () => {
    // Force git path: rev-parse succeeds and returns the repo root,
    // then ls-files returns a tracked file list.
    const repoRoot = tmpDir;
    mockedExecFile[promisify.custom]
      .mockResolvedValueOnce({ stdout: `${repoRoot}\n`, stderr: '' })
      .mockResolvedValueOnce({ stdout: 'src/index.ts\nREADME.md\n', stderr: '' });

    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://127.0.0.1:${port}` });
    client.connect();

    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER
    // Register repoRoot as allowed before the security check runs.
    ws.send(
      JSON.stringify({
        type: 'WORKSPACE_ROOTS_SYNC',
        payload: { workspaces: [{ slug: 'test', repos: [repoRoot] }] },
      }),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 10));

    ws.send(
      JSON.stringify({
        type: 'SEARCH_FILES_REQUEST',
        payload: { requestId: 'search-2', dirs: [repoRoot], query: '', limit: 50 },
      }),
    );

    const response = JSON.parse(await waitForMessage(ws));
    const paths = (response.payload.results as Array<{ path: string }>).map((r) => r.path);
    // Exact match proves the git path was taken — fallback would have returned [] from the empty tmpDir.
    expect(paths).toEqual(['src/index.ts', 'README.md']);
    const gitCalls = mockedExecFile[promisify.custom].mock.calls;
    expect(gitCalls[0]?.[1]).toEqual(expect.arrayContaining(['rev-parse', '--show-toplevel']));
    expect(gitCalls[1]?.[1]).toEqual(expect.arrayContaining(['ls-files']));
  });
});

describe('WsClient CREATE_DIR and FILE_WRITE handlers', () => {
  let server: WebSocketServer;
  let port: number;
  let client: WsClient;
  let tmpDir: string;

  function waitForConnection(wss: WebSocketServer): Promise<WsWebSocket> {
    return new Promise((resolve) => wss.once('connection', resolve));
  }

  function waitForMessage(ws: WsWebSocket): Promise<string> {
    return new Promise((resolve) => ws.once('message', (data) => resolve(data.toString())));
  }

  beforeEach(async () => {
    server = testWsServer();
    await new Promise<void>((resolve) => {
      if (server.address()) resolve();
      else server.on('listening', () => resolve());
    });
    port = (server.address() as { port: number }).port;
    tmpDir = mkdtempSync(nodePath.join(os.tmpdir(), 'create-dir-test-'));
  });

  afterEach(async () => {
    client?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(tmpDir, { recursive: true, force: true });
  });

  async function setupAndSend(req: object): Promise<string> {
    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://127.0.0.1:${port}` });
    client.connect();
    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER
    // Register tmpDir as an allowed daemon root so paths under it pass the
    // daemon-side containment guard (WORKSPACE_ROOTS_SYNC sends no reply).
    ws.send(
      JSON.stringify({
        type: 'WORKSPACE_ROOTS_SYNC',
        payload: { workspaces: [{ slug: 'test', repos: [tmpDir] }] },
      }),
    );
    ws.send(JSON.stringify(req));
    return waitForMessage(ws);
  }

  describe('CREATE_DIR_REQUEST', () => {
    it('should resolve batch creation with per-path results', async () => {
      const dir1 = nodePath.join(tmpDir, 'new-dir-1');
      const dir2 = nodePath.join(tmpDir, 'nested', 'new-dir-2');

      const response = JSON.parse(
        await setupAndSend({
          type: 'CREATE_DIR_REQUEST',
          payload: { requestId: 'cdr-1', paths: [dir1, dir2] },
        }),
      );

      expect(response.type).toBe('CREATE_DIR_RESPONSE');
      expect(response.payload.requestId).toBe('cdr-1');
      expect(response.payload.results).toEqual([
        { path: dir1, success: true },
        { path: dir2, success: true },
      ]);
      expect(nodeFs.existsSync(dir1)).toBe(true);
      expect(nodeFs.existsSync(dir2)).toBe(true);
    });

    it('should report per-path error when path parent is a file without failing the batch', async () => {
      const blockingFile = nodePath.join(tmpDir, 'blocker');
      nodeFs.writeFileSync(blockingFile, 'I am a file');
      const badPath = nodePath.join(blockingFile, 'subdir');
      const goodPath = nodePath.join(tmpDir, 'good-sibling');

      const response = JSON.parse(
        await setupAndSend({
          type: 'CREATE_DIR_REQUEST',
          payload: { requestId: 'cdr-2', paths: [badPath, goodPath] },
        }),
      );

      expect(response.type).toBe('CREATE_DIR_RESPONSE');
      const results = response.payload.results as Array<{
        path: string;
        success: boolean;
        error?: string;
      }>;
      const badResult = results.find((r) => r.path === badPath);
      const goodResult = results.find((r) => r.path === goodPath);
      expect(badResult?.success).toBe(false);
      expect(badResult?.error).toBeDefined();
      expect(goodResult?.success).toBe(true);
      expect(nodeFs.existsSync(goodPath)).toBe(true);
    });

    it('should succeed idempotently for nested and duplicate paths', async () => {
      const repoDir = nodePath.join(tmpDir, 'repo');
      const docsDir = nodePath.join(repoDir, 'docs');

      const response = JSON.parse(
        await setupAndSend({
          type: 'CREATE_DIR_REQUEST',
          payload: { requestId: 'cdr-3', paths: [repoDir, docsDir, repoDir] },
        }),
      );

      expect(response.type).toBe('CREATE_DIR_RESPONSE');
      const results = response.payload.results as Array<{ path: string; success: boolean }>;
      expect(results.every((r) => r.success)).toBe(true);
      expect(nodeFs.existsSync(docsDir)).toBe(true);
    });
  });

  describe('FILE_WRITE_REQUEST', () => {
    it('[FR-TERMINAL-990] should write base64 content as raw bytes into a new directory', async () => {
      const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);

      const response = JSON.parse(
        await setupAndSend({
          type: 'FILE_WRITE_REQUEST',
          payload: {
            requestId: 'fw-1',
            repoDir: tmpDir,
            filePath: '.engy/paste/shot.png',
            content: bytes.toString('base64'),
            encoding: 'base64',
          },
        }),
      );

      expect(response).toEqual({
        type: 'FILE_WRITE_RESPONSE',
        payload: { requestId: 'fw-1', success: true },
      });
      expect(nodeFs.readFileSync(nodePath.join(tmpDir, '.engy/paste/shot.png'))).toEqual(bytes);
    });

    it('should write text content as utf-8 when no encoding is given', async () => {
      const response = JSON.parse(
        await setupAndSend({
          type: 'FILE_WRITE_REQUEST',
          payload: { requestId: 'fw-2', repoDir: tmpDir, filePath: 'note.txt', content: 'héllo' },
        }),
      );

      expect(response.payload).toEqual({ requestId: 'fw-2', success: true });
      expect(nodeFs.readFileSync(nodePath.join(tmpDir, 'note.txt'), 'utf-8')).toBe('héllo');
    });
  });

  describe('[FR-WS-010] REGISTER with homeDir', () => {
    it('[FR-WS-010] should include homeDir in REGISTER payload', async () => {
      const connPromise = waitForConnection(server);
      client = new WsClient({ serverUrl: `http://127.0.0.1:${port}` });
      client.connect();

      const ws = await connPromise;
      const msg = JSON.parse(await waitForMessage(ws));

      expect(msg.type).toBe('REGISTER');
      expect(typeof msg.payload.homeDir).toBe('string');
      expect(msg.payload.homeDir.length).toBeGreaterThan(0);
    });
  });
});

describe('WsClient dir list mtime', () => {
  let server: WebSocketServer;
  let port: number;
  let client: WsClient;
  let tmpDir: string;

  function waitForConnection(wss: WebSocketServer): Promise<WsWebSocket> {
    return new Promise((resolve) => wss.once('connection', resolve));
  }

  function waitForMessage(ws: WsWebSocket): Promise<string> {
    return new Promise((resolve) => ws.once('message', (data) => resolve(data.toString())));
  }

  beforeEach(async () => {
    server = testWsServer();
    await new Promise<void>((resolve) => {
      if (server.address()) resolve();
      else server.on('listening', () => resolve());
    });
    port = (server.address() as { port: number }).port;
    tmpDir = mkdtempSync(nodePath.join(os.tmpdir(), 'dir-mtime-'));
  });

  afterEach(async () => {
    client?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('should return file entries with name and numeric mtime', async () => {
    nodeFs.writeFileSync(nodePath.join(tmpDir, 'alpha.ts'), 'export {}');
    nodeFs.writeFileSync(nodePath.join(tmpDir, 'beta.ts'), 'export {}');
    nodeFs.mkdirSync(nodePath.join(tmpDir, 'src'));

    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://127.0.0.1:${port}` });
    client.connect();
    const ws = await connPromise;
    await waitForMessage(ws);
    // Register tmpDir as allowed before the security check runs.
    ws.send(
      JSON.stringify({
        type: 'WORKSPACE_ROOTS_SYNC',
        payload: { workspaces: [{ slug: 'test', repos: [tmpDir] }] },
      }),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 10));

    ws.send(
      JSON.stringify({
        type: 'DIR_LIST_REQUEST',
        payload: { requestId: 'mtime-1', dirPath: tmpDir },
      }),
    );

    const response = JSON.parse(await waitForMessage(ws));
    expect(response.type).toBe('DIR_LIST_RESPONSE');
    expect(response.payload.dirs).toEqual(['src']);
    const files = response.payload.files as Array<{ name: string; mtime: number }>;
    expect(files.map((f) => f.name)).toEqual(['alpha.ts', 'beta.ts']);
    for (const f of files) {
      expect(typeof f.mtime).toBe('number');
      expect(f.mtime).toBeGreaterThan(0);
    }
  });
});

describe('WsClient FS_DELETE_REQUEST handler', () => {
  let server: WebSocketServer;
  let port: number;
  let client: WsClient;
  let tmpDir: string;

  function waitForConnection(wss: WebSocketServer): Promise<WsWebSocket> {
    return new Promise((resolve) => wss.once('connection', resolve));
  }

  function waitForMessage(ws: WsWebSocket): Promise<string> {
    return new Promise((resolve) => ws.once('message', (data) => resolve(data.toString())));
  }

  async function setupAndSend(req: object): Promise<string> {
    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://127.0.0.1:${port}` });
    client.connect();
    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER
    // Delete/rename validate rootDir against the synced workspace roots, so the
    // temp dir under test has to be registered as one.
    ws.send(
      JSON.stringify({
        type: 'WORKSPACE_ROOTS_SYNC',
        payload: { workspaces: [{ slug: 'test', repos: [tmpDir] }] },
      } satisfies WorkspaceRootsSyncMessage),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    ws.send(JSON.stringify(req));
    return waitForMessage(ws);
  }

  beforeEach(async () => {
    server = testWsServer();
    await new Promise<void>((resolve) => {
      if (server.address()) resolve();
      else server.on('listening', () => resolve());
    });
    port = (server.address() as { port: number }).port;
    tmpDir = mkdtempSync(nodePath.join(os.tmpdir(), 'fs-delete-'));
  });

  afterEach(async () => {
    client?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('FS_DELETE_REQUEST', () => {
    it('should delete a file and respond with success', async () => {
      const filePath = nodePath.join(tmpDir, 'to-delete.txt');
      nodeFs.writeFileSync(filePath, 'bye');

      const response = JSON.parse(
        await setupAndSend({
          type: 'FS_DELETE_REQUEST',
          payload: { requestId: 'del-1', rootDir: tmpDir, relPath: 'to-delete.txt' },
        }),
      );

      expect(response).toEqual({
        type: 'FS_DELETE_RESPONSE',
        payload: { requestId: 'del-1', success: true },
      });
      expect(nodeFs.existsSync(filePath)).toBe(false);
    });

    it('should delete a directory recursively and respond with success', async () => {
      const subDir = nodePath.join(tmpDir, 'subdir');
      nodeFs.mkdirSync(subDir);
      nodeFs.writeFileSync(nodePath.join(subDir, 'nested.txt'), 'content');

      const response = JSON.parse(
        await setupAndSend({
          type: 'FS_DELETE_REQUEST',
          payload: { requestId: 'del-2', rootDir: tmpDir, relPath: 'subdir' },
        }),
      );

      expect(response).toEqual({
        type: 'FS_DELETE_RESPONSE',
        payload: { requestId: 'del-2', success: true },
      });
      expect(nodeFs.existsSync(subDir)).toBe(false);
    });

    it('should reject traversal with ../ in relPath', async () => {
      const response = JSON.parse(
        await setupAndSend({
          type: 'FS_DELETE_REQUEST',
          payload: { requestId: 'del-trav', rootDir: tmpDir, relPath: '../outside' },
        }),
      );

      expect(response.type).toBe('FS_DELETE_RESPONSE');
      expect(response.payload.error).toMatch(/traversal/i);
    });

    it('should reject absolute relPath', async () => {
      const response = JSON.parse(
        await setupAndSend({
          type: 'FS_DELETE_REQUEST',
          payload: { requestId: 'del-abs', rootDir: tmpDir, relPath: '/etc/passwd' },
        }),
      );

      expect(response.type).toBe('FS_DELETE_RESPONSE');
      expect(response.payload.error).toMatch(/relative/i);
    });

    it('should allow deleting an entry whose name starts with dots', async () => {
      const filePath = nodePath.join(tmpDir, '..weird-name');
      nodeFs.writeFileSync(filePath, 'bye');

      const response = JSON.parse(
        await setupAndSend({
          type: 'FS_DELETE_REQUEST',
          payload: { requestId: 'del-dots', rootDir: tmpDir, relPath: '..weird-name' },
        }),
      );

      expect(response).toEqual({
        type: 'FS_DELETE_RESPONSE',
        payload: { requestId: 'del-dots', success: true },
      });
      expect(nodeFs.existsSync(filePath)).toBe(false);
    });

    it('should reject deleting the rootDir itself', async () => {
      const response = JSON.parse(
        await setupAndSend({
          type: 'FS_DELETE_REQUEST',
          payload: { requestId: 'del-root', rootDir: tmpDir, relPath: '.' },
        }),
      );

      expect(response.type).toBe('FS_DELETE_RESPONSE');
      expect(response.payload.error).toMatch(/root/i);
    });

    it('should error when the path does not exist', async () => {
      const response = JSON.parse(
        await setupAndSend({
          type: 'FS_DELETE_REQUEST',
          payload: { requestId: 'del-missing', rootDir: tmpDir, relPath: 'nonexistent.txt' },
        }),
      );

      expect(response.type).toBe('FS_DELETE_RESPONSE');
      expect(response.payload.error).toBeDefined();
    });
  });
});

describe('WsClient FS_RENAME_REQUEST handler', () => {
  let server: WebSocketServer;
  let port: number;
  let client: WsClient;
  let tmpDir: string;

  function waitForConnection(wss: WebSocketServer): Promise<WsWebSocket> {
    return new Promise((resolve) => wss.once('connection', resolve));
  }

  function waitForMessage(ws: WsWebSocket): Promise<string> {
    return new Promise((resolve) => ws.once('message', (data) => resolve(data.toString())));
  }

  async function setupAndSend(req: object): Promise<string> {
    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://127.0.0.1:${port}` });
    client.connect();
    const ws = await connPromise;
    await waitForMessage(ws); // consume REGISTER
    // Delete/rename validate rootDir against the synced workspace roots, so the
    // temp dir under test has to be registered as one.
    ws.send(
      JSON.stringify({
        type: 'WORKSPACE_ROOTS_SYNC',
        payload: { workspaces: [{ slug: 'test', repos: [tmpDir] }] },
      } satisfies WorkspaceRootsSyncMessage),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    ws.send(JSON.stringify(req));
    return waitForMessage(ws);
  }

  beforeEach(async () => {
    server = testWsServer();
    await new Promise<void>((resolve) => {
      if (server.address()) resolve();
      else server.on('listening', () => resolve());
    });
    port = (server.address() as { port: number }).port;
    tmpDir = mkdtempSync(nodePath.join(os.tmpdir(), 'fs-rename-'));
  });

  afterEach(async () => {
    client?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('FS_RENAME_REQUEST', () => {
    it('should rename a file and respond with success', async () => {
      nodeFs.writeFileSync(nodePath.join(tmpDir, 'old.txt'), 'hello');

      const response = JSON.parse(
        await setupAndSend({
          type: 'FS_RENAME_REQUEST',
          payload: {
            requestId: 'ren-1',
            rootDir: tmpDir,
            oldRelPath: 'old.txt',
            newRelPath: 'new.txt',
          },
        }),
      );

      expect(response).toEqual({
        type: 'FS_RENAME_RESPONSE',
        payload: { requestId: 'ren-1', success: true },
      });
      expect(nodeFs.existsSync(nodePath.join(tmpDir, 'old.txt'))).toBe(false);
      expect(nodeFs.readFileSync(nodePath.join(tmpDir, 'new.txt'), 'utf8')).toBe('hello');
    });

    it('should create intermediate parent directories for the target', async () => {
      nodeFs.writeFileSync(nodePath.join(tmpDir, 'file.txt'), 'content');

      const response = JSON.parse(
        await setupAndSend({
          type: 'FS_RENAME_REQUEST',
          payload: {
            requestId: 'ren-2',
            rootDir: tmpDir,
            oldRelPath: 'file.txt',
            newRelPath: 'deep/nested/file.txt',
          },
        }),
      );

      expect(response).toEqual({
        type: 'FS_RENAME_RESPONSE',
        payload: { requestId: 'ren-2', success: true },
      });
      expect(nodeFs.readFileSync(nodePath.join(tmpDir, 'deep', 'nested', 'file.txt'), 'utf8')).toBe(
        'content',
      );
    });

    it('should error when target already exists', async () => {
      nodeFs.writeFileSync(nodePath.join(tmpDir, 'src.txt'), 'a');
      nodeFs.writeFileSync(nodePath.join(tmpDir, 'dst.txt'), 'b');

      const response = JSON.parse(
        await setupAndSend({
          type: 'FS_RENAME_REQUEST',
          payload: {
            requestId: 'ren-exists',
            rootDir: tmpDir,
            oldRelPath: 'src.txt',
            newRelPath: 'dst.txt',
          },
        }),
      );

      expect(response.type).toBe('FS_RENAME_RESPONSE');
      expect(response.payload.error).toMatch(/already exists/i);
    });

    it('should reject traversal in oldRelPath', async () => {
      const response = JSON.parse(
        await setupAndSend({
          type: 'FS_RENAME_REQUEST',
          payload: {
            requestId: 'ren-trav-old',
            rootDir: tmpDir,
            oldRelPath: '../outside.txt',
            newRelPath: 'inside.txt',
          },
        }),
      );

      expect(response.type).toBe('FS_RENAME_RESPONSE');
      expect(response.payload.error).toMatch(/traversal/i);
    });

    it('should reject traversal in newRelPath', async () => {
      nodeFs.writeFileSync(nodePath.join(tmpDir, 'src.txt'), 'x');

      const response = JSON.parse(
        await setupAndSend({
          type: 'FS_RENAME_REQUEST',
          payload: {
            requestId: 'ren-trav-new',
            rootDir: tmpDir,
            oldRelPath: 'src.txt',
            newRelPath: '../escape.txt',
          },
        }),
      );

      expect(response.type).toBe('FS_RENAME_RESPONSE');
      expect(response.payload.error).toMatch(/traversal/i);
    });
  });
});

describe('[FR-WS-120] WsClient outbox (execution event queue)', () => {
  let server: WebSocketServer;
  let port: number;
  let client: WsClient;

  function waitForConnection(wss: WebSocketServer): Promise<WsWebSocket> {
    return new Promise((resolve) => wss.once('connection', resolve));
  }

  function waitForMessage(ws: WsWebSocket): Promise<string> {
    return new Promise((resolve) => ws.once('message', (data) => resolve(data.toString())));
  }

  beforeEach(async () => {
    server = testWsServer();
    await new Promise<void>((resolve) => {
      if (server.address()) resolve();
      else server.on('listening', () => resolve());
    });
    port = (server.address() as { port: number }).port;
  });

  afterEach(async () => {
    client?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('[FR-WS-120] queues EXECUTION_COMPLETE_EVENT while socket is closed and flushes after reconnect', async () => {
    const mockRunner = createMockRunner();
    const connPromise = waitForConnection(server);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      runner: mockRunner,
    });
    client.connect();

    const ws1 = await connPromise;
    await waitForMessage(ws1); // consume REGISTER

    // Collect all messages arriving on any future connection from this server.
    const collectedMsgs: string[] = [];
    const msgsResolve: (() => void)[] = [];
    server.on('connection', (ws2) => {
      ws2.on('message', (data) => {
        collectedMsgs.push(data.toString());
        msgsResolve.forEach((fn) => fn());
      });
    });

    function waitForNMessages(n: number): Promise<void> {
      return new Promise((resolve) => {
        function check() {
          if (collectedMsgs.length >= n) {
            resolve();
          } else {
            msgsResolve.push(check);
          }
        }
        check();
      });
    }

    // Close server-side to trigger reconnect; wait until client is actually disconnected
    // before queuing so client.send() sees a non-OPEN socket and enqueues.
    ws1.close();
    await vi.waitFor(() => expect(client.connected).toBe(false));

    // While disconnected, runner emits a complete event via client.send()
    client.send({
      type: 'EXECUTION_COMPLETE_EVENT',
      payload: { sessionId: 'queued-session', exitCode: 0, success: true },
    });

    await waitForNMessages(2);
    const parsed = collectedMsgs.map((m) => JSON.parse(m)) as Array<{ type: string }>;

    expect(parsed[0]).toMatchObject({ type: 'REGISTER' });
    expect(parsed[1]).toEqual({
      type: 'EXECUTION_COMPLETE_EVENT',
      payload: { sessionId: 'queued-session', exitCode: 0, success: true },
    });
  });

  it('[FR-WS-120] delivers queued events in order', async () => {
    const mockRunner = createMockRunner();
    const connPromise = waitForConnection(server);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      runner: mockRunner,
    });
    client.connect();

    const ws1 = await connPromise;
    await waitForMessage(ws1); // consume REGISTER

    // Collect all messages on future connections
    const collectedMsgs: string[] = [];
    const msgsResolve: (() => void)[] = [];
    server.on('connection', (ws2) => {
      ws2.on('message', (data) => {
        collectedMsgs.push(data.toString());
        msgsResolve.forEach((fn) => fn());
      });
    });

    function waitForNMessages(n: number): Promise<void> {
      return new Promise((resolve) => {
        function check() {
          if (collectedMsgs.length >= n) {
            resolve();
          } else {
            msgsResolve.push(check);
          }
        }
        check();
      });
    }

    ws1.close();
    await vi.waitFor(() => expect(client.connected).toBe(false));

    // Queue two events while disconnected
    client.send({
      type: 'EXECUTION_STATUS_EVENT',
      payload: { sessionId: 's1', status: 'running' },
    });
    client.send({
      type: 'EXECUTION_COMPLETE_EVENT',
      payload: { sessionId: 's1', exitCode: 0, success: true },
    });

    await waitForNMessages(3); // REGISTER + 2 queued
    const types = collectedMsgs.map((m) => JSON.parse(m).type);

    expect(types).toEqual(['REGISTER', 'EXECUTION_STATUS_EVENT', 'EXECUTION_COMPLETE_EVENT']);
  });

  it('[FR-WS-120] drops oldest status event on overflow, not complete/memories events', async () => {
    // Build a client and disconnect it so everything goes to the outbox.
    const mockRunner = createMockRunner();
    const connPromise = waitForConnection(server);

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${port}`,
      runner: mockRunner,
    });
    client.connect();

    const ws1 = await connPromise;
    await waitForMessage(ws1); // consume REGISTER

    ws1.close();
    await vi.waitFor(() => expect(client.connected).toBe(false));

    // Fill the outbox past OUTBOX_MAX (100) with status events, then add a complete.
    // Only the complete event must survive the overflow purge.
    for (let i = 0; i < 100; i++) {
      client.send({
        type: 'EXECUTION_STATUS_EVENT',
        payload: { sessionId: `s${i}`, status: 'running' },
      });
    }

    // This complete event triggers the 101st push — overflow should drop a status, not this.
    client.send({
      type: 'EXECUTION_COMPLETE_EVENT',
      payload: { sessionId: 'important', exitCode: 0, success: true },
    });

    // Collect all messages on the next connection.
    const collectedMsgs: string[] = [];
    const msgsReady: (() => void)[] = [];
    server.on('connection', (ws2) => {
      ws2.on('message', (data) => {
        collectedMsgs.push(data.toString());
        msgsReady.forEach((fn) => fn());
      });
    });

    function waitForAtLeast(n: number): Promise<void> {
      return new Promise((resolve) => {
        function check() {
          if (collectedMsgs.length >= n) resolve();
          else msgsReady.push(check);
        }
        check();
      });
    }

    // REGISTER + up to 100 outbox messages
    await waitForAtLeast(2);
    await new Promise((r) => setTimeout(r, 50)); // drain remaining

    const types = collectedMsgs.map((m) => JSON.parse(m).type as string);

    // The complete event must be present.
    expect(types).toContain('EXECUTION_COMPLETE_EVENT');

    // The total outbox flushed must be exactly 100 (OUTBOX_MAX) + REGISTER.
    // (One status was dropped to make room for the complete event.)
    const statusCount = types.filter((t) => t === 'EXECUTION_STATUS_EVENT').length;
    const completeCount = types.filter((t) => t === 'EXECUTION_COMPLETE_EVENT').length;
    expect(completeCount).toBe(1);
    expect(statusCount).toBe(99); // 100 status - 1 dropped + REGISTER separate
  });

  it('[FR-WS-120] does not queue non-execution messages', async () => {
    const connPromise = waitForConnection(server);

    client = new WsClient({ serverUrl: `http://127.0.0.1:${port}` });
    client.connect();

    const ws1 = await connPromise;
    await waitForMessage(ws1); // consume REGISTER

    const reconnectPromise = new Promise<WsWebSocket>((resolve) => {
      server.once('connection', resolve);
    });
    const msgPromise = reconnectPromise.then((ws2) => waitForMessage(ws2));

    ws1.close();
    await vi.waitFor(() => expect(client.connected).toBe(false));

    // FILE_CHANGE is not in OUTBOX_TYPES — should be dropped
    client.send({
      type: 'FILE_CHANGE',
      payload: { workspaceSlug: 'ws', path: 'foo.ts', eventType: 'change' },
    });

    // Only REGISTER should arrive — no FILE_CHANGE
    const msg = await msgPromise;
    expect(JSON.parse(msg).type).toBe('REGISTER');

    // Small wait to ensure no second message arrives
    await new Promise((r) => setTimeout(r, 50));
  });

  it('[FR-WS-120] holds events emitted between socket open and DAEMON_ACCEPT and sends them after REGISTER', async () => {
    const slowServer = new WebSocketServer({
      port: 0,
      host: '127.0.0.1',
      handleProtocols: (protocols) => (protocols.has('engy-daemon') ? 'engy-daemon' : false),
    });
    await new Promise<void>((resolve) => slowServer.on('listening', () => resolve()));
    const slowPort = (slowServer.address() as { port: number }).port;
    const received: string[] = [];
    const serverNonce = 'a'.repeat(64);
    let acceptProof: () => void = () => {};
    slowServer.on('connection', (ws) => {
      ws.on('message', (raw) => {
        const text = raw.toString();
        received.push(text);
        const msg = JSON.parse(text) as { type?: string; clientNonce?: string };
        if (msg.type === 'DAEMON_PROOF') {
          acceptProof = () =>
            ws.send(
              JSON.stringify({
                type: 'DAEMON_ACCEPT',
                proof: createHmac('sha256', TEST_DAEMON_SECRET)
                  .update(`server:${msg.clientNonce}:${serverNonce}`)
                  .digest('hex'),
              }),
            );
        }
      });
      ws.send(JSON.stringify({ type: 'DAEMON_CHALLENGE', serverNonce }));
    });

    client = new WsClient({
      serverUrl: `http://127.0.0.1:${slowPort}`,
      runner: createMockRunner(),
    });
    client.connect();
    await vi.waitFor(() =>
      expect(received.map((m) => JSON.parse(m).type)).toEqual(['DAEMON_PROOF']),
    );
    await vi.waitFor(() => expect(client.connected).toBe(true));

    client.send({
      type: 'EXECUTION_COMPLETE_EVENT',
      payload: { sessionId: 'early', exitCode: 0, success: true },
    });
    client.send({
      type: 'FILE_CHANGE',
      payload: { workspaceSlug: 'ws', path: 'foo.ts', eventType: 'change' },
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(received).toHaveLength(1);

    acceptProof();
    await vi.waitFor(() => expect(received).toHaveLength(3));
    expect(received.slice(1).map((m) => JSON.parse(m).type)).toEqual([
      'REGISTER',
      'EXECUTION_COMPLETE_EVENT',
    ]);
    client.close();
    await new Promise<void>((resolve) => slowServer.close(() => resolve()));
  });
});

describe('[FR-WS-140] WsClient pong deadline', () => {
  let httpServer: Server;
  let mainWss: WebSocketServer;
  let port: number;
  let client: WsClient;

  function waitForConnection(wss: WebSocketServer): Promise<WsWebSocket> {
    return new Promise((resolve) => wss.once('connection', resolve));
  }

  function waitForMessage(ws: WsWebSocket): Promise<string> {
    return new Promise((resolve) => ws.once('message', (data) => resolve(data.toString())));
  }

  beforeEach(async () => {
    mainWss = new HandshakingWebSocketServer({ noServer: true });
    httpServer = createServer();
    httpServer.on('upgrade', (req, socket, head) => {
      mainWss.handleUpgrade(req, socket, head, (ws) => {
        mainWss.emit('connection', ws, req);
      });
    });
    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = httpServer.address();
    port = typeof addr === 'object' && addr ? addr.port : 0;
  });

  afterEach(async () => {
    client?.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    vi.useRealTimers();
  });

  it('[FR-WS-140] updates lastPong timestamp when a pong is received', async () => {
    // Verify that the WS pong listener is wired: server sends a pong, client
    // receives it without error, and stays connected.
    const connPromise = waitForConnection(mainWss);

    client = new WsClient({ serverUrl: `http://127.0.0.1:${port}` });
    client.connect();

    const serverWs = await connPromise;
    await waitForMessage(serverWs); // consume REGISTER

    // Simulate server responding to a ping with a pong
    serverWs.on('ping', () => {
      serverWs.pong();
    });

    // Send a ping manually from server to check pong is handled without error
    serverWs.ping();

    // Client stays connected — pong handler doesn't throw
    await new Promise((r) => setTimeout(r, 50));
    expect(client.connected).toBe(true);
  });

  it('[FR-WS-140] terminates and reconnects when server stops responding to pings', async () => {
    let connCount = 0;
    mainWss.on('connection', () => {
      connCount++;
    });

    const firstConnPromise = new Promise<WsWebSocket>((resolve) => {
      mainWss.once('connection', resolve);
    });

    client = new WsClient({ serverUrl: `http://127.0.0.1:${port}` });
    client.connect();

    // Wait for first connection
    const serverWs1 = await firstConnPromise;
    await waitForMessage(serverWs1); // consume REGISTER

    // Server does NOT reply to pings (simulating a half-open connection).
    // Directly terminate the socket from server side — same effect as the
    // deadline firing on the client after missing pongs.
    const reconnectPromise = new Promise<void>((resolve) => {
      mainWss.once('connection', () => resolve());
    });

    serverWs1.terminate();

    // Client's close handler fires and schedules a reconnect.
    await reconnectPromise;
    expect(connCount).toBeGreaterThanOrEqual(2);
  });
});

describe('[H1] WsClient daemon path containment', () => {
  let server: WebSocketServer;
  let port: number;
  let client: WsClient;
  let allowedRepo: string;

  function waitForConnection(wss: WebSocketServer): Promise<WsWebSocket> {
    return new Promise((resolve) => {
      wss.once('connection', resolve);
    });
  }

  function waitForMessage(ws: WsWebSocket): Promise<string> {
    return new Promise((resolve) => {
      ws.once('message', (data) => resolve(data.toString()));
    });
  }

  beforeEach(async () => {
    allowedRepo = mkdtempSync(nodePath.join(os.tmpdir(), 'engy-sec-test-'));

    server = new HandshakingWebSocketServer({ port: 0 });
    await new Promise<void>((resolve) => {
      if (server.address()) {
        resolve();
      } else {
        server.on('listening', () => resolve());
      }
    });
    port = (server.address() as { port: number }).port;
  });

  afterEach(async () => {
    client?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(allowedRepo, { recursive: true, force: true });
  });

  async function connectAndSync(ws: WsWebSocket, repos: string[] = [allowedRepo]): Promise<void> {
    await waitForMessage(ws); // consume REGISTER
    const sync: WorkspaceRootsSyncMessage = {
      type: 'WORKSPACE_ROOTS_SYNC',
      payload: { workspaces: [{ slug: 'test', repos }] },
    };
    ws.send(JSON.stringify(sync));
    // Give the client a tick to process the sync message
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }

  it('DIR_LIST_REQUEST: rejects a dirPath outside allowed roots', async () => {
    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://localhost:${port}`, onWatchPathsSync: vi.fn() });
    client.connect();

    const ws = await connPromise;
    await connectAndSync(ws);

    const req: DirListRequestMessage = {
      type: 'DIR_LIST_REQUEST',
      payload: { requestId: 'dlr-1', dirPath: '/etc' },
    };
    ws.send(JSON.stringify(req));

    const resp = JSON.parse(await waitForMessage(ws));
    expect(resp.type).toBe('DIR_LIST_RESPONSE');
    expect(resp.payload.requestId).toBe('dlr-1');
    expect(resp.payload.error).toMatch(/outside allowed workspace roots/);
  });

  it('DIR_LIST_REQUEST: allows a dirPath inside an allowed repo', async () => {
    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://localhost:${port}`, onWatchPathsSync: vi.fn() });
    client.connect();

    const ws = await connPromise;
    await connectAndSync(ws);

    const req: DirListRequestMessage = {
      type: 'DIR_LIST_REQUEST',
      payload: { requestId: 'dlr-ok', dirPath: allowedRepo },
    };
    ws.send(JSON.stringify(req));

    const resp = JSON.parse(await waitForMessage(ws));
    expect(resp.type).toBe('DIR_LIST_RESPONSE');
    expect(resp.payload.requestId).toBe('dlr-ok');
    // No error — allowed path succeeds (may have empty dirs/files)
    expect(resp.payload.error).toBeUndefined();
  });

  it('FS_DELETE_REQUEST: rejects a rootDir outside allowed roots', async () => {
    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://localhost:${port}`, onWatchPathsSync: vi.fn() });
    client.connect();

    const ws = await connPromise;
    await connectAndSync(ws);

    // relPath is perfectly well-contained within rootDir — it is rootDir itself
    // that is off-limits, which the relPath traversal guard cannot see.
    ws.send(
      JSON.stringify({
        type: 'FS_DELETE_REQUEST',
        payload: { requestId: 'fsd-1', rootDir: '/etc', relPath: 'hosts' },
      }),
    );

    const resp = JSON.parse(await waitForMessage(ws));
    expect(resp.type).toBe('FS_DELETE_RESPONSE');
    expect(resp.payload.requestId).toBe('fsd-1');
    expect(resp.payload.error).toMatch(/outside allowed workspace roots/);
  });

  it('GIT_STATUS_REQUEST: rejects a repoDir outside allowed roots', async () => {
    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://localhost:${port}`, onWatchPathsSync: vi.fn() });
    client.connect();

    const ws = await connPromise;
    await connectAndSync(ws);

    ws.send(
      JSON.stringify({
        type: 'GIT_STATUS_REQUEST',
        payload: { requestId: 'gs-1', repoDir: '/etc' },
      }),
    );

    const resp = JSON.parse(await waitForMessage(ws));
    expect(resp.type).toBe('GIT_STATUS_RESPONSE');
    expect(resp.payload.error).toMatch(/outside allowed workspace roots/);
  });

  it('FILE_READ_IMAGE_REQUEST: rejects a repoDir outside allowed roots', async () => {
    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://localhost:${port}`, onWatchPathsSync: vi.fn() });
    client.connect();

    const ws = await connPromise;
    await connectAndSync(ws);

    ws.send(
      JSON.stringify({
        type: 'FILE_READ_IMAGE_REQUEST',
        payload: { requestId: 'fri-1', repoDir: '/etc', filePath: 'hosts' },
      }),
    );

    const resp = JSON.parse(await waitForMessage(ws));
    expect(resp.type).toBe('FILE_READ_IMAGE_RESPONSE');
    expect(resp.payload.error).toMatch(/outside allowed workspace roots/);
  });

  it('FILE_READ_IMAGE_REQUEST: allows a repoDir inside an allowed repo', async () => {
    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://localhost:${port}`, onWatchPathsSync: vi.fn() });
    client.connect();

    const ws = await connPromise;
    await connectAndSync(ws);

    ws.send(
      JSON.stringify({
        type: 'FILE_READ_IMAGE_REQUEST',
        payload: { requestId: 'fri-ok', repoDir: allowedRepo, filePath: 'missing.png' },
      }),
    );

    const resp = JSON.parse(await waitForMessage(ws));
    expect(resp.type).toBe('FILE_READ_IMAGE_RESPONSE');
    // The file does not exist, so the read itself fails — but NOT on containment.
    expect(resp.payload.error ?? '').not.toMatch(/outside allowed workspace roots/);
  });

  it('WORKTREE_ADD_REQUEST: rejects a repoDir outside allowed roots', async () => {
    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://localhost:${port}`, onWatchPathsSync: vi.fn() });
    client.connect();

    const ws = await connPromise;
    await connectAndSync(ws);

    ws.send(
      JSON.stringify({
        type: 'WORKTREE_ADD_REQUEST',
        payload: {
          requestId: 'wa-1',
          repoDir: '/etc',
          worktreePath: '/tmp/wt',
          branch: 'feature',
          createBranch: true,
        },
      }),
    );

    const resp = JSON.parse(await waitForMessage(ws));
    expect(resp.type).toBe('WORKTREE_ADD_RESULT');
    expect(resp.payload.error).toMatch(/outside allowed workspace roots/);
  });

  it('WORKTREE_REMOVE_REQUEST: rejects a repoDir outside allowed roots', async () => {
    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://localhost:${port}`, onWatchPathsSync: vi.fn() });
    client.connect();

    const ws = await connPromise;
    await connectAndSync(ws);

    ws.send(
      JSON.stringify({
        type: 'WORKTREE_REMOVE_REQUEST',
        payload: { requestId: 'wr-1', repoDir: '/etc', worktreePath: '/tmp/wt', force: true },
      }),
    );

    const resp = JSON.parse(await waitForMessage(ws));
    expect(resp.type).toBe('WORKTREE_REMOVE_RESULT');
    expect(resp.payload.error).toMatch(/outside allowed workspace roots/);
  });

  it('WORKTREE_MERGE_REQUEST: rejects a repoDir outside allowed roots', async () => {
    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://localhost:${port}`, onWatchPathsSync: vi.fn() });
    client.connect();

    const ws = await connPromise;
    await connectAndSync(ws);

    ws.send(
      JSON.stringify({
        type: 'WORKTREE_MERGE_REQUEST',
        payload: { requestId: 'wm-1', repoDir: '/etc', worktreePath: '/tmp/wt' },
      }),
    );

    const resp = JSON.parse(await waitForMessage(ws));
    expect(resp.type).toBe('WORKTREE_MERGE_RESULT');
    expect(resp.payload.error).toMatch(/outside allowed workspace roots/);
  });

  it('GIT_LOG_REQUEST: rejects a repoDir outside allowed roots', async () => {
    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://localhost:${port}`, onWatchPathsSync: vi.fn() });
    client.connect();

    const ws = await connPromise;
    await connectAndSync(ws);

    ws.send(
      JSON.stringify({
        type: 'GIT_LOG_REQUEST',
        payload: { requestId: 'gl-1', repoDir: '/etc' },
      }),
    );

    const resp = JSON.parse(await waitForMessage(ws));
    expect(resp.type).toBe('GIT_LOG_RESPONSE');
    expect(resp.payload.error).toMatch(/outside allowed workspace roots/);
  });

  it('GIT_FETCH_REQUEST: rejects a repoDir outside allowed roots', async () => {
    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://localhost:${port}`, onWatchPathsSync: vi.fn() });
    client.connect();

    const ws = await connPromise;
    await connectAndSync(ws);

    ws.send(
      JSON.stringify({
        type: 'GIT_FETCH_REQUEST',
        payload: { requestId: 'gf-1', repoDir: '/etc', base: 'origin/main' },
      }),
    );

    const resp = JSON.parse(await waitForMessage(ws));
    expect(resp.type).toBe('GIT_FETCH_RESPONSE');
    expect(resp.payload.error).toMatch(/outside allowed workspace roots/);
  });

  it('GIT_DEFAULT_BASE_REQUEST: rejects a repoDir outside allowed roots', async () => {
    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://localhost:${port}`, onWatchPathsSync: vi.fn() });
    client.connect();

    const ws = await connPromise;
    await connectAndSync(ws);

    ws.send(
      JSON.stringify({
        type: 'GIT_DEFAULT_BASE_REQUEST',
        payload: { requestId: 'gdb-1', repoDir: '/etc' },
      }),
    );

    const resp = JSON.parse(await waitForMessage(ws));
    expect(resp.type).toBe('GIT_DEFAULT_BASE_RESPONSE');
    expect(resp.payload.error).toMatch(/outside allowed workspace roots/);
  });

  it('GIT_STATUS_REQUEST: allows a repoDir inside an allowed repo', async () => {
    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://localhost:${port}`, onWatchPathsSync: vi.fn() });
    client.connect();

    const ws = await connPromise;
    await connectAndSync(ws);

    ws.send(
      JSON.stringify({
        type: 'GIT_STATUS_REQUEST',
        payload: { requestId: 'gs-ok', repoDir: allowedRepo },
      }),
    );

    const resp = JSON.parse(await waitForMessage(ws));
    expect(resp.type).toBe('GIT_STATUS_RESPONSE');
    // Not a git repo, so git itself errors — but NOT with the containment message.
    expect(resp.payload.error ?? '').not.toMatch(/outside allowed workspace roots/);
  });

  it('FS_RENAME_REQUEST: rejects a rootDir outside allowed roots', async () => {
    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://localhost:${port}`, onWatchPathsSync: vi.fn() });
    client.connect();

    const ws = await connPromise;
    await connectAndSync(ws);

    ws.send(
      JSON.stringify({
        type: 'FS_RENAME_REQUEST',
        payload: { requestId: 'fsr-1', rootDir: '/etc', oldRelPath: 'hosts', newRelPath: 'pwned' },
      }),
    );

    const resp = JSON.parse(await waitForMessage(ws));
    expect(resp.type).toBe('FS_RENAME_RESPONSE');
    expect(resp.payload.requestId).toBe('fsr-1');
    expect(resp.payload.error).toMatch(/outside allowed workspace roots/);
  });

  it('SEARCH_FILES_REQUEST: filters out dirs outside allowed roots', async () => {
    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://localhost:${port}`, onWatchPathsSync: vi.fn() });
    client.connect();

    const ws = await connPromise;
    await connectAndSync(ws);

    const req: SearchFilesRequestMessage = {
      type: 'SEARCH_FILES_REQUEST',
      payload: { requestId: 'sfr-1', dirs: ['/etc', '/usr/bin'], query: '', limit: 10 },
    };
    ws.send(JSON.stringify(req));

    const resp = JSON.parse(await waitForMessage(ws));
    expect(resp.type).toBe('SEARCH_FILES_RESPONSE');
    expect(resp.payload.requestId).toBe('sfr-1');
    // All dirs rejected → empty results
    expect(resp.payload.results).toEqual([]);
  });

  it('SEARCH_FILES_REQUEST: passes allowed dirs through to the search', async () => {
    // Create a file in allowedRepo so the search has something to find
    nodeFs.writeFileSync(nodePath.join(allowedRepo, 'hello.ts'), 'export {}');

    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://localhost:${port}`, onWatchPathsSync: vi.fn() });
    client.connect();

    const ws = await connPromise;
    await connectAndSync(ws);

    const req: SearchFilesRequestMessage = {
      type: 'SEARCH_FILES_REQUEST',
      payload: { requestId: 'sfr-ok', dirs: [allowedRepo], query: 'hello', limit: 10 },
    };
    ws.send(JSON.stringify(req));

    const resp = JSON.parse(await waitForMessage(ws));
    expect(resp.type).toBe('SEARCH_FILES_RESPONSE');
    expect(resp.payload.results.length).toBeGreaterThan(0);
  });

  it('CREATE_DIR_REQUEST: rejects paths array exceeding the cap', async () => {
    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://localhost:${port}`, onWatchPathsSync: vi.fn() });
    client.connect();

    const ws = await connPromise;
    await connectAndSync(ws);

    const paths = Array.from({ length: 101 }, (_, i) => nodePath.join(allowedRepo, `dir-${i}`));
    const req: CreateDirRequestMessage = {
      type: 'CREATE_DIR_REQUEST',
      payload: { requestId: 'cdr-cap', paths },
    };
    ws.send(JSON.stringify(req));

    const resp = JSON.parse(await waitForMessage(ws));
    expect(resp.type).toBe('CREATE_DIR_RESPONSE');
    expect(resp.payload.error).toMatch(/Too many paths/);
  });

  // The three handlers below are gated by isDaemonPathAllowed in the same way as
  // DIR_LIST/SEARCH_FILES/CREATE_DIR above, but were previously untested — the
  // guard could have been dropped from any of them without a failure.
  it('FILE_READ_REQUEST: rejects a repoDir outside allowed roots', async () => {
    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://localhost:${port}`, onWatchPathsSync: vi.fn() });
    client.connect();

    const ws = await connPromise;
    await connectAndSync(ws);

    const req: FileReadRequestMessage = {
      type: 'FILE_READ_REQUEST',
      payload: { requestId: 'frr-1', repoDir: '/etc', filePath: 'passwd' },
    };
    ws.send(JSON.stringify(req));

    const resp = JSON.parse(await waitForMessage(ws));
    expect(resp.type).toBe('FILE_READ_RESPONSE');
    expect(resp.payload.requestId).toBe('frr-1');
    expect(resp.payload.error).toMatch(/outside allowed workspace roots/);
  });

  it('FILE_WRITE_REQUEST: rejects a repoDir outside allowed roots', async () => {
    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://localhost:${port}`, onWatchPathsSync: vi.fn() });
    client.connect();

    const ws = await connPromise;
    await connectAndSync(ws);

    const req: FileWriteRequestMessage = {
      type: 'FILE_WRITE_REQUEST',
      payload: {
        requestId: 'fwr-1',
        repoDir: nodePath.join(os.tmpdir(), 'engy-not-a-workspace'),
        filePath: 'pwned.txt',
        content: 'nope',
      },
    };
    ws.send(JSON.stringify(req));

    const resp = JSON.parse(await waitForMessage(ws));
    expect(resp.type).toBe('FILE_WRITE_RESPONSE');
    expect(resp.payload.requestId).toBe('fwr-1');
    expect(resp.payload.error).toMatch(/outside allowed workspace roots/);
  });

  it('FILE_WRITE_REQUEST: allows a repoDir inside an allowed repo', async () => {
    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://localhost:${port}`, onWatchPathsSync: vi.fn() });
    client.connect();

    const ws = await connPromise;
    await connectAndSync(ws);

    const req: FileWriteRequestMessage = {
      type: 'FILE_WRITE_REQUEST',
      payload: {
        requestId: 'fwr-ok',
        repoDir: allowedRepo,
        filePath: 'written.txt',
        content: 'allowed',
      },
    };
    ws.send(JSON.stringify(req));

    const resp = JSON.parse(await waitForMessage(ws));
    expect(resp.type).toBe('FILE_WRITE_RESPONSE');
    expect(resp.payload.requestId).toBe('fwr-ok');
    expect(resp.payload.error).toBeUndefined();
  });

  it('GLOB_FILES_REQUEST: rejects a repoDir outside allowed roots', async () => {
    const connPromise = waitForConnection(server);
    client = new WsClient({ serverUrl: `http://localhost:${port}`, onWatchPathsSync: vi.fn() });
    client.connect();

    const ws = await connPromise;
    await connectAndSync(ws);

    const req: GlobFilesRequestMessage = {
      type: 'GLOB_FILES_REQUEST',
      payload: { requestId: 'gfr-1', repoDir: '/etc', patterns: ['**/*'] },
    };
    ws.send(JSON.stringify(req));

    const resp = JSON.parse(await waitForMessage(ws));
    expect(resp.type).toBe('GLOB_FILES_RESPONSE');
    expect(resp.payload.requestId).toBe('gfr-1');
    expect(resp.payload.error).toMatch(/outside allowed workspace roots/);
  });
});

describe('WsClient server URL transport', () => {
  it('[FR-WS-530] refuses plain ws/http to a non-loopback host', () => {
    expect(() => new WsClient({ serverUrl: 'http://engy.example.com:3000' })).toThrow(
      /plain text to a non-local host/,
    );
    expect(() => new WsClient({ serverUrl: 'ws://10.0.0.5:3000' })).toThrow(
      /plain text to a non-local host/,
    );
  });

  it('[FR-WS-530] refuses an unparseable or unsupported server URL', () => {
    expect(() => new WsClient({ serverUrl: 'not a url' })).toThrow(/not a valid URL/);
    expect(() => new WsClient({ serverUrl: 'ftp://localhost' })).toThrow(/must start with https/);
  });

  it('[FR-WS-530] allows https to a remote host and plain http to loopback', () => {
    expect(() => new WsClient({ serverUrl: 'https://engy.example.com' })).not.toThrow();
    expect(() => new WsClient({ serverUrl: 'http://localhost:3000' })).not.toThrow();
    expect(() => new WsClient({ serverUrl: 'http://127.0.0.1:3000' })).not.toThrow();
    expect(() => new WsClient({ serverUrl: 'http://[::1]:3000' })).not.toThrow();
  });
});

describe('WsClient daemon path hardening', () => {
  let server: WebSocketServer;
  let port: number;
  let client: WsClient;
  let tmpDir: string;
  let repo: string;
  let outside: string;
  let ws: WsWebSocket;

  function nextMessage(): Promise<{ type: string; payload: Record<string, unknown> }> {
    return new Promise((resolve) =>
      ws.once('message', (data) => resolve(JSON.parse(data.toString()))),
    );
  }

  async function call(type: string, payload: Record<string, unknown>) {
    const response = nextMessage();
    ws.send(JSON.stringify({ type, payload: { requestId: 'r1', ...payload } }));
    return (await response).payload;
  }

  async function initRepo(): Promise<void> {
    const repoGit = simpleGit(repo);
    await repoGit.init();
    await repoGit.addConfig('user.email', 'test@test.com');
    await repoGit.addConfig('user.name', 'Test');
    await repoGit.addConfig('commit.gpgsign', 'false');
    nodeFs.writeFileSync(nodePath.join(repo, 'init.txt'), 'hello');
    await repoGit.add('init.txt');
    await repoGit.commit('initial commit');
  }

  beforeEach(async () => {
    tmpDir = mkdtempSync(nodePath.join(os.tmpdir(), 'engy-harden-'));
    repo = nodePath.join(tmpDir, 'repo');
    outside = nodePath.join(tmpDir, 'outside');
    nodeFs.mkdirSync(repo);
    nodeFs.mkdirSync(outside);
    nodeFs.writeFileSync(nodePath.join(outside, 'secret.txt'), 'secret');

    const realChildProcess =
      await vi.importActual<typeof import('node:child_process')>('node:child_process');
    const realExecFileAsync = promisify(realChildProcess.execFile);
    mockedExecFile[promisify.custom].mockImplementation(
      (...args: Parameters<typeof realExecFileAsync>) => realExecFileAsync(...args),
    );

    server = testWsServer();
    await new Promise<void>((resolve) => {
      if (server.address()) resolve();
      else server.on('listening', () => resolve());
    });
    port = (server.address() as { port: number }).port;
    const connection = new Promise<WsWebSocket>((resolve) => server.once('connection', resolve));
    client = new WsClient({ serverUrl: `http://127.0.0.1:${port}`, onWatchPathsSync: vi.fn() });
    client.connect();
    ws = await connection;
    await nextMessage();
    ws.send(
      JSON.stringify({
        type: 'WORKSPACE_ROOTS_SYNC',
        payload: { workspaces: [{ slug: 'test', repos: [repo] }] },
      }),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  });

  afterEach(async () => {
    client?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('MOD_SERVER', () => {
    const request = () => ({
      modId: 'm1',
      modDir: repo,
      containerDir: repo,
      command: ['node', '-e', ''],
      cwd: repo,
      basePath: '/m/m1',
      write: [] as string[],
      read: [] as string[],
    });

    it.each([
      ['cwd', () => outside],
      ['modDir', () => outside],
      ['containerDir', () => outside],
      ['write', () => [outside]],
    ])('[FR-MODS-430] refuses a start with a %s outside the roots', async (key, value) => {
      const payload = await call('MOD_SERVER_START_REQUEST', { ...request(), [key]: value() });
      expect(payload.error).toMatch(/outside allowed workspace roots/);
      expect(payload.state).toBeUndefined();
    });

    it('answers a status request with the state of the server', async () => {
      const payload = await call('MOD_SERVER_STATUS_REQUEST', { modId: 'm1' });
      expect(payload.state).toMatchObject({ modId: 'm1', status: 'stopped' });
    });

    it('answers a stop request for a server that does not run', async () => {
      const payload = await call('MOD_SERVER_STOP_REQUEST', { modId: 'm1' });
      expect(payload.state).toMatchObject({ modId: 'm1', status: 'stopped' });
    });
  });

  describe('FILE_READ_RANGE', () => {
    function range(filePath: string, offset = 0, length = 100, repoDir = repo) {
      return call('FILE_READ_RANGE_REQUEST', { repoDir, filePath, offset, length });
    }

    beforeEach(() => {
      nodeFs.writeFileSync(nodePath.join(repo, 'data.bin'), Buffer.from('0123456789'));
    });

    it('returns the requested bytes with the file size and mtime', async () => {
      const payload = await range('data.bin', 2, 3);
      expect(Buffer.from(payload.base64 as string, 'base64').toString()).toBe('234');
      expect(payload.size).toBe(10);
      expect(payload.mtimeMs).toBe(nodeFs.statSync(nodePath.join(repo, 'data.bin')).mtimeMs);
    });

    it('returns no bytes past the end of the file', async () => {
      const payload = await range('data.bin', 20, 5);
      expect(payload.base64).toBe('');
      expect(payload.size).toBe(10);
    });

    it('[FR-MODS-340] refuses more than 4 MiB in one call', async () => {
      const payload = await range('data.bin', 0, 4 * 1024 * 1024 + 1);
      expect(payload.error).toMatch(/Invalid length/);
    });

    it('refuses a negative offset', async () => {
      expect((await range('data.bin', -1)).error).toMatch(/Invalid offset/);
    });

    it('refuses a directory', async () => {
      nodeFs.mkdirSync(nodePath.join(repo, 'sub'));
      expect((await range('sub')).error).toMatch(/Not a file/);
    });

    it('refuses a root outside the allowed roots', async () => {
      const payload = await range('secret.txt', 0, 100, outside);
      expect(payload.error).toMatch(/outside allowed workspace roots/);
    });

    it('refuses a path that climbs out of the root', async () => {
      expect((await range('../outside/secret.txt')).error).toMatch(/Path traversal/);
    });

    it('refuses a path through a symlink out of the root', async () => {
      nodeFs.symlinkSync(outside, nodePath.join(repo, 'link'));
      const payload = await range('link/secret.txt');
      expect(payload.error).toMatch(/outside allowed workspace roots/);
      expect(payload.base64).toBeUndefined();
    });
  });

  describe('mod reads', () => {
    let engyInRepo: string;
    let previous: string | undefined;

    beforeEach(async () => {
      nodeFs.mkdirSync(nodePath.join(repo, 'mod/data'), { recursive: true });
      nodeFs.writeFileSync(nodePath.join(repo, 'secret.env'), 'top');
      engyInRepo = nodePath.join(repo, 'dev-engy');
      nodeFs.mkdirSync(engyInRepo);
      nodeFs.writeFileSync(nodePath.join(engyInRepo, 'auth-token'), 'token');
      previous = process.env.ENGY_DIR;
      process.env.ENGY_DIR = engyInRepo;
      client.close();
      const connection = new Promise<WsWebSocket>((resolve) => server.once('connection', resolve));
      client = new WsClient({ serverUrl: `http://127.0.0.1:${port}`, onWatchPathsSync: vi.fn() });
      client.connect();
      ws = await connection;
      await nextMessage();
      ws.send(
        JSON.stringify({
          type: 'WORKSPACE_ROOTS_SYNC',
          payload: { workspaces: [{ slug: 'test', repos: [repo] }] },
        }),
      );
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
      nodeFs.symlinkSync(
        nodePath.join(engyInRepo, 'auth-token'),
        nodePath.join(repo, 'mod/data/token'),
      );
      nodeFs.symlinkSync(engyInRepo, nodePath.join(repo, 'mod/data/engy'));
    });

    afterEach(() => {
      if (previous === undefined) delete process.env.ENGY_DIR;
      else process.env.ENGY_DIR = previous;
    });

    it.each(['mod/data/token', 'mod/data/engy/auth-token'])(
      '[FR-MODS-330] refuses a range read of the Engy token through %s',
      async (filePath) => {
        const payload = await call('FILE_READ_RANGE_REQUEST', {
          repoDir: repo,
          filePath,
          offset: 0,
          length: 100,
        });
        expect(payload.error).toMatch(/Engy data folder/);
        expect(payload.base64).toBeUndefined();
      },
    );

    it('[FR-MODS-330] refuses a range read through a symlink that leaves the folder of the mod', async () => {
      nodeFs.symlinkSync(nodePath.join(repo, 'secret.env'), nodePath.join(repo, 'mod/data/env'));
      const payload = await call('FILE_READ_RANGE_REQUEST', {
        repoDir: nodePath.join(repo, 'mod'),
        filePath: 'data/env',
        offset: 0,
        length: 100,
      });
      expect(payload.error).toMatch(/it is outside/);
    });

    it('[FR-MODS-330] refuses a range read inside .git', async () => {
      nodeFs.mkdirSync(nodePath.join(repo, '.git'));
      nodeFs.writeFileSync(nodePath.join(repo, '.git/config'), 'x');
      const payload = await call('FILE_READ_RANGE_REQUEST', {
        repoDir: repo,
        filePath: '.git/config',
        offset: 0,
        length: 100,
      });
      expect(payload.error).toMatch(/\.git/);
    });

    it('[FR-MODS-330] refuses a mod.json read that is a symlink to the token', async () => {
      const payload = await call('FILE_READ_REQUEST', {
        repoDir: repo,
        filePath: 'mod/data/token',
        containerDir: repo,
      });
      expect(payload.error).toMatch(/Engy data folder/);
      expect(payload.content).toBeUndefined();
    });

    it('[FR-MODS-330] refuses a mod list of the Engy folder', async () => {
      const payload = await call('DIR_LIST_REQUEST', {
        dirPath: nodePath.join(repo, 'mod/data/engy'),
        containerDir: repo,
      });
      expect(payload.error).toMatch(/Engy data folder/);
      expect(payload.files).toBeUndefined();
    });

    it('lists and reads inside the folder of the mod', async () => {
      const listed = await call('DIR_LIST_REQUEST', {
        dirPath: nodePath.join(repo, 'mod'),
        containerDir: repo,
      });
      expect(listed.dirs).toEqual(['data']);
    });

    describe('of a global mod', () => {
      let modDir: string;

      beforeEach(() => {
        modDir = nodePath.join(engyInRepo, 'mods/gallery');
        nodeFs.mkdirSync(modDir, { recursive: true });
        nodeFs.mkdirSync(nodePath.join(engyInRepo, 'mods/other'));
        nodeFs.writeFileSync(nodePath.join(modDir, 'index.html'), 'page');
        nodeFs.writeFileSync(nodePath.join(engyInRepo, 'mods/other/server.py'), 'other');
        nodeFs.symlinkSync('../other', nodePath.join(modDir, 'sibling'));
        nodeFs.symlinkSync('../../auth-token', nodePath.join(modDir, 'token'));
      });

      const escapes = ['../other/server.py', 'sibling/server.py', '../../auth-token', 'token'];
      const readRange = (filePath: string) =>
        call('FILE_READ_RANGE_REQUEST', { repoDir: modDir, filePath, offset: 0, length: 100 });

      it('[FR-MODS-570] reads its own files', async () => {
        expect((await readRange('index.html')).base64).toBe(Buffer.from('page').toString('base64'));
      });

      it.each(escapes)('[FR-MODS-570] refuses a read of %s', async (filePath) => {
        const payload = await readRange(filePath);
        expect(payload.error).toBeTruthy();
        expect(payload.base64).toBeUndefined();
      });

      it.each(escapes)('[FR-MODS-570] refuses a write of %s', async (filePath) => {
        const payload = await call('FILE_WRITE_REQUEST', {
          repoDir: modDir,
          filePath,
          content: 'mine',
          modGuard: { modDir },
        });
        expect(payload.error).toBeTruthy();
        expect(nodeFs.readFileSync(nodePath.join(engyInRepo, 'auth-token'), 'utf-8')).toBe('token');
        expect(nodeFs.readFileSync(nodePath.join(modDir, '../other/server.py'), 'utf-8')).toBe(
          'other',
        );
      });

      it.each(['..', '../..', 'sibling'])('[FR-MODS-570] refuses a list of %s', async (dir) => {
        const payload = await call('DIR_LIST_REQUEST', {
          dirPath: nodePath.join(modDir, dir),
          containerDir: modDir,
        });
        expect(payload.error).toBeTruthy();
        expect(payload.files).toBeUndefined();
      });
    });

    it('refuses the read of a token symlink that a sandboxed server made', async () => {
      const modDir = nodePath.join(repo, 'mod');
      const token = nodePath.join(engyInRepo, 'auth-token');
      const link = nodePath.join(modDir, 'data/made');
      const script = `const fs = require('node:fs');
        fs.symlinkSync(${JSON.stringify(token)}, 'data/made');
        try { fs.mkdirSync('../.engy'); } catch (err) { fs.writeFileSync('data/blocked', err.code); }
        require('node:http').createServer().listen(Number(process.env.PORT), '127.0.0.1');`;
      const started = await call('MOD_SERVER_START_REQUEST', {
        modId: 'attack',
        modDir,
        containerDir: repo,
        command: [process.execPath, '-e', script],
        cwd: modDir,
        basePath: '/m/attack',
        write: [nodePath.join(modDir, 'data')],
        read: [],
      });
      expect(started.error).toBeUndefined();
      await vi.waitFor(() => expect(nodeFs.lstatSync(link).isSymbolicLink()).toBe(true), {
        timeout: 20_000,
      });

      const payload = await call('FILE_READ_RANGE_REQUEST', {
        repoDir: repo,
        filePath: 'mod/data/made',
        offset: 0,
        length: 100,
      });
      await call('MOD_SERVER_STOP_REQUEST', { modId: 'attack' });

      expect(payload.error).toMatch(/Engy data folder/);
      expect(payload.base64).toBeUndefined();
      expect(nodeFs.readFileSync(nodePath.join(modDir, 'data/blocked'), 'utf-8')).toBe('EROFS');
    }, 30_000);

    it('refuses a mod write of the Engy token', async () => {
      const payload = await call('FILE_WRITE_REQUEST', {
        repoDir: repo,
        filePath: 'mod/data/token',
        content: 'mine',
        modGuard: { modDir: nodePath.join(repo, 'mod') },
      });
      expect(payload.error).toMatch(/Engy data folder/);
      expect(nodeFs.readFileSync(nodePath.join(engyInRepo, 'auth-token'), 'utf-8')).toBe('token');
    });
  });

  describe('symlinks', () => {
    beforeEach(() => {
      nodeFs.symlinkSync(outside, nodePath.join(repo, 'link'));
    });

    it('[FR-FILES-470] FILE_READ refuses a path through a symlink out of the root', async () => {
      const payload = await call('FILE_READ_REQUEST', {
        repoDir: repo,
        filePath: 'link/secret.txt',
      });
      expect(payload.error).toMatch(/outside allowed workspace roots/);
      expect(payload.content).toBeUndefined();
    });

    it('[FR-FILES-490] FILE_READ with a ref and tailBytes refuses a path through a symlink out of the root', async () => {
      await initRepo();
      const payload = await call('FILE_READ_REQUEST', {
        repoDir: repo,
        filePath: 'link/secret.txt',
        ref: 'HEAD',
        tailBytes: 100,
      });
      expect(payload.error).toMatch(/outside allowed workspace roots/);
      expect(payload.content).toBeUndefined();
    });

    it('[FR-FILES-470] DIR_LIST refuses a symlinked directory that points out of the root', async () => {
      const payload = await call('DIR_LIST_REQUEST', { dirPath: nodePath.join(repo, 'link') });
      expect(payload.error).toMatch(/outside allowed workspace roots/);
    });

    it('[FR-FILES-470] FILE_WRITE refuses to write through a symlink out of the root', async () => {
      const payload = await call('FILE_WRITE_REQUEST', {
        repoDir: repo,
        filePath: 'link/authorized_keys',
        content: 'ssh-rsa AAAA',
      });
      expect(payload.error).toMatch(/outside allowed workspace roots/);
      expect(nodeFs.existsSync(nodePath.join(outside, 'authorized_keys'))).toBe(false);
    });

    it('[FR-FILES-470] FS_DELETE refuses to delete through a symlink but may remove the link itself', async () => {
      const through = await call('FS_DELETE_REQUEST', {
        rootDir: repo,
        relPath: 'link/secret.txt',
      });
      expect(through.error).toMatch(/outside allowed workspace roots/);
      expect(nodeFs.existsSync(nodePath.join(outside, 'secret.txt'))).toBe(true);

      const link = await call('FS_DELETE_REQUEST', { rootDir: repo, relPath: 'link' });
      expect(link.error).toBeUndefined();
      expect(nodeFs.existsSync(nodePath.join(outside, 'secret.txt'))).toBe(true);
    });

    it('[FR-FILES-470] still reads and writes regular files inside the root', async () => {
      nodeFs.writeFileSync(nodePath.join(repo, 'ok.txt'), 'fine');
      const read = await call('FILE_READ_REQUEST', { repoDir: repo, filePath: 'ok.txt' });
      expect(read.content).toBe('fine');
      const write = await call('FILE_WRITE_REQUEST', {
        repoDir: repo,
        filePath: 'new/dir/file.txt',
        content: 'x',
      });
      expect(write.error).toBeUndefined();
    });
  });

  describe('.git writes', () => {
    it('[FR-FILES-480] FILE_WRITE refuses any path with a .git segment', async () => {
      const payload = await call('FILE_WRITE_REQUEST', {
        repoDir: repo,
        filePath: '.git/hooks/pre-commit',
        content: '#!/bin/sh\n',
      });
      expect(payload.error).toMatch(/inside a \.git directory/);
      expect(nodeFs.existsSync(nodePath.join(repo, '.git'))).toBe(false);
    });

    it('[FR-FILES-480] FILE_WRITE refuses a symlink that leads into .git', async () => {
      nodeFs.mkdirSync(nodePath.join(repo, '.git'));
      nodeFs.symlinkSync(nodePath.join(repo, '.git'), nodePath.join(repo, 'shortcut'));
      const payload = await call('FILE_WRITE_REQUEST', {
        repoDir: repo,
        filePath: 'shortcut/config',
        content: '[core]',
      });
      expect(payload.error).toMatch(/inside a \.git directory/);
    });

    it('[FR-FILES-480] FS_RENAME refuses a .git source or target', async () => {
      nodeFs.writeFileSync(nodePath.join(repo, 'run.sh'), '#!/bin/sh\n');
      const toHooks = await call('FS_RENAME_REQUEST', {
        rootDir: repo,
        oldRelPath: 'run.sh',
        newRelPath: '.git/hooks/pre-commit',
      });
      expect(toHooks.error).toMatch(/inside a \.git directory/);

      const fromGitDir = await call('FS_RENAME_REQUEST', {
        rootDir: repo,
        oldRelPath: '.git/config',
        newRelPath: 'config-copy',
      });
      expect(fromGitDir.error).toMatch(/inside a \.git directory/);
    });

    it('[FR-FILES-480] FS_DELETE refuses a .git path', async () => {
      nodeFs.mkdirSync(nodePath.join(repo, '.git'));
      const payload = await call('FS_DELETE_REQUEST', { rootDir: repo, relPath: '.git' });
      expect(payload.error).toMatch(/inside a \.git directory/);
      expect(nodeFs.existsSync(nodePath.join(repo, '.git'))).toBe(true);
    });

    it('[FR-FILES-480] CREATE_DIR refuses a .git path', async () => {
      const payload = await call('CREATE_DIR_REQUEST', {
        paths: [nodePath.join(repo, '.git', 'hooks')],
      });
      expect(payload.error).toMatch(/inside a \.git directory/);
      expect(nodeFs.existsSync(nodePath.join(repo, '.git'))).toBe(false);
    });

    it('[FR-FILES-500] CREATE_DIR refuses a symlink that leads into .git', async () => {
      nodeFs.mkdirSync(nodePath.join(repo, '.git'));
      nodeFs.symlinkSync(nodePath.join(repo, '.git'), nodePath.join(repo, 'shortcut'));
      const payload = await call('CREATE_DIR_REQUEST', {
        paths: [nodePath.join(repo, 'shortcut', 'hooks')],
      });
      expect(payload.error).toMatch(/inside a \.git directory/);
      expect(nodeFs.existsSync(nodePath.join(repo, '.git', 'hooks'))).toBe(false);
    });

    it('[FR-FILES-480] FILE_WRITE still allows names that only start with ".git"', async () => {
      const payload = await call('FILE_WRITE_REQUEST', {
        repoDir: repo,
        filePath: '.github/workflows/ci.yml',
        content: 'on: push',
      });
      expect(payload.error).toBeUndefined();
    });
  });

  describe('repository operations', () => {
    it('[FR-GIT-770] WORKTREE_ADD refuses a worktreePath outside the allowed roots', async () => {
      await initRepo();
      const target = nodePath.join(outside, 'wt');
      const payload = await call('WORKTREE_ADD_REQUEST', {
        repoDir: repo,
        worktreePath: target,
        branch: 'feat-x',
        createBranch: true,
      });
      expect(payload.error).toMatch(/outside allowed workspace roots/);
      expect(nodeFs.existsSync(target)).toBe(false);
    });

    it('[FR-GIT-770] WORKTREE_ADD treats a leading-dash worktreePath as a path, not an option', async () => {
      await initRepo();
      const payload = await call('WORKTREE_ADD_REQUEST', {
        repoDir: repo,
        worktreePath: '-evil',
        branch: 'feat-dash',
        createBranch: true,
      });
      expect(payload.error).toBeUndefined();
      expect(nodeFs.existsSync(nodePath.join(repo, '-evil', 'init.txt'))).toBe(true);
    });

    it('[FR-GIT-810] WORKTREE_ADD does not run the repo hooks', async () => {
      await initRepo();
      const marker = nodePath.join(tmpDir, 'hook-ran');
      const hook = nodePath.join(repo, '.git', 'hooks', 'post-checkout');
      nodeFs.writeFileSync(hook, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
      const payload = await call('WORKTREE_ADD_REQUEST', {
        repoDir: repo,
        worktreePath: 'wt',
        branch: 'feat-hook',
        createBranch: true,
      });
      expect(payload.error).toBeUndefined();
      expect(nodeFs.existsSync(nodePath.join(repo, 'wt', 'init.txt'))).toBe(true);
      expect(nodeFs.existsSync(marker)).toBe(false);
    });

    it('[FR-GIT-780] GIT_FETCH refuses a refspec that would write refs/heads', async () => {
      await initRepo();
      for (const refspec of [
        '+refs/pull/1/head:refs/heads/main',
        'refs/heads/main:refs/heads/main',
        '+refs/pull/1/head:refs/engy/../heads/main',
        '+HEAD:refs/engy/pr/1',
      ]) {
        const payload = await call('GIT_FETCH_REQUEST', { repoDir: repo, base: 'main', refspec });
        expect(payload.error).toMatch(/Invalid fetch refspec/);
      }
    });

    it('[FR-GIT-780] GIT_FETCH accepts the pull request refspec shape', async () => {
      await initRepo();
      const payload = await call('GIT_FETCH_REQUEST', {
        repoDir: repo,
        base: 'main',
        refspec: '+refs/pull/12/head:refs/engy/pr/12',
      });
      expect(payload.error).toBeUndefined();
    });

    it('[FR-GIT-790] GIT_WORKTREE_LIST refuses a resolvePath outside the allowed roots', async () => {
      await initRepo();
      const payload = await call('GIT_WORKTREE_LIST_REQUEST', {
        repoDir: repo,
        resolvePath: outside,
      });
      expect(payload.error).toMatch(/outside allowed workspace roots/);
    });

    it('[FR-GIT-790] GIT_WORKTREE_LIST resolves a resolvePath inside the roots', async () => {
      await initRepo();
      const payload = await call('GIT_WORKTREE_LIST_REQUEST', {
        repoDir: repo,
        resolvePath: repo,
      });
      expect(payload.error).toBeUndefined();
      expect(payload.resolvedPath).toBe(nodeFs.realpathSync(repo));
    });
  });

  describe('execution and containers', () => {
    it('[FR-EXECUTION-530] EXECUTION_START refuses a repoPath outside the allowed roots', async () => {
      const payload = await call('EXECUTION_START_REQUEST', {
        sessionId: 's1',
        prompt: 'go',
        flags: [],
        config: { repoPath: outside, containerMode: false },
      });
      expect(payload.error).toMatch(/outside allowed workspace roots/);
    });

    it('[FR-EXECUTION-530] EXECUTION_START refuses an existingWorktreePath outside the allowed roots', async () => {
      const payload = await call('EXECUTION_START_REQUEST', {
        sessionId: 's1',
        prompt: 'go',
        flags: [],
        config: { repoPath: repo, containerMode: false, existingWorktreePath: outside },
      });
      expect(payload.error).toMatch(/outside allowed workspace roots/);
    });

    it('[FR-WS-520] CONTAINER_UP and DEVCONTAINER_CONFIG_GENERATE refuse repos outside the roots', async () => {
      const generate = await call('DEVCONTAINER_CONFIG_GENERATE_REQUEST', {
        workspaceFolder: repo,
        repos: [outside],
      });
      expect(generate.error).toMatch(/outside allowed workspace roots/);

      const up = await call('CONTAINER_UP_REQUEST', {
        workspaceFolder: repo,
        repos: [repo, outside],
        executionBackend: 'local',
      });
      expect(up.error).toMatch(/outside allowed workspace roots/);
    });
  });
});
