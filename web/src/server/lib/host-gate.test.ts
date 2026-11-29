import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { connect } from 'node:net';
import { getNetworkConfig, resetNetworkConfig } from './network-config';
import {
  rejectDaemonUpgradeWithOrigin,
  rejectDisallowedHttpHost,
  rejectDisallowedUpgradeHost,
} from './host-gate';

const ENV_KEYS = ['ENGY_BIND_HOST', 'ENGY_AUTH_MODE', 'ENGY_AUTH_TOKEN', 'ENGY_ALLOWED_ORIGINS'];

describe('host gate', () => {
  const saved: Record<string, string | undefined> = {};
  let server: Server;
  let port: number;

  beforeEach(async () => {
    for (const key of ENV_KEYS) saved[key] = process.env[key];
    process.env.ENGY_BIND_HOST = '127.0.0.1';
    process.env.ENGY_AUTH_MODE = 'token';
    process.env.ENGY_AUTH_TOKEN = 'token-0123456789';
    delete process.env.ENGY_ALLOWED_ORIGINS;
    resetNetworkConfig();
    getNetworkConfig();

    server = createServer((req, res) => {
      if (rejectDisallowedHttpHost(req, res)) return;
      res.end('ok');
    });
    server.on('upgrade', (req, socket) => {
      if (rejectDisallowedUpgradeHost(req, socket)) return;
      if (rejectDaemonUpgradeWithOrigin(req, socket)) return;
      socket.end('HTTP/1.1 200 OK\r\n\r\n');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    resetNetworkConfig();
  });

  function get(host: string): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      const req = request({ port, host: '127.0.0.1', headers: { Host: host } }, (res) => {
        let body = '';
        res.on('data', (chunk: Buffer) => (body += chunk.toString()));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      });
      req.on('error', reject);
      req.end();
    });
  }

  function upgrade(headers: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
      const socket = connect(port, '127.0.0.1', () => {
        socket.write(
          ['GET /ws HTTP/1.1', ...headers, 'Connection: Upgrade', 'Upgrade: websocket', '', ''].join(
            '\r\n',
          ),
        );
      });
      let data = '';
      socket.on('data', (chunk: Buffer) => (data += chunk.toString()));
      socket.on('close', () => resolve(data));
      socket.on('error', reject);
    });
  }

  it('[FR-WS-1580] answers 403 to an HTTP request with a foreign Host header', async () => {
    const result = await get('attacker.example');
    expect(result.status).toBe(403);
    expect(result.body).toMatch(/ENGY_ALLOWED_ORIGINS/);
  });

  it('[FR-WS-1580] serves an HTTP request with a loopback Host header', async () => {
    expect((await get(`localhost:${port}`)).status).toBe(200);
  });

  it('[FR-WS-1580] answers 403 to an upgrade with a foreign Host header', async () => {
    expect(await upgrade(['Host: attacker.example'])).toMatch(/^HTTP\/1.1 403/);
  });

  it('[FR-WS-1590] answers 403 to a daemon upgrade that carries an Origin header', async () => {
    const response = await upgrade([`Host: localhost:${port}`, 'Origin: https://evil.example']);
    expect(response).toMatch(/^HTTP\/1.1 403/);
  });

  it('[FR-WS-1590] lets a daemon upgrade without an Origin header through', async () => {
    expect(await upgrade([`Host: localhost:${port}`])).toMatch(/^HTTP\/1.1 200/);
  });
});
