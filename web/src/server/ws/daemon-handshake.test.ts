import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { WebSocket } from 'ws';
import { createAppState, type AppState } from '../trpc/context';
import { createWebSocketServer } from './server';
import { createTerminalRelayWebSocketServer } from './terminal-server';
import type { Socket } from 'node:net';
import { DAEMON_SUBPROTOCOL, MAX_PENDING_DAEMON_SOCKETS } from '../lib/daemon-secret';
import { TEST_DAEMON_SECRET, connectDaemonSocket } from './daemon-handshake-test-helper';

const HANDSHAKE_TIMEOUT_MS = 300;

describe('daemon handshake', () => {
  let state: AppState;
  let server: Server;
  let port: number;
  let clients: WebSocket[];

  function open(path: string): Promise<WebSocket> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, DAEMON_SUBPROTOCOL);
    clients.push(ws);
    return new Promise((resolve, reject) => {
      ws.once('open', () => resolve(ws));
      ws.once('error', reject);
    });
  }

  function connectDaemon(path: string): Promise<WebSocket> {
    return connectDaemonSocket(`ws://127.0.0.1:${port}${path}`, TEST_DAEMON_SECRET, (ws) =>
      clients.push(ws),
    );
  }

  function closed(ws: WebSocket): Promise<{ code: number; reason: string }> {
    return new Promise((resolve) =>
      ws.once('close', (code, reason) => resolve({ code, reason: reason.toString() })),
    );
  }

  beforeEach(async () => {
    clients = [];
    state = createAppState();
    const opts = { daemonSecret: TEST_DAEMON_SECRET, handshakeTimeoutMs: HANDSHAKE_TIMEOUT_MS };
    const mainWss = createWebSocketServer(state, opts);
    const relayWss = createTerminalRelayWebSocketServer(state, opts);
    server = createServer();
    server.on('upgrade', (req, socket, head) => {
      const wss = req.url === '/ws' ? mainWss : relayWss;
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as { port: number }).port;
  });

  afterEach(async () => {
    for (const ws of clients) ws.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  describe('/ws', () => {
    it('[FR-WS-1560] registers a daemon that proves the secret', async () => {
      const ws = await connectDaemon('/ws');
      ws.send(JSON.stringify({ type: 'REGISTER', payload: {} }));
      await vi.waitFor(() => expect(state.daemon).not.toBeNull());
    });

    it('[FR-WS-1561] refuses a peer with the wrong secret and keeps the live daemon', async () => {
      const live = await connectDaemon('/ws');
      live.send(JSON.stringify({ type: 'REGISTER', payload: {} }));
      await vi.waitFor(() => expect(state.daemon).not.toBeNull());
      const liveServerSide = state.daemon;

      let intruderClosed: Promise<{ code: number; reason: string }> | undefined;
      await expect(
        connectDaemonSocket(`ws://127.0.0.1:${port}/ws`, 'not-the-secret', (ws) => {
          intruderClosed = closed(ws);
          clients.push(ws);
        }),
      ).rejects.toThrow();
      expect((await intruderClosed)?.code).toBe(1006);

      expect(state.daemon).toBe(liveServerSide);
      expect(live.readyState).toBe(WebSocket.OPEN);
    });

    it('[FR-WS-1561] ignores REGISTER sent before the handshake and drops the socket', async () => {
      const ws = await open('/ws');
      const done = closed(ws);
      ws.send(JSON.stringify({ type: 'REGISTER', payload: {} }));

      expect((await done).code).toBe(1006);
      expect(state.daemon).toBeNull();
    });

    it('[FR-WS-1561] terminates a socket that does not finish the handshake in time', async () => {
      const ws = await open('/ws');

      const result = await closed(ws);
      expect(result.code).toBe(1006);
      expect(state.daemon).toBeNull();
    });

    it('[FR-WS-1570] closes a daemon socket that sends a frame over the size limit', async () => {
      const ws = await connectDaemon('/ws');
      const done = closed(ws);
      ws.send(Buffer.alloc(65 * 1024 * 1024));

      expect((await done).code).toBe(1009);
    });
  });

  describe('/ws/terminal-relay', () => {
    it('[FR-WS-1560] makes an accepted socket the relay', async () => {
      const ws = await connectDaemon('/ws/terminal-relay');
      await vi.waitFor(() => expect(state.terminalDaemon).not.toBeNull());
      expect(ws.readyState).toBe(WebSocket.OPEN);
    });

    it('[FR-WS-1561] keeps the live relay when an unauthenticated socket opens and closes', async () => {
      await connectDaemon('/ws/terminal-relay');
      await vi.waitFor(() => expect(state.terminalDaemon).not.toBeNull());
      const liveRelay = state.terminalDaemon;
      state.daemonTerminalSessions.synced = true;

      const intruder = await open('/ws/terminal-relay');
      const intruderClosed = closed(intruder);
      intruder.close();
      await intruderClosed;

      expect(state.terminalDaemon).toBe(liveRelay);
      expect(state.daemonTerminalSessions.synced).toBe(true);
    });

    it('[FR-WS-1561] does not make a peer with only the master token the relay', async () => {
      const ws = await open('/ws/terminal-relay');
      const done = closed(ws);
      ws.send(JSON.stringify({ t: 'sync', sessionIds: [] }));

      expect((await done).code).toBe(1006);
      expect(state.terminalDaemon).toBeNull();
    });

    it('[FR-WS-1570] closes a relay socket that sends a frame over the size limit', async () => {
      const ws = await connectDaemon('/ws/terminal-relay');
      const done = closed(ws);
      ws.send(Buffer.alloc(17 * 1024 * 1024));

      expect((await done).code).toBe(1009);
    });
  });

  describe('hostile peers', () => {
    it('[FR-WS-1561] survives a malformed frame sent after a failed handshake', async () => {
      const uncaught = vi.fn();
      process.on('uncaughtException', uncaught);
      try {
        const ws = await open('/ws');
        const done = closed(ws);
        ws.send(JSON.stringify({ type: 'REGISTER', payload: {} }));
        const rawSocket = (ws as unknown as { _socket: Socket })._socket;
        rawSocket.write(Buffer.from([0x83, 0x80, 0, 0, 0, 0]));
        await done;
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(uncaught).not.toHaveBeenCalled();
      } finally {
        process.off('uncaughtException', uncaught);
      }
    });

    it('[FR-WS-1561] terminates a handshake frame larger than a few kilobytes', async () => {
      const ws = await open('/ws');
      const done = closed(ws);
      ws.send(Buffer.alloc(8 * 1024));

      expect((await done).code).toBe(1006);
      expect(state.daemon).toBeNull();
    });

    it('[FR-WS-1561] terminates unauthenticated sockets beyond the pending limit', async () => {
      const first = await Promise.all(
        Array.from({ length: MAX_PENDING_DAEMON_SOCKETS }, () => open('/ws')),
      );
      const extra = await open('/ws');

      expect((await closed(extra)).code).toBe(1006);
      expect(first.every((ws) => ws.readyState === WebSocket.OPEN)).toBe(true);
    });
  });
});
