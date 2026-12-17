import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import { attachMCP } from './index';
import { agentTokenFor, getNetworkConfig, resetNetworkConfig } from '../lib/network-config';
import { setupTestDb, type TestContext } from '../trpc/test-helpers';
import { getAppState } from '../trpc/context';

const MASTER = 'master-token-0123456789';

const initializeBody = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'test', version: '0' },
  },
});

describe('MCP endpoint', () => {
  let ctx: TestContext;
  let server: Server;
  let port: number;
  const saved = { mode: process.env.ENGY_AUTH_MODE, token: process.env.ENGY_AUTH_TOKEN };

  beforeEach(async () => {
    ctx = setupTestDb();
    process.env.ENGY_AUTH_MODE = 'token';
    process.env.ENGY_AUTH_TOKEN = MASTER;
    resetNetworkConfig();
    getNetworkConfig();
    getAppState().terminalSessionMeta.set('sess-a', {
      scopeType: 'project',
      scopeLabel: 'a',
      workingDir: '/tmp',
      cols: 80,
      rows: 24,
    });
    server = createServer();
    attachMCP(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    port = typeof addr === 'object' && addr ? addr.port : 0;
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
    for (const [key, value] of [
      ['ENGY_AUTH_MODE', saved.mode],
      ['ENGY_AUTH_TOKEN', saved.token],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetNetworkConfig();
    ctx.cleanup();
  });

  async function post(path: string, token?: string): Promise<number> {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...(token ? { 'x-engy-token': token } : {}),
      },
      body: initializeBody,
    });
    await res.body?.cancel();
    return res.status;
  }

  it('[FR-WS-300] should accept the agent token on its own /mcp/<sessionId>', async () => {
    expect(await post('/mcp/sess-a', agentTokenFor('sess-a')!)).not.toBe(401);
  });

  it('[FR-WS-300] should accept the master token on /mcp/<sessionId> and plain /mcp', async () => {
    expect(await post('/mcp/sess-a', MASTER)).not.toBe(401);
    expect(await post('/mcp', MASTER)).not.toBe(401);
  });

  it('[FR-WS-300] should reject the agent token of a session that is not live', async () => {
    getAppState().terminalSessionMeta.delete('sess-a');
    expect(await post('/mcp/sess-a', agentTokenFor('sess-a')!)).toBe(401);
  });

  it('[FR-WS-300] should reject the agent token for another session', async () => {
    expect(await post('/mcp/sess-b', agentTokenFor('sess-a')!)).toBe(401);
  });

  it('[FR-WS-300] should reject the agent token on plain /mcp', async () => {
    expect(await post('/mcp', agentTokenFor('sess-a')!)).toBe(401);
  });

  it('[FR-WS-300] should reject a request with no token', async () => {
    expect(await post('/mcp/sess-a')).toBe(401);
  });

  describe('session routing', () => {
    function send(method: string, sessionId: string, body?: string): Promise<Response> {
      return fetch(`http://127.0.0.1:${port}/mcp`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'x-engy-token': MASTER,
          'mcp-session-id': sessionId,
        },
        body,
      });
    }

    const toolCallBody = JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'listWorkspaces', arguments: {} },
    });

    it('[FR-MCP-045] should answer a POST for an unknown session with 404 so the client starts a new one', async () => {
      const res = await send('POST', 'evicted-session', toolCallBody);

      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'Session not found' });
    });

    it('[FR-MCP-040] should answer a GET or DELETE for an unknown session with 404', async () => {
      for (const method of ['GET', 'DELETE']) {
        const res = await send(method, 'evicted-session');
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({ error: 'Session not found' });
      }
    });
  });
});
