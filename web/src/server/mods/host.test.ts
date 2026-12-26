import fs from 'node:fs';
import http, { type IncomingHttpHeaders, type Server } from 'node:http';
import net, { type AddressInfo, type Socket } from 'node:net';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { workspaces } from '../db/schema';
import { resetNetworkConfig, rotateAuthToken } from '../lib/network-config';
import { setupTestDb, type TestContext } from '../trpc/test-helpers';
import { startModHost } from './host';
import { listMods } from './loader';
import { setModServerState } from './server-state';
import { createModTicket } from './session';

// The daemon is the boundary: repo files come from disk here, with the daemon's messages.
vi.mock('../ws/server', async () => {
  const { readdirSync, readFileSync, statSync } = await import('node:fs');
  const { join } = await import('node:path');
  return {
    dispatchModDirList: async (_containerDir: string, dir: string) => ({
      dirs: readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name),
      files: [],
    }),
    dispatchModFileRead: async (dir: string, file: string) => ({
      content: readFileSync(join(dir, file), 'utf-8'),
    }),
    dispatchFileReadRange: async (dir: string, file: string, offset: number, length: number) => {
      const full = join(dir, file);
      const info = statSync(full);
      if (!info.isFile()) throw new Error(`Not a file: ${full}`);
      return {
        size: info.size,
        mtimeMs: info.mtimeMs,
        base64: readFileSync(full)
          .subarray(offset, offset + length)
          .toString('base64'),
      };
    },
  };
});

const ENGY_ORIGIN = 'http://localhost:3000';

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
  text: string;
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => {
    if (server.listening) resolve((server.address() as AddressInfo).port);
    else server.once('listening', () => resolve((server.address() as AddressInfo).port));
  });
}

describe('mod host', () => {
  let ctx: TestContext;
  let host: Server;
  let upstream: Server | null;
  let upstreamSockets: Socket[];
  let port: number;
  let ids: Record<string, string>;

  function request(
    urlPath: string,
    {
      headers = {},
      method = 'GET',
      body,
    }: { headers?: Record<string, string>; method?: string; body?: string } = {},
  ): Promise<Answer> {
    return new Promise((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port, path: urlPath, method, headers },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            const data = Buffer.concat(chunks);
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: data,
              text: data.toString('utf-8'),
            });
          });
          res.on('error', reject);
        },
      );
      req.on('error', reject);
      req.end(body);
    });
  }

  function writeFiles(root: string, files: Record<string, string>): void {
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(root, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
    }
  }

  async function openSession(modPath: string): Promise<string> {
    const ticket = createModTicket({ engyOrigin: ENGY_ORIGIN, path: modPath });
    const answer = await request(`/_open?ticket=${ticket}`);
    return answer.headers['set-cookie']![0].split(';')[0];
  }

  beforeEach(async () => {
    ctx = setupTestDb();
    resetNetworkConfig();
    const workspaceDir = path.join(ctx.tmpDir, 'ws');
    const repo = path.join(ctx.tmpDir, 'repo');
    writeFiles(path.join(workspaceDir, 'mods'), {
      'notes/mod.json': '{ "name": "Notes" }',
      'notes/index.html': '<h1>notes</h1>',
      'notes/sub/index.html': '<h1>sub</h1>',
      'notes/data.bin': '0123456789',
      'notes/app.ts': "import { who } from './lib/who';\nconsole.log(who);",
      'notes/lib/who.ts': "export const who: string = 'from-lib';",
      'notes/.env': 'SECRET=1',
      'api/mod.json': '{ "name": "Api", "server": { "command": ["serve"] } }',
      'based/mod.json':
        '{ "name": "Based", "server": { "command": ["serve"], "keepBasePath": true } }',
    });
    writeFiles(path.join(repo, '.engy', 'mods'), {
      'songs/mod.json': '{ "name": "Songs" }',
      'songs/index.html': '<h1>songs</h1>',
      'songs/data.bin': '0123456789',
    });
    fs.writeFileSync(path.join(ctx.tmpDir, 'outside.txt'), 'outside');
    fs.symlinkSync(
      path.join(ctx.tmpDir, 'outside.txt'),
      path.join(workspaceDir, 'mods', 'notes', 'link.txt'),
    );
    ctx.db
      .insert(workspaces)
      .values({ name: 'W', slug: 'w', docsDir: workspaceDir, repos: [repo] })
      .run();

    const { mods } = await listMods(ctx.state, { workspaceId: 1, projectId: 1 });
    ids = Object.fromEntries(mods.map((mod) => [mod.name, mod.id]));
    host = startModHost(ctx.state, { port: 0, bindHost: '127.0.0.1' });
    port = await listen(host);
    upstream = null;
    upstreamSockets = [];
  });

  afterEach(async () => {
    for (const socket of upstreamSockets) socket.destroy();
    upstream?.closeAllConnections();
    upstream?.close();
    host.closeAllConnections();
    await new Promise((resolve) => host.close(resolve));
    delete process.env.ENGY_MODS_URL;
    resetNetworkConfig();
    ctx.cleanup();
  });

  describe('session', () => {
    it('[FR-MODS-170] should set a strict HttpOnly cookie and redirect without the ticket', async () => {
      const modPath = `/m/${ids.Notes}/index.html`;
      const ticket = createModTicket({ engyOrigin: ENGY_ORIGIN, path: modPath });

      const answer = await request(`/_open?ticket=${ticket}`, {
        headers: { 'sec-fetch-site': 'same-site' },
      });

      expect(answer.status).toBe(302);
      expect(answer.headers.location).toBe(modPath);
      expect(answer.headers['set-cookie']).toEqual([
        expect.stringMatching(
          new RegExp(`^engy_mods_\\d+=.+; HttpOnly; SameSite=Strict; Path=/m/${ids.Notes}$`),
        ),
        expect.stringMatching(/^engy_mods_\d+=.+; HttpOnly; SameSite=Strict; Path=\/engy.js$/),
      ]);
    });

    it('[FR-MODS-170] should mark the cookie Secure when the public origin is https', async () => {
      process.env.ENGY_MODS_URL = 'https://pc.tail.ts.net:8443';
      const ticket = createModTicket({ engyOrigin: ENGY_ORIGIN, path: `/m/${ids.Notes}/` });

      const answer = await request(`/_open?ticket=${ticket}`, {
        headers: { host: 'pc.tail.ts.net:8443' },
      });

      expect(answer.headers['set-cookie']![0]).toContain('; Secure');
    });

    it('[FR-MODS-160] should refuse a used ticket', async () => {
      const ticket = createModTicket({ engyOrigin: ENGY_ORIGIN, path: `/m/${ids.Notes}/` });
      await request(`/_open?ticket=${ticket}`);

      const answer = await request(`/_open?ticket=${ticket}`);

      expect(answer.status).toBe(401);
      expect(answer.headers['set-cookie']).toBeUndefined();
    });

    it('[FR-MODS-160] should refuse an expired ticket', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const ticket = createModTicket({ engyOrigin: ENGY_ORIGIN, path: `/m/${ids.Notes}/` });
      vi.advanceTimersByTime(61_000);

      const answer = await request(`/_open?ticket=${ticket}`);
      vi.useRealTimers();

      expect(answer.status).toBe(401);
    });

    it('[FR-MODS-160] should not make a ticket for a path outside /m/', () => {
      for (const modPath of [
        '//evil.test/',
        '/engy.js',
        '/m/../engy.js',
        'https://evil.test/m/x',
      ]) {
        expect(() => createModTicket({ engyOrigin: ENGY_ORIGIN, path: modPath })).toThrow(
          'Invalid mod page path',
        );
      }
    });

    it('[FR-MODS-180] should answer 401 without a session', async () => {
      for (const urlPath of [`/m/${ids.Notes}/`, '/engy.js']) {
        const answer = await request(urlPath, { headers: { cookie: 'engy_mods_3001=made-up' } });

        expect(answer.status).toBe(401);
        expect(answer.text).toContain('needs a session from Engy');
      }
    });
  });

  describe('mod isolation', () => {
    function directivesOf(answer: Answer): Record<string, string[]> {
      const policy = answer.headers['content-security-policy'] as string;
      return Object.fromEntries(
        policy.split('; ').map((directive) => {
          const [name, ...sources] = directive.split(' ');
          return [name, sources];
        }),
      );
    }

    it('[FR-MODS-180] should refuse the session of one mod on another mod', async () => {
      const cookie = await openSession(`/m/${ids.Notes}/`);

      const answer = await request(`/m/${ids.Songs}/`, { headers: { cookie } });

      expect(answer.status).toBe(401);
    });

    it('[FR-MODS-200] should limit every source of a page to the path of its mod', async () => {
      const cookie = await openSession(`/m/${ids.Notes}/`);
      const own = `http://127.0.0.1:${port}/m/${ids.Notes}`;

      const policy = directivesOf(await request(`/m/${ids.Notes}/`, { headers: { cookie } }));

      const sources = Object.entries(policy)
        .filter(([name]) => name !== 'frame-ancestors')
        .flatMap(([, list]) => list)
        .filter((source) => source.includes('//'));
      const allowed = [own, own.replace('http', 'ws'), `http://127.0.0.1:${port}/engy.js`];
      expect(sources.filter((source) => !allowed.includes(source.replace(/\/$/, '')))).toEqual([]);
      expect(policy['connect-src']).toContain(`${own.replace('http', 'ws')}/`);
      expect(policy['form-action']).toEqual([own, `${own}/`]);
      expect(policy['object-src']).toEqual(["'none'"]);
      expect(policy['frame-ancestors']).toEqual([ENGY_ORIGIN]);
      expect(policy['default-src']).not.toContain('https:');
    });

    it('[FR-MODS-200] should keep the policy on a refusal', async () => {
      const answer = await request(`/m/${ids.Notes}/`);

      expect(directivesOf(answer)['default-src']).toContain(
        `http://127.0.0.1:${port}/m/${ids.Notes}/`,
      );
    });

    it('[FR-MODS-200] should add https: and wss: for a mod with internet: true', async () => {
      fs.writeFileSync(
        path.join(ctx.tmpDir, 'ws', 'mods', 'notes', 'mod.json'),
        '{ "name": "Notes", "internet": true }',
      );
      // Past the age of the mod list that setup read.
      const later = Date.now() + 2_000;
      const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
      const cookie = await openSession(`/m/${ids.Notes}/`);

      const policy = directivesOf(await request(`/m/${ids.Notes}/`, { headers: { cookie } }));

      for (const name of ['default-src', 'script-src', 'connect-src']) {
        expect(policy[name]).toEqual(expect.arrayContaining(['https:', 'wss:']));
      }
      clock.mockRestore();
    });
  });

  describe('session end', () => {
    it('[FR-MODS-180] should drop every session when the Engy token rotates', async () => {
      const cookie = await openSession(`/m/${ids.Notes}/`);
      const ticket = createModTicket({ engyOrigin: ENGY_ORIGIN, path: `/m/${ids.Notes}/` });

      rotateAuthToken();

      const page = await request(`/m/${ids.Notes}/`, { headers: { cookie } });
      const opened = await request(`/_open?ticket=${ticket}`);
      expect([page.status, opened.status]).toEqual([401, 401]);
    });
  });

  describe('request checks', () => {
    it.each([
      ['a Host that is not allowed', { host: 'evil.test' }],
      ['a cross-site request', { 'sec-fetch-site': 'cross-site' }],
      ['another origin', { origin: 'https://evil.test' }],
      ['another port of this machine', { origin: 'http://127.0.0.1:9999' }],
      ['a sandboxed frame', { origin: 'null' }],
    ])('[FR-MODS-190] should refuse %s', async (_name, headers) => {
      const cookie = await openSession(`/m/${ids.Notes}/`);

      const answer = await request(`/m/${ids.Notes}/`, { headers: { cookie, ...headers } });

      expect(answer.status).toBe(403);
    });

    it('should pass the origin of the mod host itself', async () => {
      const cookie = await openSession(`/m/${ids.Notes}/`);

      const answer = await request(`/m/${ids.Notes}/`, {
        headers: { cookie, origin: `http://127.0.0.1:${port}` },
      });

      expect(answer.status).toBe(200);
    });

    it('[FR-MODS-190] should allow the Host of ENGY_MODS_URL', async () => {
      process.env.ENGY_MODS_URL = 'https://pc.tail.ts.net:8443';
      const cookie = await openSession(`/m/${ids.Notes}/`);

      const answer = await request(`/m/${ids.Notes}/`, {
        headers: { cookie, host: 'pc.tail.ts.net:8443' },
      });

      expect(answer.status).toBe(200);
    });
  });

  describe('static files', () => {
    it('[FR-MODS-210] should serve the index page of a folder with the frame and cache headers', async () => {
      const cookie = await openSession(`/m/${ids.Notes}/`);

      const answer = await request(`/m/${ids.Notes}/`, { headers: { cookie } });

      expect(answer.text).toBe('<h1>notes</h1>');
      expect(answer.headers).toMatchObject({
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': expect.stringContaining(`frame-ancestors ${ENGY_ORIGIN}`),
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
    });

    it('should redirect a folder path to its slash form', async () => {
      const cookie = await openSession(`/m/${ids.Notes}/`);

      const answer = await request(`/m/${ids.Notes}/sub?a=1`, { headers: { cookie } });

      expect(answer.status).toBe(301);
      expect(answer.headers.location).toBe(`/m/${ids.Notes}/sub/?a=1`);
    });

    it('should answer 304 for an unchanged file', async () => {
      const cookie = await openSession(`/m/${ids.Notes}/`);
      const first = await request(`/m/${ids.Notes}/data.bin`, { headers: { cookie } });

      const second = await request(`/m/${ids.Notes}/data.bin`, {
        headers: { cookie, 'if-none-match': first.headers.etag! },
      });

      expect(first.headers['cache-control']).toBe('no-cache');
      expect(second.status).toBe(304);
    });

    it.each(['Notes', 'Songs'])(
      '[FR-MODS-210] should serve byte ranges and HEAD for %s',
      async (name) => {
        const cookie = await openSession(`/m/${ids[name]}/`);
        const url = `/m/${ids[name]}/data.bin`;

        const middle = await request(url, { headers: { cookie, range: 'bytes=2-4' } });
        const suffix = await request(url, { headers: { cookie, range: 'bytes=-3' } });
        const beyond = await request(url, { headers: { cookie, range: 'bytes=20-' } });
        const head = await request(url, { method: 'HEAD', headers: { cookie } });

        expect([middle.status, middle.text, middle.headers['content-range']]).toEqual([
          206,
          '234',
          'bytes 2-4/10',
        ]);
        expect(suffix.text).toBe('789');
        expect([beyond.status, beyond.headers['content-range']]).toEqual([416, 'bytes */10']);
        expect([head.status, head.headers['content-length'], head.text]).toEqual([200, '10', '']);
      },
    );

    it('should serve a file larger than one chunk', async () => {
      const big = 'x'.repeat(3 * 1024 * 1024 + 7);
      fs.writeFileSync(path.join(ctx.tmpDir, 'repo', '.engy', 'mods', 'songs', 'big.txt'), big);
      const cookie = await openSession(`/m/${ids.Songs}/`);

      const answer = await request(`/m/${ids.Songs}/big.txt`, { headers: { cookie } });

      expect(answer.body.length).toBe(big.length);
    });

    it.each([
      '../mod.json',
      '%2e%2e/mod.json',
      'sub/..%2f..%2fmod.json',
      'sub%5c..%5cmod.json',
      '.env',
      '.git/config',
    ])('[FR-MODS-220] should refuse the path %s', async (rest) => {
      const cookie = await openSession(`/m/${ids.Notes}/`);

      const answer = await request(`/m/${ids.Notes}/${rest}`, { headers: { cookie } });

      expect(answer.status).toBe(403);
    });

    it('[FR-MODS-220] should refuse a symlink that leaves the folder that holds the mod', async () => {
      const cookie = await openSession(`/m/${ids.Notes}/`);

      const answer = await request(`/m/${ids.Notes}/link.txt`, { headers: { cookie } });

      expect(answer.status).toBe(403);
      expect(answer.text).not.toContain('outside</');
    });

    it('[FR-MODS-570] should serve a global mod only from its own folder', async () => {
      writeFiles(ctx.tmpDir, {
        'mods/board/mod.json': '{"name":"Board"}',
        'mods/board/index.html': 'board page',
        'mods/other/data.txt': 'other data',
        'auth-token': 'the-token',
      });
      fs.symlinkSync('../other/data.txt', path.join(ctx.tmpDir, 'mods/board/sibling.txt'));
      fs.symlinkSync('../../auth-token', path.join(ctx.tmpDir, 'mods/board/token.txt'));
      const { mods } = await listMods(ctx.state, { workspaceId: 1, projectId: 1 });
      const base = `/m/${mods.find((mod) => mod.name === 'Board')!.id}`;
      const cookie = await openSession(`${base}/`);
      const get = (file: string) => request(`${base}/${file}`, { headers: { cookie } });

      expect((await get('')).text).toContain('board page');
      expect((await get('sibling.txt')).status).toBe(403);
      expect((await get('token.txt')).status).toBe(403);
    });

    it('[FR-MODS-210] should answer 404 for a missing file and 405 for a write', async () => {
      const cookie = await openSession(`/m/${ids.Notes}/`);

      const missing = await request(`/m/${ids.Notes}/no.js`, { headers: { cookie } });
      const write = await request(`/m/${ids.Notes}/`, { method: 'POST', headers: { cookie } });

      expect(missing.status).toBe(404);
      expect(write.status).toBe(405);
    });

    it('[FR-MODS-230] should serve a TypeScript file as bundled JavaScript', async () => {
      const cookie = await openSession(`/m/${ids.Notes}/`);

      const answer = await request(`/m/${ids.Notes}/app.ts`, { headers: { cookie } });

      expect(answer.headers['content-type']).toBe('text/javascript; charset=utf-8');
      expect(answer.text).toContain('from-lib');
      expect(answer.text).not.toContain(': string');
    });

    it('[FR-MODS-250] should serve /engy.js with the Engy origin of the session', async () => {
      const cookie = await openSession(`/m/${ids.Notes}/`);

      const answer = await request('/engy.js', { headers: { cookie } });

      expect(answer.text).toContain(`var ENGY_ORIGIN = "${ENGY_ORIGIN}";`);
    });
  });

  describe('server mods', () => {
    let seen: { url?: string; headers: IncomingHttpHeaders; body: string };

    const HOST_WIDE_HEADERS = {
      'Clear-Site-Data': '"*"',
      'Service-Worker-Allowed': '/',
      'Strict-Transport-Security': 'max-age=31536000',
      'Set-Cookie': ['authjs.session-token=x; Path=/', 'engy_mods_3001=x', 'own=1'],
    };

    function expectHostWideHeadersRemoved(headers: IncomingHttpHeaders): void {
      expect(headers['clear-site-data']).toBeUndefined();
      expect(headers['service-worker-allowed']).toBeUndefined();
      expect(headers['strict-transport-security']).toBeUndefined();
      expect(headers['set-cookie']).toEqual(['own=1']);
    }

    async function startUpstream(name = 'Api'): Promise<void> {
      upstream = http.createServer((req, res) => {
        let body = '';
        req.on('data', (chunk) => (body += chunk));
        req.on('end', () => {
          seen = { url: req.url, headers: req.headers, body };
          if (req.url === '/moved') res.writeHead(302, { Location: '/there' }).end();
          else if (req.url === '/escape') {
            res.writeHead(302, { Location: `../${ids.Notes}/` }).end();
          } else {
            res.writeHead(200, {
              'X-Frame-Options': 'DENY',
              'Content-Security-Policy': "default-src *; frame-ancestors 'none'",
              'Content-Security-Policy-Report-Only': 'default-src *',
              ...HOST_WIDE_HEADERS,
            });
            res.end('from server');
          }
        });
      });
      upstream.on('upgrade', (req, socket) => {
        upstreamSockets.push(socket as Socket);
        seen = { url: req.url, headers: req.headers, body: '' };
        const extra = Object.entries(HOST_WIDE_HEADERS).flatMap(([name, value]) =>
          [value].flat().map((item) => `${name}: ${item}\r\n`),
        );
        socket.write(
          'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n' +
            `${extra.join('')}\r\n`,
        );
        socket.on('data', (data) => socket.write(data));
      });
      upstream.listen(0, '127.0.0.1');
      setRunning(name, await listen(upstream));
    }

    function setRunning(name: string, upstreamPort: number): void {
      setModServerState({
        modId: ids[name],
        status: 'running',
        port: upstreamPort,
        exitCode: null,
        error: null,
        log: [],
      });
    }

    function upgrade(
      headers: Record<string, string>,
      urlPath = `/m/${ids.Api}/socket`,
      onAnswer: (headers: IncomingHttpHeaders) => void = () => {},
    ): Promise<string> {
      return new Promise((resolve, reject) => {
        const req = http.request({
          host: '127.0.0.1',
          port,
          path: urlPath,
          headers: { connection: 'Upgrade', upgrade: 'websocket', ...headers },
        });
        req.on('upgrade', (res, socket) => {
          onAnswer(res.headers);
          socket.once('data', (data) => {
            socket.destroy();
            resolve(`101 ${data}`);
          });
          socket.write('ping');
        });
        req.on('response', (res) => {
          res.resume();
          resolve(String(res.statusCode));
        });
        req.on('error', reject);
        req.end();
      });
    }

    it('[FR-MODS-500][FR-MODS-510] should strip the prefix and Engy credentials and add the forwarded headers', async () => {
      await startUpstream();
      const cookie = await openSession(`/m/${ids.Api}/`);

      const answer = await request(`/m/${ids.Api}/api/items?x=1`, {
        method: 'POST',
        body: 'hello',
        headers: {
          cookie: `${cookie}; authjs.session-token=secret; __Secure-authjs.csrf-token=c; own=1`,
          'x-engy-token': 'secret',
        },
      });

      expect(answer.text).toBe('from server');
      expect(seen.url).toBe('/api/items?x=1');
      expect(seen.body).toBe('hello');
      expect(seen.headers.cookie).toBe('own=1');
      expect(seen.headers['x-engy-token']).toBeUndefined();
      expect(seen.headers.host).toBe(`127.0.0.1:${(upstream!.address() as AddressInfo).port}`);
      expect(seen.headers).toMatchObject({
        'x-forwarded-host': `127.0.0.1:${port}`,
        'x-forwarded-proto': 'http',
        'x-forwarded-prefix': `/m/${ids.Api}`,
      });
      expect(answer.headers['x-frame-options']).toBeUndefined();
      expect(answer.headers['content-security-policy']).toContain(
        `default-src http://127.0.0.1:${port}/m/${ids.Api} `,
      );
      expect(answer.headers['content-security-policy']).not.toContain('*');
      expect(answer.headers['content-security-policy-report-only']).toBeUndefined();
      expectHostWideHeadersRemoved(answer.headers);
    });

    it('[FR-MODS-510] should put the prefix back on a root redirect', async () => {
      await startUpstream();
      const cookie = await openSession(`/m/${ids.Api}/`);

      const answer = await request(`/m/${ids.Api}/moved`, { headers: { cookie } });

      expect(answer.headers.location).toBe(`/m/${ids.Api}/there`);
    });

    it('[FR-MODS-510] should drop a redirect to the path of another mod', async () => {
      await startUpstream();
      const cookie = await openSession(`/m/${ids.Api}/`);

      const answer = await request(`/m/${ids.Api}/escape`, { headers: { cookie } });

      expect(answer.headers.location).toBeUndefined();
    });

    it('[FR-MODS-510] should filter the answer headers of an upgrade like any answer', async () => {
      await startUpstream();
      const cookie = await openSession(`/m/${ids.Api}/`);
      let headers: IncomingHttpHeaders = {};

      await upgrade({ cookie }, `/m/${ids.Api}/socket`, (answer) => (headers = answer));

      expectHostWideHeadersRemoved(headers);
    });

    it('[FR-MODS-500] should keep the prefix with keepBasePath, for HTTP and WebSocket', async () => {
      await startUpstream('Based');
      const cookie = await openSession(`/m/${ids.Based}/`);

      await request(`/m/${ids.Based}/api?x=1`, { headers: { cookie } });
      const httpUrl = seen.url;
      await upgrade({ cookie }, `/m/${ids.Based}/socket`);

      expect([httpUrl, seen.url]).toEqual([`/m/${ids.Based}/api?x=1`, `/m/${ids.Based}/socket`]);
    });

    it.each(['GET', 'DELETE'])(
      '[FR-MODS-500] should keep the framing of a chunked %s body',
      async (method) => {
        await startUpstream();
        const cookie = await openSession(`/m/${ids.Api}/`);

        const answer = await request(`/m/${ids.Api}/items`, {
          method,
          body: 'GET /smuggled HTTP/1.1\r\n\r\n',
          headers: { cookie, 'transfer-encoding': 'chunked' },
        });

        expect(answer.status).toBe(200);
        expect(seen.url).toBe('/items');
        expect(seen.body).toBe('GET /smuggled HTTP/1.1\r\n\r\n');
      },
    );

    it.each([
      ['status 000', 'HTTP/1.1 000 Nothing\r\nContent-Length: 0\r\n\r\n'],
      ['status 099', 'HTTP/1.1 099 Low\r\nContent-Length: 0\r\n\r\n'],
      ['a bad header value', 'HTTP/1.1 200 OK\r\nX-Bad: a\x01b\r\n\r\n'],
      ['a bad header name', 'HTTP/1.1 200 OK\r\nBad Name: x\r\n\r\n'],
      ['a cut-off head', 'HTTP/1.1 200 OK\r\nContent-Ty'],
      ['no answer', ''],
      ['endless headers', `HTTP/1.1 200 OK\r\nX-Big: ${'a'.repeat(200_000)}`],
      ['an unasked upgrade', 'HTTP/1.1 101 x\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n'],
    ])('[FR-MODS-520] should survive %s from a mod server', async (name, answerBytes) => {
      const bad = net.createServer((socket) => {
        upstreamSockets.push(socket);
        socket.on('error', () => {});
        socket.once('data', () => socket.end(answerBytes, 'latin1'));
      });
      bad.listen(0, '127.0.0.1');
      setRunning('Api', await listen(bad as unknown as Server));
      const cookie = await openSession(`/m/${ids.Api}/`);

      const answer = await request(`/m/${ids.Api}/`, { headers: { cookie } });
      // An unasked upgrade is what an upgrade request asks for, so only HTTP refuses it.
      const socketAnswer = name === 'an unasked upgrade' ? '502' : await upgrade({ cookie });
      bad.close();

      // Node accepts some odd answers; the host must pass them on or answer 502, never stop.
      const isPassedOn = name === 'a bad header value' && answer.status === 200;
      expect(isPassedOn || answer.status === 502).toBe(true);
      if (!isPassedOn) expect(socketAnswer).toBe('502');
      await expect(request('/nothing')).resolves.toMatchObject({ status: 404 });
    });

    it('[FR-MODS-500] should proxy a WebSocket upgrade', async () => {
      await startUpstream();
      const cookie = await openSession(`/m/${ids.Api}/`);

      await expect(upgrade({ cookie })).resolves.toBe('101 ping');
      expect(seen.url).toBe('/socket');
      expect(seen.headers.cookie).toBeUndefined();
    });

    it('[FR-MODS-190] should refuse an upgrade without a session, a good Host or a good Origin', async () => {
      await startUpstream();
      const cookie = await openSession(`/m/${ids.Api}/`);

      await expect(upgrade({})).resolves.toBe('401');
      await expect(upgrade({ cookie, host: 'evil.test' })).resolves.toBe('403');
      await expect(upgrade({ cookie, origin: 'http://127.0.0.1:9999' })).resolves.toBe('403');
    });

    it('[FR-MODS-520] should answer 502 when the server does not run or does not answer', async () => {
      const cookie = await openSession(`/m/${ids.Api}/`);
      const stopped = await request(`/m/${ids.Api}/`, { headers: { cookie } });
      await startUpstream();
      await new Promise((resolve) => upstream!.close(resolve));

      const silent = await request(`/m/${ids.Api}/`, { headers: { cookie } });

      expect(stopped.status).toBe(502);
      expect(silent.status).toBe(502);
      expect(silent.text).toContain('does not answer');
    });
  });
});
