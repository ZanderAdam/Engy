import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { appRouter } from '../root';
import { setupTestDb, type TestContext } from '../test-helpers';
import { workspaces } from '../../db/schema';

const PNG_1X1_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

describe('dir router', () => {
  let ctx: TestContext;
  let caller: ReturnType<typeof appRouter.createCaller>;
  let testDir: string;

  beforeEach(() => {
    ctx = setupTestDb();
    caller = appRouter.createCaller({ state: ctx.state });

    testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engy-dir-test-'));
    // Register testDir as a workspace repo so all dir router procedures pass
    // the workspace-root containment check (testDir lives outside ENGY_DIR).
    ctx.db
      .insert(workspaces)
      .values({ name: 'test', slug: 'test', repos: [testDir] })
      .run();
    // Create test structure:
    // testDir/
    //   readme.md
    //   notes.md
    //   sub/
    //     sub-note.md
    //   empty-sub/        (no .md files)
    //   deep/
    //     nested/
    //       deep.md
    fs.writeFileSync(path.join(testDir, 'readme.md'), '# Readme\nHello world');
    fs.writeFileSync(path.join(testDir, 'notes.md'), '# Notes\nSome notes');
    fs.mkdirSync(path.join(testDir, 'sub'));
    fs.writeFileSync(path.join(testDir, 'sub', 'sub-note.md'), '# Sub note');
    fs.mkdirSync(path.join(testDir, 'empty-sub'));
    fs.writeFileSync(path.join(testDir, 'empty-sub', 'not-markdown.txt'), 'text file');
    fs.mkdirSync(path.join(testDir, 'deep', 'nested'), { recursive: true });
    fs.writeFileSync(path.join(testDir, 'deep', 'nested', 'deep.md'), '# Deep');
    // 1x1 transparent PNG
    fs.writeFileSync(path.join(testDir, 'diagram.png'), Buffer.from(PNG_1X1_BASE64, 'base64'));
  });

  afterEach(() => {
    ctx.cleanup();
    fs.rmSync(testDir, { recursive: true, force: true });
  });

  describe('home', () => {
    it('should return the OS home directory', async () => {
      const result = await caller.dir.home();
      expect(result.path).toBe(os.homedir());
    });
  });

  describe('list', () => {
    it('[FR-FILES-090] should return md files and subdirs containing md files', async () => {
      const result = await caller.dir.list({ dirPath: testDir });

      expect(result.files).toEqual(['notes.md', 'readme.md']);
      expect(result.dirs).toContain('sub');
      expect(result.dirs).toContain('deep');
      expect(result.dirs).not.toContain('empty-sub');
    });

    it('[FR-FILES-100] should throw NOT_FOUND for non-existent directory', async () => {
      await expect(
        caller.dir.list({ dirPath: path.join(testDir, 'does-not-exist') }),
      ).rejects.toThrow('not found');
    });

    it('should throw BAD_REQUEST for a file path', async () => {
      await expect(caller.dir.list({ dirPath: path.join(testDir, 'readme.md') })).rejects.toThrow();
    });

    it('[FR-FILES-090] should return sorted results', async () => {
      const result = await caller.dir.list({ dirPath: testDir });
      expect(result.files).toEqual([...result.files].sort());
      expect(result.dirs).toEqual([...result.dirs].sort());
    });
  });

  describe('read', () => {
    it('[FR-FILES-130] should return file content', async () => {
      const result = await caller.dir.read({ dirPath: testDir, filePath: 'readme.md' });
      expect(result.content).toBe('# Readme\nHello world');
    });

    it('[FR-FILES-130] should read files in subdirectories', async () => {
      const result = await caller.dir.read({ dirPath: testDir, filePath: 'sub/sub-note.md' });
      expect(result.content).toBe('# Sub note');
    });

    it('[FR-FILES-100] should throw NOT_FOUND for missing file', async () => {
      await expect(caller.dir.read({ dirPath: testDir, filePath: 'missing.md' })).rejects.toThrow(
        'not found',
      );
    });

    it('should reject path traversal', async () => {
      await expect(
        caller.dir.read({ dirPath: testDir, filePath: '../../etc/secret.md' }),
      ).rejects.toThrow('traversal');
    });

    it('should reject absolute file paths', async () => {
      await expect(
        caller.dir.read({ dirPath: testDir, filePath: '/etc/secret.md' }),
      ).rejects.toThrow('Absolute paths not allowed');
    });

    it('should read a .txt file', async () => {
      const result = await caller.dir.read({ dirPath: testDir, filePath: 'empty-sub/not-markdown.txt' });
      expect(result.content).toBe('text file');
    });

    it('[FR-FILES-110] should reject binary files', async () => {
      await expect(
        caller.dir.read({ dirPath: testDir, filePath: 'diagram.png' }),
      ).rejects.toThrow('not a readable text file');
    });

    it('[FR-FILES-120] should reject files over the size cap', async () => {
      const bigContent = 'x'.repeat(2_000_001);
      fs.writeFileSync(path.join(testDir, 'big.txt'), bigContent);
      await expect(
        caller.dir.read({ dirPath: testDir, filePath: 'big.txt' }),
      ).rejects.toThrow('too large to preview');
    });
  });

  describe('readImage', () => {
    it('[FR-FILES-150] should return a base64 data URI for an image', async () => {
      const result = await caller.dir.readImage({ dirPath: testDir, filePath: 'diagram.png' });
      expect(result.dataUri).toBe(`data:image/png;base64,${PNG_1X1_BASE64}`);
    });

    it('[FR-FILES-140] should reject non-image files', async () => {
      await expect(
        caller.dir.readImage({ dirPath: testDir, filePath: 'readme.md' }),
      ).rejects.toThrow('Not a supported image');
    });

    it('[FR-FILES-100] should throw NOT_FOUND for a missing image', async () => {
      await expect(
        caller.dir.readImage({ dirPath: testDir, filePath: 'missing.png' }),
      ).rejects.toThrow('not found');
    });

    it('should reject path traversal', async () => {
      await expect(
        caller.dir.readImage({ dirPath: testDir, filePath: '../secret.png' }),
      ).rejects.toThrow('traversal');
    });
  });

  describe('listFiles', () => {
    it('should include all files (md, images, text, binary)', async () => {
      const result = await caller.dir.listFiles({ dirPath: testDir });
      const paths = result.files.map((f) => f.path);
      expect(paths).toContain('diagram.png');
      expect(paths).toContain('readme.md');
      expect(paths).toContain('empty-sub/not-markdown.txt');
    });
  });

  describe('write', () => {
    describe('reindex on write', () => {
      it('[FR-FILES-160] should persist the file and return success when dirPath maps to an indexed collection', async () => {
        // Use a dirPath ending with /docs so detectCollection returns 'docs'.
        // The workspaceSlug does not exist in the DB, so updateAndEmbed will throw
        // internally — but the try/catch must swallow it and still return { success: true }.
        const docsDir = path.join(testDir, 'docs');
        fs.mkdirSync(docsDir, { recursive: true });

        const result = await caller.dir.write({
          dirPath: docsDir,
          filePath: 'note.md',
          content: '# Indexed',
          workspaceSlug: 'nonexistent-workspace',
        });

        expect(result.success).toBe(true);
        expect(fs.readFileSync(path.join(docsDir, 'note.md'), 'utf-8')).toBe('# Indexed');
      });
    });

    it('should write content to an existing file', async () => {
      await caller.dir.write({ dirPath: testDir, filePath: 'readme.md', content: '# Updated' });
      expect(fs.readFileSync(path.join(testDir, 'readme.md'), 'utf-8')).toBe('# Updated');
    });

    it('should create a new file', async () => {
      await caller.dir.write({ dirPath: testDir, filePath: 'new-file.md', content: '# New' });
      expect(fs.readFileSync(path.join(testDir, 'new-file.md'), 'utf-8')).toBe('# New');
    });

    it('should create parent directories as needed', async () => {
      await caller.dir.write({
        dirPath: testDir,
        filePath: 'new-dir/file.md',
        content: '# Nested',
      });
      expect(fs.readFileSync(path.join(testDir, 'new-dir', 'file.md'), 'utf-8')).toBe('# Nested');
    });

    it('should reject path traversal', async () => {
      await expect(
        caller.dir.write({ dirPath: testDir, filePath: '../evil.md', content: 'bad' }),
      ).rejects.toThrow('traversal');
    });

    it('should reject absolute file paths', async () => {
      await expect(
        caller.dir.write({ dirPath: testDir, filePath: '/tmp/evil.md', content: 'bad' }),
      ).rejects.toThrow('Absolute paths not allowed');
    });

    it('should write a .txt file', async () => {
      await caller.dir.write({ dirPath: testDir, filePath: 'notes.txt', content: 'plain text' });
      expect(fs.readFileSync(path.join(testDir, 'notes.txt'), 'utf-8')).toBe('plain text');
    });

    describe('createOnly', () => {
      it('[FR-FILES-250] should throw CONFLICT and keep the existing file', async () => {
        await expect(
          caller.dir.write({ dirPath: testDir, filePath: 'notes.md', content: '', createOnly: true }),
        ).rejects.toMatchObject({ code: 'CONFLICT' });
        expect(fs.readFileSync(path.join(testDir, 'notes.md'), 'utf-8')).toBe('# Notes\nSome notes');
      });

      it('[FR-FILES-250] should create a file that does not exist yet', async () => {
        await caller.dir.write({ dirPath: testDir, filePath: 'fresh.md', content: '', createOnly: true });
        expect(fs.existsSync(path.join(testDir, 'fresh.md'))).toBe(true);
      });
    });

    it('[FR-FILES-110] should reject binary file extensions', async () => {
      await expect(
        caller.dir.write({ dirPath: testDir, filePath: 'archive.zip', content: 'bad' }),
      ).rejects.toThrow('not a writable text file');
    });

    it('should round-trip read/write correctly', async () => {
      const content = '# Round trip\n\nSome content with **bold** and _italic_.';
      await caller.dir.write({ dirPath: testDir, filePath: 'round-trip.md', content });
      const result = await caller.dir.read({ dirPath: testDir, filePath: 'round-trip.md' });
      expect(result.content).toBe(content);
    });
  });

  describe('deleteFile', () => {
    describe('reindex on delete', () => {
      it('should delete the file and return success when dirPath maps to an indexed collection', async () => {
        // Same as write reindex test: use /docs dirPath so detectCollection fires,
        // and a nonexistent workspaceSlug so updateAndEmbed throws — must be swallowed.
        const docsDir = path.join(testDir, 'docs');
        fs.mkdirSync(docsDir, { recursive: true });
        fs.writeFileSync(path.join(docsDir, 'to-delete.md'), '# Gone');

        const result = await caller.dir.deleteFile({
          dirPath: docsDir,
          filePath: 'to-delete.md',
          workspaceSlug: 'nonexistent-workspace',
        });

        expect(result.success).toBe(true);
        expect(fs.existsSync(path.join(docsDir, 'to-delete.md'))).toBe(false);
      });
    });

    it('should delete an existing md file', async () => {
      expect(fs.existsSync(path.join(testDir, 'readme.md'))).toBe(true);
      const result = await caller.dir.deleteFile({ dirPath: testDir, filePath: 'readme.md' });
      expect(result.success).toBe(true);
      expect(fs.existsSync(path.join(testDir, 'readme.md'))).toBe(false);
    });

    it('should delete a file in a subdirectory', async () => {
      const result = await caller.dir.deleteFile({ dirPath: testDir, filePath: 'sub/sub-note.md' });
      expect(result.success).toBe(true);
      expect(fs.existsSync(path.join(testDir, 'sub', 'sub-note.md'))).toBe(false);
    });

    it('should throw NOT_FOUND for missing file', async () => {
      await expect(
        caller.dir.deleteFile({ dirPath: testDir, filePath: 'missing.md' }),
      ).rejects.toThrow('not found');
    });

    it('should delete a .txt file', async () => {
      const result = await caller.dir.deleteFile({
        dirPath: testDir,
        filePath: 'empty-sub/not-markdown.txt',
      });
      expect(result.success).toBe(true);
      expect(fs.existsSync(path.join(testDir, 'empty-sub', 'not-markdown.txt'))).toBe(false);
    });

    it('should reject path traversal', async () => {
      await expect(
        caller.dir.deleteFile({ dirPath: testDir, filePath: '../../etc/secret.md' }),
      ).rejects.toThrow('traversal');
    });
  });

  describe('deleteDir', () => {
    it('should delete an existing directory recursively', async () => {
      expect(fs.existsSync(path.join(testDir, 'deep', 'nested', 'deep.md'))).toBe(true);
      const result = await caller.dir.deleteDir({ dirPath: testDir, subDir: 'deep' });
      expect(result.success).toBe(true);
      expect(fs.existsSync(path.join(testDir, 'deep'))).toBe(false);
    });

    it('should delete an empty directory', async () => {
      const emptyDir = path.join(testDir, 'brand-new');
      fs.mkdirSync(emptyDir);
      const result = await caller.dir.deleteDir({ dirPath: testDir, subDir: 'brand-new' });
      expect(result.success).toBe(true);
      expect(fs.existsSync(emptyDir)).toBe(false);
    });

    it('should throw NOT_FOUND for missing directory', async () => {
      await expect(
        caller.dir.deleteDir({ dirPath: testDir, subDir: 'does-not-exist' }),
      ).rejects.toThrow('not found');
    });

    it('should reject path traversal', async () => {
      await expect(caller.dir.deleteDir({ dirPath: testDir, subDir: '../../tmp' })).rejects.toThrow(
        'traversal',
      );
    });
  });

  describe('renameFile', () => {
    it('should rename a file', async () => {
      const result = await caller.dir.renameFile({
        dirPath: testDir,
        oldPath: 'readme.md',
        newPath: 'renamed.md',
      });
      expect(result.success).toBe(true);
      expect(fs.existsSync(path.join(testDir, 'readme.md'))).toBe(false);
      expect(fs.existsSync(path.join(testDir, 'renamed.md'))).toBe(true);
      expect(fs.readFileSync(path.join(testDir, 'renamed.md'), 'utf-8')).toBe(
        '# Readme\nHello world',
      );
    });

    it('should rename a file in a subdirectory', async () => {
      const result = await caller.dir.renameFile({
        dirPath: testDir,
        oldPath: 'sub/sub-note.md',
        newPath: 'sub/renamed-note.md',
      });
      expect(result.success).toBe(true);
      expect(fs.existsSync(path.join(testDir, 'sub', 'sub-note.md'))).toBe(false);
      expect(fs.existsSync(path.join(testDir, 'sub', 'renamed-note.md'))).toBe(true);
    });

    it('[FR-FILES-170] should throw CONFLICT if target already exists', async () => {
      await expect(
        caller.dir.renameFile({ dirPath: testDir, oldPath: 'readme.md', newPath: 'notes.md' }),
      ).rejects.toThrow('already exists');
    });

    it('should throw NOT_FOUND for missing source', async () => {
      await expect(
        caller.dir.renameFile({ dirPath: testDir, oldPath: 'missing.md', newPath: 'new.md' }),
      ).rejects.toThrow('not found');
    });

    it('should rename a .txt file to .txt', async () => {
      const result = await caller.dir.renameFile({
        dirPath: testDir,
        oldPath: 'empty-sub/not-markdown.txt',
        newPath: 'empty-sub/renamed.txt',
      });
      expect(result.success).toBe(true);
      expect(fs.existsSync(path.join(testDir, 'empty-sub', 'not-markdown.txt'))).toBe(false);
      expect(fs.existsSync(path.join(testDir, 'empty-sub', 'renamed.txt'))).toBe(true);
    });

    it('should rename a .txt file to extensionless', async () => {
      const result = await caller.dir.renameFile({
        dirPath: testDir,
        oldPath: 'empty-sub/not-markdown.txt',
        newPath: 'empty-sub/LICENSE',
      });
      expect(result.success).toBe(true);
      expect(fs.existsSync(path.join(testDir, 'empty-sub', 'LICENSE'))).toBe(true);
    });

    it('should reject path traversal on source', async () => {
      await expect(
        caller.dir.renameFile({
          dirPath: testDir,
          oldPath: '../../etc/secret.md',
          newPath: 'new.md',
        }),
      ).rejects.toThrow('traversal');
    });

    it('should reject path traversal on destination', async () => {
      await expect(
        caller.dir.renameFile({
          dirPath: testDir,
          oldPath: 'readme.md',
          newPath: '../../escape.md',
        }),
      ).rejects.toThrow('traversal');
    });
  });

  describe('[H1] workspace-root containment', () => {
    it('list rejects a dirPath outside any workspace root', async () => {
      await expect(caller.dir.list({ dirPath: '/etc' })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    });

    it('listFiles rejects a dirPath outside any workspace root', async () => {
      await expect(caller.dir.listFiles({ dirPath: '/etc' })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    });

    it('read rejects a dirPath outside any workspace root', async () => {
      await expect(
        caller.dir.read({ dirPath: '/etc', filePath: 'passwd' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('readImage rejects a dirPath outside any workspace root', async () => {
      await expect(
        caller.dir.readImage({ dirPath: '/etc', filePath: 'logo.png' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('write rejects a dirPath outside any workspace root', async () => {
      await expect(
        caller.dir.write({ dirPath: '/etc', filePath: 'evil.md', content: 'bad' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('mkdir rejects a dirPath outside any workspace root', async () => {
      await expect(
        caller.dir.mkdir({ dirPath: '/etc', subDir: 'evil' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('deleteFile rejects a dirPath outside any workspace root', async () => {
      await expect(
        caller.dir.deleteFile({ dirPath: '/etc', filePath: 'passwd' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('deleteDir rejects a dirPath outside any workspace root', async () => {
      await expect(
        caller.dir.deleteDir({ dirPath: '/etc', subDir: 'cron.d' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('renameFile rejects a dirPath outside any workspace root', async () => {
      await expect(
        caller.dir.renameFile({ dirPath: '/etc', oldPath: 'hosts', newPath: 'evil' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('renameDir rejects a dirPath outside any workspace root', async () => {
      await expect(
        caller.dir.renameDir({ dirPath: '/etc', oldSubDir: 'cron.d', newSubDir: 'evil' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('allows paths within testDir which is registered as a workspace repo', async () => {
      // Should NOT throw FORBIDDEN — testDir is registered as a workspace repo.
      // Will throw NOT_FOUND instead since 'no-such-file.md' does not exist.
      await expect(
        caller.dir.read({ dirPath: testDir, filePath: 'no-such-file.md' }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('allows paths within ENGY_DIR without explicit workspace registration', async () => {
      // ctx.tmpDir is the ENGY_DIR for this test — should pass containment.
      const engySubDir = path.join(ctx.tmpDir, 'some-ws');
      fs.mkdirSync(engySubDir, { recursive: true });
      const result = await caller.dir.list({ dirPath: engySubDir });
      expect(result).toBeDefined();
    });
  });

  describe('renameDir', () => {
    it('should rename a directory', async () => {
      const result = await caller.dir.renameDir({
        dirPath: testDir,
        oldSubDir: 'sub',
        newSubDir: 'renamed-sub',
      });
      expect(result.success).toBe(true);
      expect(fs.existsSync(path.join(testDir, 'sub'))).toBe(false);
      expect(fs.existsSync(path.join(testDir, 'renamed-sub'))).toBe(true);
      expect(fs.existsSync(path.join(testDir, 'renamed-sub', 'sub-note.md'))).toBe(true);
    });

    it('[FR-FILES-170] should throw CONFLICT if target already exists', async () => {
      await expect(
        caller.dir.renameDir({ dirPath: testDir, oldSubDir: 'sub', newSubDir: 'deep' }),
      ).rejects.toThrow('already exists');
    });

    it('should throw NOT_FOUND for missing source', async () => {
      await expect(
        caller.dir.renameDir({ dirPath: testDir, oldSubDir: 'nonexistent', newSubDir: 'new-dir' }),
      ).rejects.toThrow('not found');
    });

    it('should reject path traversal on source', async () => {
      await expect(
        caller.dir.renameDir({ dirPath: testDir, oldSubDir: '../../tmp', newSubDir: 'new' }),
      ).rejects.toThrow('traversal');
    });

    it('should reject path traversal on destination', async () => {
      await expect(
        caller.dir.renameDir({ dirPath: testDir, oldSubDir: 'sub', newSubDir: '../../escape' }),
      ).rejects.toThrow('traversal');
    });
  });
});
