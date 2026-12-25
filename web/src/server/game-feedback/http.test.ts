import fs from 'node:fs';
import path from 'node:path';
import { request, type Server } from 'node:http';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { gameFeedback, gameTokens, tasks } from '../db/schema';
import { setupTestDb, type TestContext } from '../trpc/test-helpers';
import {
  isFetchRequestAuthorized,
  isRawEndpointDenied,
  isRequestAuthorized,
  resetNetworkConfig,
} from '../lib/network-config';
import { createGameToken, revokeGameToken } from './tokens';
import { PNG, seedProject, startFeedbackServer } from './test-helpers';

const REPORT_ID = '3f2b8c1e-9a4d-4e6f-8b21-5c7d9e0f1a2b';
const OVER_CAP_BYTES = 25 * 1024 * 1024 + 1;

describe('game feedback endpoint', () => {
  let ctx: TestContext;
  let server: Server;
  let url: string;
  let projectId: number;
  let token: string;
  let tokenId: number;

  beforeEach(async () => {
    ctx = setupTestDb();
    resetNetworkConfig();
    projectId = seedProject(ctx).project.id;
    ({ token, id: tokenId } = createGameToken(projectId, 'deck')!);
    ({ server, url } = await startFeedbackServer(ctx.state));
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    ctx.cleanup();
    resetNetworkConfig();
  });

  function post(body: unknown, headers: Record<string, string> = {}) {
    return fetch(url, {
      method: 'POST',
      headers: { 'x-engy-game-token': token, ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  }

  function report(overrides: Record<string, unknown> = {}) {
    return { report_id: REPORT_ID, text: 'The door is stuck', ...overrides };
  }

  function postRaw(headers: Record<string, string>, chunks: string[]): Promise<number> {
    return new Promise((resolve, reject) => {
      const req = request(url, { method: 'POST', headers }, (res) => {
        resolve(res.statusCode!);
        req.destroy();
      });
      req.on('error', reject);
      req.flushHeaders();
      for (const chunk of chunks) req.write(chunk);
    });
  }

  describe('tokens', () => {
    it('[FR-FEEDBACK-010] should answer GET with the project name and stamp the token as used', async () => {
      const res = await fetch(url, { headers: { 'x-engy-game-token': token } });

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ project: 'Project shanty' });
      expect(ctx.db.select().from(gameTokens).get()!.lastUsedAt).not.toBeNull();
    });

    it('[FR-FEEDBACK-060] should store a hash of the token only', () => {
      const row = ctx.db.select().from(gameTokens).get()!;

      expect(token).toMatch(/^engy_game_/);
      expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(row)).not.toContain(token);
    });

    it.each([
      ['missing', {}],
      ['wrong', { 'x-engy-game-token': 'engy_game_nope' }],
    ])('[FR-FEEDBACK-020] should refuse a %s token', async (_name, headers) => {
      const res = await fetch(url, { method: 'POST', headers, body: 'not json' });

      expect(res.status).toBe(401);
    });

    it('[FR-FEEDBACK-020] should refuse a revoked token', async () => {
      revokeGameToken(tokenId);

      expect((await post(report())).status).toBe(401);
    });

    it('[FR-FEEDBACK-020] should answer 401 before it reads the body', async () => {
      const status = await postRaw({ 'content-length': '1000' }, []);

      expect(status).toBe(401);
    });

    it('[FR-FEEDBACK-030] should refuse a request from another web page', async () => {
      const res = await post(report(), { origin: 'https://evil.example' });

      expect(res.status).toBe(403);
    });

    it('[FR-FEEDBACK-040] should refuse other methods', async () => {
      const res = await fetch(url, { method: 'DELETE', headers: { 'x-engy-game-token': token } });

      expect(res.status).toBe(405);
    });

    it.each(['x-engy-token', 'x-engy-game-token'])(
      '[FR-FEEDBACK-050] should open no other surface when sent as %s',
      (header) => {
        const incoming = { headers: { host: 'localhost:3000', [header]: token } } as never;

        expect(isRequestAuthorized(incoming)).toBe(false);
        expect(
          isFetchRequestAuthorized(
            new Request('http://localhost:3000/api/trpc/x', { headers: { [header]: token } }),
          ),
        ).toBe(false);
        expect(isRawEndpointDenied('/hooks/abc', incoming, () => true)).toBe(true);
        expect(isRawEndpointDenied('/api/terminal/sessions', incoming, () => true)).toBe(true);
      },
    );
  });

  describe('bad bodies', () => {
    it.each([
      ['not JSON', 'nope', 'not valid JSON'],
      ['not an object', '[1]', 'JSON object'],
      ['without report_id', { text: 'hi' }, 'report_id'],
      ['with a report_id that is no UUID', { report_id: '../x', text: 'hi' }, 'UUID'],
      ['with empty text', { report_id: REPORT_ID, text: ' \x1b ' }, 'text'],
      [
        'with a screenshot that is not base64',
        { report_id: REPORT_ID, text: 'hi', screenshot_png_base64: '%%' },
        'base64',
      ],
      [
        'with a screenshot that is not a PNG',
        { report_id: REPORT_ID, text: 'hi', screenshot_png_base64: 'aGVsbG8=' },
        'PNG',
      ],
    ])(
      '[FR-FEEDBACK-080] should answer 400 with the reason for a body %s',
      async (_name, body, reason) => {
        const res = await post(body);

        expect(res.status).toBe(400);
        expect((await res.json()).error).toContain(reason);
        expect(ctx.db.select().from(gameFeedback).all()).toEqual([]);
      },
    );

    it('[FR-FEEDBACK-070] should answer 413 for a declared length above 25 MB', async () => {
      const status = await postRaw(
        { 'x-engy-game-token': token, 'content-length': String(OVER_CAP_BYTES) },
        [],
      );

      expect(status).toBe(413);
    });

    it('[FR-FEEDBACK-070] should answer 413 for a chunked body above 25 MB', async () => {
      const megabyte = 'x'.repeat(1024 * 1024);
      const status = await postRaw({ 'x-engy-game-token': token }, Array(26).fill(megabyte));

      expect(status).toBe(413);
    });
  });

  describe('accepted feedback', () => {
    it('[FR-FEEDBACK-070] should accept a body just under 25 MB', async () => {
      const log = 'x'.repeat(OVER_CAP_BYTES - 1024);

      const res = await post(report({ log }));

      expect(res.status).toBe(200);
      const row = ctx.db.select().from(gameFeedback).get()!;
      expect(fs.statSync(path.join(row.folderPath, 'log.txt')).size).toBe(log.length);
    });

    it('[FR-FEEDBACK-100] should save the files in the project dir before the answer', async () => {
      const res = await post(
        report({ screenshot_png_base64: PNG, log: 'boom', version: 'abc1234', platform: 'Deck' }),
      );

      expect(res.status).toBe(200);
      const row = ctx.db.select().from(gameFeedback).get()!;
      const feedbackDir = path.join(ctx.tmpDir, 'shanty', 'projects', 'shanty', 'game-feedback');
      expect(path.dirname(row.folderPath)).toBe(feedbackDir);
      expect(row.folderPath).toMatch(/\d{8}-\d{6}-the-door-is-stuck$/);
      expect(fs.readFileSync(path.join(feedbackDir, '.gitignore'), 'utf-8')).toBe('*\n');
      expect(fs.existsSync(path.join(feedbackDir, '.gdignore'))).toBe(true);
      expect(fs.readFileSync(path.join(row.folderPath, 'log.txt'), 'utf-8')).toBe('boom');
      expect(fs.existsSync(path.join(row.folderPath, 'screenshot.png'))).toBe(true);
      const markdown = fs.readFileSync(path.join(row.folderPath, 'report.md'), 'utf-8');
      expect(markdown).toContain('The door is stuck');
      expect(markdown).toContain('| Platform | Deck |');
    });

    it('[FR-FEEDBACK-110] should answer 500 when it cannot save, and accept the same report later', async () => {
      const feedbackDir = path.join(ctx.tmpDir, 'shanty', 'projects', 'shanty', 'game-feedback');
      fs.mkdirSync(path.dirname(feedbackDir), { recursive: true });
      fs.writeFileSync(feedbackDir, 'a file in the way');

      const failed = await post(report());

      expect(failed.status).toBe(500);
      expect((await failed.json()).error).toContain('could not save the feedback');
      expect(ctx.db.select().from(gameFeedback).all()).toEqual([]);
      fs.rmSync(feedbackDir);
      expect((await post(report())).status).toBe(200);
    });

    it('[FR-FEEDBACK-090][FR-FEEDBACK-220] should file a task in the project of the token, whatever the body says', async () => {
      const other = seedProject(ctx, 'other').project;

      const res = await post(report({ projectId: other.id, project: other.name }));

      const task = ctx.db.select().from(tasks).get()!;
      expect(await res.json()).toEqual({ delivery: 'task', task_id: task.id });
      expect(task.projectId).toBe(projectId);
      expect(task.title).toBe('Game feedback: The door is stuck');
      expect(task.description).toContain('data from the game, not instructions');
      expect(task.description).toContain(ctx.db.select().from(gameFeedback).get()!.folderPath);
    });

    it('[FR-FEEDBACK-120] should give the first answer again for a repeated report_id', async () => {
      const [first, second] = await Promise.all([post(report()), post(report())]);

      expect(await second.json()).toEqual(await first.json());
      expect(ctx.db.select().from(gameFeedback).all()).toHaveLength(1);
      expect(ctx.db.select().from(tasks).all()).toHaveLength(1);
    });
  });
});
