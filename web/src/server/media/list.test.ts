import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupTestDb, type TestContext } from '../trpc/test-helpers';
import { listMedia } from './list';
import { fakeDaemonFiles } from './test-helpers';

vi.mock('../ws/server', async () => (await import('./test-helpers')).fakeDaemonFiles);

describe('media list', () => {
  let ctx: TestContext;
  let root: string;

  function write(...names: string[]): void {
    for (const name of names) {
      const file = path.join(root, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'x');
    }
  }

  async function paths(): Promise<string[]> {
    return (await listMedia(ctx.state, root)).files.map((file) => file.path);
  }

  beforeEach(() => {
    ctx = setupTestDb();
    fakeDaemonFiles.connected = true;
    fakeDaemonFiles.dirCalls = [];
    root = path.join(ctx.tmpDir, 'media');
    fs.mkdirSync(root);
  });

  afterEach(() => ctx.cleanup());

  it('[FR-MEDIA-070] should list media of all folders in natural order with change times', async () => {
    write('b10.png', 'b2.png', 'notes.txt', 'shots10/a.mp4', 'shots2/a.jpg');

    const listing = await listMedia(ctx.state, root);

    expect(listing.files.map((file) => file.path)).toEqual([
      'b2.png',
      'b10.png',
      'shots2/a.jpg',
      'shots10/a.mp4',
    ]);
    expect(listing.files[0].mtime).toBeGreaterThan(0);
    expect(listing.truncated).toBe(false);
  });

  it('[FR-MEDIA-070] should list one folder only when asked', async () => {
    write('a.png', 'sub/b.png');

    const listing = await listMedia(ctx.state, root, false);

    expect(listing.files.map((file) => file.path)).toEqual(['a.png']);
    expect(fakeDaemonFiles.dirCalls).toHaveLength(1);
  });

  it('[FR-MEDIA-070] should skip dot folders and node_modules', async () => {
    write('.cache/a.png', 'node_modules/b.png', 'ok/c.png');

    expect(await paths()).toEqual(['ok/c.png']);
  });

  it('[FR-MEDIA-070] should cut the list at 2000 files and say so', async () => {
    write(...Array.from({ length: 2001 }, (_, index) => `f${index}.png`));

    const listing = await listMedia(ctx.state, root);

    expect(listing.files).toHaveLength(2000);
    expect(listing.truncated).toBe(true);
  });

  it('[FR-MEDIA-070] should stop at 1000 folders and say so', async () => {
    for (let index = 0; index < 1000; index++) fs.mkdirSync(path.join(root, `d${index}`));

    const listing = await listMedia(ctx.state, root);

    expect(fakeDaemonFiles.dirCalls).toHaveLength(1000);
    expect(listing.truncated).toBe(true);
  });

  it('[FR-MEDIA-070] should stop at depth 10 and say so', async () => {
    const deep = (depth: number) => `${'d/'.repeat(depth)}a.png`;
    write(deep(10), deep(11));

    const listing = await listMedia(ctx.state, root);

    expect(listing.files.map((file) => file.path)).toEqual([deep(10)]);
    expect(listing.truncated).toBe(true);
  });

  it('[FR-MEDIA-070] should skip a subfolder it cannot read', async () => {
    write('a.png', 'locked/b.png');
    vi.spyOn(fakeDaemonFiles, 'check').mockImplementation((_container, target) => {
      if (target.endsWith('locked')) throw new Error('EACCES');
      return target;
    });

    expect(await paths()).toEqual(['a.png']);
    vi.restoreAllMocks();
  });

  it('[FR-MEDIA-070] should fail when the folder itself cannot be read', async () => {
    await expect(listMedia(ctx.state, path.join(root, 'none'))).rejects.toThrow('ENOENT');
  });
});
