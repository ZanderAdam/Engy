import fs from 'node:fs';
import http, { type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { workspaces } from '../db/schema';
import { resetNetworkConfig, rotateAuthToken, getNetworkConfig } from '../lib/network-config';
import { setupTestDb, type TestContext } from '../trpc/test-helpers';
import { handleMediaRequest } from './http';
import { fakeDaemonFiles } from './test-helpers';

vi.mock('../ws/server', async () => (await import('./test-helpers')).fakeDaemonFiles);

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
}

describe('media route', () => {
  let ctx: TestContext;
  let server: Server;
  let port: number;
  let repo: string;
  let token: string;

  function request(urlPath: string, { method = 'GET', headers = {} }: RequestOptions = {}) {
    return new Promise<Answer>((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port, path: urlPath, method, headers },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks),
            }),
          );
          res.on('error', reject);
        },
      );
      req.on('error', reject);
      req.end();
    });
  }

  function fileUrl(file: string, extra: Record<string, string> = {}, dir = repo): string {
    return `/api/media/file?${new URLSearchParams({ dir, path: file, ...extra })}`;
  }

  function get(file: string, { headers, method }: RequestOptions = {}, extra = {}) {
    return request(fileUrl(file, extra), {
      method,
      headers: { 'x-engy-token': token, ...headers },
    });
  }

  async function openSession(headers: Record<string, string> = {}): Promise<Answer> {
    return request('/api/media/session', {
      method: 'POST',
      headers: { 'x-engy-token': token, ...headers },
    });
  }

  async function sessionCookie(): Promise<string> {
    return (await openSession()).headers['set-cookie']![0].split(';')[0];
  }

  function write(name: string, content: string | Buffer): void {
    const file = path.join(repo, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }

  beforeEach(async () => {
    ctx = setupTestDb();
    resetNetworkConfig();
    fakeDaemonFiles.connected = true;
    token = getNetworkConfig().token!;
    repo = path.join(ctx.tmpDir, 'repo');
    write('data.png', '0123456789');
    write('notes.txt', 'text');
    write('.git/secret.png', 'git');
    write('icon.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>');
    write('broken.png', 'not a picture');
    write('clip.mp4', 'video');
    write(
      'photo.png',
      await sharp({ create: { width: 1200, height: 600, channels: 3, background: '#336699' } })
        .png()
        .toBuffer(),
    );
    fs.writeFileSync(path.join(ctx.tmpDir, 'outside.png'), 'outside');
    fs.symlinkSync(path.join(ctx.tmpDir, 'outside.png'), path.join(repo, 'link.png'));
    ctx.db
      .insert(workspaces)
      .values({ name: 'W', slug: 'w', repos: [repo] })
      .run();
    server = http.createServer((req, res) => void handleMediaRequest(ctx.state, req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    ctx.cleanup();
    vi.unstubAllEnvs();
    resetNetworkConfig();
  });

  describe('file', () => {
    it('[FR-MEDIA-010] should send the file with its type, length and validators', async () => {
      const answer = await get('data.png');

      expect(answer.status).toBe(200);
      expect(answer.body.toString()).toBe('0123456789');
      expect(answer.headers).toMatchObject({
        'content-type': 'image/png',
        'content-length': '10',
        'accept-ranges': 'bytes',
        'cache-control': 'private, no-cache',
      });
      expect(answer.headers.etag).toBeDefined();
    });

    it('[FR-MEDIA-010] should let the browser keep a versioned URL', async () => {
      const answer = await get('data.png', {}, { v: '1' });

      expect(answer.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    });

    it('[FR-MEDIA-010] should answer a byte range with 206', async () => {
      const answer = await get('data.png', { headers: { range: 'bytes=2-4' } });

      expect(answer.status).toBe(206);
      expect(answer.body.toString()).toBe('234');
      expect(answer.headers['content-range']).toBe('bytes 2-4/10');
    });

    it('[FR-MEDIA-010] should answer a range past the end with 416', async () => {
      const answer = await get('data.png', { headers: { range: 'bytes=20-' } });

      expect(answer.status).toBe(416);
      expect(answer.headers['content-range']).toBe('bytes */10');
    });

    it('[FR-MEDIA-010] should answer HEAD without a body', async () => {
      const answer = await get('data.png', { method: 'HEAD' });

      expect(answer.status).toBe(200);
      expect(answer.headers['content-length']).toBe('10');
      expect(answer.body).toHaveLength(0);
    });

    it('[FR-MEDIA-010] should answer 304 for a matching ETag', async () => {
      const { etag } = (await get('data.png')).headers;

      const answer = await get('data.png', { headers: { 'if-none-match': etag! } });

      expect(answer.status).toBe(304);
      expect(answer.headers['content-security-policy']).toContain('sandbox');
    });

    it('[FR-MEDIA-010] should send a video', async () => {
      const answer = await get('clip.mp4');

      expect(answer.headers['content-type']).toBe('video/mp4');
    });

    it('[FR-MEDIA-010] should answer 404 for a missing file', async () => {
      expect((await get('none.png')).status).toBe(404);
    });

    it('[FR-MEDIA-010] should answer 503 without a daemon', async () => {
      fakeDaemonFiles.connected = false;

      expect((await get('data.png')).status).toBe(503);
    });

    it('[FR-MEDIA-010] should answer 400 without a folder or a path', async () => {
      const answer = await request('/api/media/file', { headers: { 'x-engy-token': token } });

      expect(answer.status).toBe(400);
    });

    it('[FR-MEDIA-050] should send an SVG with a policy that runs nothing', async () => {
      const answer = await get('icon.svg');

      expect(answer.headers).toMatchObject({
        'content-type': 'image/svg+xml',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        'cross-origin-resource-policy': 'same-origin',
      });
    });
  });

  describe('refusals', () => {
    it('[FR-MEDIA-020] should refuse a request without credentials', async () => {
      expect((await request(fileUrl('data.png'))).status).toBe(401);
    });

    it('[FR-MEDIA-020] should refuse a wrong token and a wrong cookie', async () => {
      const wrongToken = await request(fileUrl('data.png'), {
        headers: { 'x-engy-token': 'nope' },
      });
      const wrongCookie = await request(fileUrl('data.png'), {
        headers: { cookie: `engy_media_${port}=nope` },
      });

      expect([wrongToken.status, wrongCookie.status]).toEqual([401, 401]);
    });

    it.each(['cross-site', 'same-site'])(
      '[FR-MEDIA-020] should refuse a %s request that holds the cookie',
      async (site) => {
        const cookie = await sessionCookie();

        const answer = await request(fileUrl('data.png'), {
          headers: { cookie, 'sec-fetch-site': site },
        });

        expect(answer.status).toBe(403);
      },
    );

    it('[FR-MEDIA-020] should refuse the Origin of another port', async () => {
      const answer = await get('data.png', { headers: { origin: 'http://127.0.0.1:1' } });

      expect(answer.status).toBe(403);
    });

    it('[FR-MEDIA-020] should refuse a foreign Host', async () => {
      const answer = await get('data.png', { headers: { host: 'evil.example' } });

      expect(answer.status).toBe(403);
    });

    it.each([
      ['a file that is not media', 'notes.txt', 415],
      ['a ".." path', '../outside.png', 400],
      ['an absolute path', '/etc/x.png', 400],
      ['a .git path', '.git/secret.png', 403],
      ['a .GIT path', '.GIT/secret.png', 403],
      ['a link that leaves the folder', 'link.png', 403],
    ])('[FR-MEDIA-040] should refuse %s', async (_name, file, status) => {
      expect((await get(file)).status).toBe(status);
    });

    it.each([
      ['outside the allowed roots', () => '/etc', 403],
      ['in .git', () => path.join(repo, '.git'), 403],
      ['that is relative', () => 'repo', 400],
    ])('[FR-MEDIA-040] should refuse a folder %s', async (_name, dir, status) => {
      const answer = await request(fileUrl('secret.png', {}, dir()), {
        headers: { 'x-engy-token': token },
      });

      expect(answer.status).toBe(status);
      expect(answer.body.toString()).not.toContain('at ');
    });

    it('should answer 405 for a method a route does not take', async () => {
      const file = await get('data.png', { method: 'POST' });
      const session = await request('/api/media/session', {
        headers: { 'x-engy-token': token },
      });
      const unknown = await request('/api/media/other');

      expect([file.status, session.status, unknown.status]).toEqual([405, 405, 404]);
      expect(session.headers.allow).toBe('POST, DELETE');
    });
  });

  describe('session', () => {
    it('[FR-MEDIA-030] should set a cookie for /api/media only', async () => {
      const answer = await openSession();

      expect(answer.status).toBe(204);
      const [cookie] = answer.headers['set-cookie']!;
      expect(cookie).toMatch(new RegExp(`^engy_media_${port}=[0-9a-f]{64};`));
      expect(cookie).toContain('HttpOnly; SameSite=Strict; Path=/api/media');
      expect(cookie).not.toContain('Secure');
      expect(cookie).not.toContain(token);
    });

    it('[FR-MEDIA-030] should mark the cookie Secure behind https', async () => {
      const answer = await openSession({ 'x-forwarded-proto': 'https' });

      expect(answer.headers['set-cookie']![0]).toContain('; Secure');
    });

    it('[FR-MEDIA-030] should open a media file with the cookie alone', async () => {
      const cookie = await sessionCookie();

      const answer = await request(fileUrl('data.png'), {
        headers: { cookie, 'sec-fetch-site': 'same-origin' },
      });

      expect(answer.status).toBe(200);
    });

    it('[FR-MEDIA-030] should stop the cookie when the Engy token changes', async () => {
      const cookie = await sessionCookie();

      rotateAuthToken();

      expect((await request(fileUrl('data.png'), { headers: { cookie } })).status).toBe(401);
    });

    it('[FR-MEDIA-030] should clear the cookie on DELETE', async () => {
      const answer = await request('/api/media/session', { method: 'DELETE' });

      expect(answer.status).toBe(204);
      expect(answer.headers['set-cookie']![0]).toContain('Max-Age=0');
      expect(answer.headers['clear-site-data']).toBe('"cache"');
    });

    it('[FR-MEDIA-020] should refuse to open a session without the token', async () => {
      const answer = await request('/api/media/session', { method: 'POST' });

      expect(answer.status).toBe(401);
      expect(answer.headers['set-cookie']).toBeUndefined();
    });

    it('[FR-MEDIA-020] should refuse to clear a session from another site', async () => {
      const answer = await request('/api/media/session', {
        method: 'DELETE',
        headers: { 'sec-fetch-site': 'same-site' },
      });

      expect(answer.status).toBe(403);
    });

    it('[FR-MEDIA-030] should need no credentials in auth mode none', async () => {
      vi.stubEnv('ENGY_AUTH_MODE', 'none');
      resetNetworkConfig();

      const session = await request('/api/media/session', { method: 'POST' });
      const file = await request(fileUrl('data.png'));

      expect(session.status).toBe(204);
      expect(session.headers['set-cookie']).toBeUndefined();
      expect(file.status).toBe(200);
    });
  });

  describe('preview', () => {
    it('[FR-MEDIA-060] should send a small WebP with its own ETag', async () => {
      const original = await get('photo.png');

      const preview = await get('photo.png', {}, { preview: '1' });

      expect(preview.headers['content-type']).toBe('image/webp');
      expect(preview.headers.etag).not.toBe(original.headers.etag);
      expect(await sharp(preview.body).metadata()).toMatchObject({ width: 512, height: 256 });

      const cached = await get(
        'photo.png',
        { headers: { 'if-none-match': preview.headers.etag! } },
        { preview: '1' },
      );
      expect(cached.status).toBe(304);
    });

    it.each([
      ['a corrupt image', 'broken.png', 'image/png'],
      ['an SVG', 'icon.svg', 'image/svg+xml'],
      ['a video', 'clip.mp4', 'video/mp4'],
    ])('[FR-MEDIA-060] should send the original for %s', async (_name, file, type) => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      const answer = await get(file, {}, { preview: '1' });

      expect(answer.status).toBe(200);
      expect(answer.headers['content-type']).toBe(type);
      expect(answer.body).toEqual(fs.readFileSync(path.join(repo, file)));
    });
  });
});
