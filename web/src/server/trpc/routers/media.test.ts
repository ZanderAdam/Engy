import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import type { MediaMark } from '@/lib/media';
import { fakeDaemonFiles } from '../../media/test-helpers';
import { workspaces } from '../../db/schema';
import { appRouter } from '../root';
import { setupTestDb, type TestContext } from '../test-helpers';

vi.mock('../../ws/server', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import('../../media/test-helpers')).fakeDaemonFiles,
}));

const MARK: MediaMark = {
  id: 'm1',
  kind: 'box',
  color: '#ff0000',
  size: 0.01,
  points: [
    { x: 0, y: 0 },
    { x: 1, y: 1 },
  ],
};

describe('media router', () => {
  let ctx: TestContext;
  let repo: string;
  let caller: ReturnType<typeof appRouter.createCaller>;

  beforeEach(() => {
    ctx = setupTestDb();
    fakeDaemonFiles.connected = true;
    repo = path.join(ctx.tmpDir, 'repo');
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'a.png'), 'x');
    ctx.db
      .insert(workspaces)
      .values({ name: 'W', slug: 'w', repos: [repo] })
      .run();
    caller = appRouter.createCaller({ state: ctx.state });
  });

  afterEach(() => ctx.cleanup());

  describe('list', () => {
    it('[FR-MEDIA-070] should list the media of an allowed folder', async () => {
      const listing = await caller.media.list({ dir: repo });

      expect(listing.files.map((file) => file.path)).toEqual(['a.png']);
    });

    it.each([
      ['outside the allowed roots', () => '/etc', 'FORBIDDEN'],
      ['in .git', () => path.join(repo, '.git'), 'FORBIDDEN'],
      ['that is relative', () => 'repo', 'BAD_REQUEST'],
      ['that does not exist', () => path.join(repo, 'none'), 'NOT_FOUND'],
    ])('[FR-MEDIA-040] should refuse a folder %s', async (_name, dir, code) => {
      await expect(caller.media.list({ dir: dir() })).rejects.toMatchObject({ code });
    });

    it('[FR-MEDIA-070] should say when no daemon is connected', async () => {
      fakeDaemonFiles.connected = false;

      await expect(caller.media.list({ dir: repo })).rejects.toMatchObject({
        code: 'PRECONDITION_FAILED',
      });
    });
  });

  describe('marks', () => {
    const documentPath = 'media:///repo/a.png';

    const edit = (path: string, add: MediaMark[], remove: string[] = []) =>
      caller.media.editMarks({ documentPath: path, add, remove });

    it('[FR-MEDIA-120] should keep the marks of two devices that draw on one file', async () => {
      await edit(documentPath, [MARK]);
      await edit(documentPath, [{ ...MARK, id: 'm2' }]);

      const found = await caller.media.marks({ documentPath });

      expect(found).toEqual([{ documentPath, marks: [MARK, { ...MARK, id: 'm2' }] }]);
    });

    it('[FR-MEDIA-120] should store a repeated save once', async () => {
      await edit(documentPath, [MARK]);

      expect(await edit(documentPath, [MARK])).toEqual({ marks: [MARK] });
    });

    it('[FR-MEDIA-120] should return the marks of one folder with a prefix', async () => {
      const inside = 'media:///repo/sub/b.png';
      for (const path of [documentPath, inside, 'media:///repo-two/c.png']) {
        await edit(path, [MARK]);
      }

      const found = await caller.media.marks({ documentPath: 'media:///repo/', prefix: true });

      expect(found.map((entry) => entry.documentPath).sort()).toEqual([documentPath, inside]);
    });

    it('[FR-MEDIA-120] should delete the row when no marks are left', async () => {
      await edit(documentPath, [MARK]);

      expect(await edit(documentPath, [], [MARK.id])).toEqual({ marks: [] });
      expect(await caller.media.marks({ documentPath })).toEqual([]);
    });

    it('[FR-MEDIA-120] should refuse more than 500 marks on one file', async () => {
      const many = Array.from({ length: 500 }, (_, index) => ({ ...MARK, id: `n${index}` }));
      await edit(documentPath, many);

      await expect(edit(documentPath, [MARK])).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      expect((await caller.media.marks({ documentPath }))[0].marks).toHaveLength(500);
    });

    it('[FR-MEDIA-120] should tell the other browsers about a change', async () => {
      const send = vi.fn();
      ctx.state.fileChangeListeners.add({ readyState: WebSocket.OPEN, send } as never);

      await edit(documentPath, [MARK]);

      expect(JSON.parse(send.mock.calls[0][0])).toEqual({
        type: 'MEDIA_MARKS_CHANGE',
        payload: { documentPath },
      });
    });

    it('[FR-MEDIA-120] should refuse a path that is not media://', async () => {
      await expect(edit('/repo/a.png', [MARK])).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    });
  });
});
