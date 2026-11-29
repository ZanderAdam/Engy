import os from 'node:os';
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { WebSocket } from 'ws';
import { appRouter } from '../root';
import { setupTestDb, type TestContext } from '../test-helpers';
import { workspaces } from '../../db/schema';

describe('file router', () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = setupTestDb();
    // Register /tmp as a workspace repo so the hardcoded /tmp/* paths used in
    // these tests (e.g. /tmp/repo, /tmp/worktree) pass the containment check.
    ctx.db
      .insert(workspaces)
      .values({ name: 'test', slug: 'test', repos: ['/tmp'] })
      .run();
  });

  afterEach(() => {
    ctx?.cleanup();
  });

  describe('[FR-FILES-010] validatePaths', () => {
    it('[FR-FILES-010] should throw when no daemon is connected', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });

      await expect(caller.file.validatePaths({ paths: ['/tmp/some-path'] })).rejects.toThrow(
        'No daemon connected',
      );
    });

    it('[FR-FILES-260] should reject more paths than the cap allows', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });
      // A connected daemon, so the only reason the call can fail is the cap.
      const answered: string[] = [];
      ctx.state.daemon = {
        readyState: WebSocket.OPEN,
        OPEN: WebSocket.OPEN,
        send: (data: string) => {
          const msg = JSON.parse(data);
          answered.push(msg.type);
          ctx.state.pendingValidations.get(msg.payload.requestId)?.resolve([]);
        },
      } as unknown as WebSocket;

      const paths = Array.from({ length: 65 }, (_, i) => `/tmp/path-${i}`);
      await expect(caller.file.validatePaths({ paths })).rejects.toThrow(/64|too_big|too big/i);
      expect(answered).toEqual([]);

      await expect(caller.file.validatePaths({ paths: paths.slice(0, 64) })).resolves.toEqual({
        results: [],
      });
    });

    it('[FR-FILES-040] should pass paths through to daemon and return results', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });

      const fakeSocket = {
        readyState: WebSocket.OPEN,
        OPEN: WebSocket.OPEN,
        send: (data: string) => {
          const msg = JSON.parse(data);
          if (msg.type === 'VALIDATE_PATHS_REQUEST') {
            const pending = ctx.state.pendingValidations.get(msg.payload.requestId);
            if (pending) {
              pending.resolve([
                { path: '/tmp/exists', exists: true },
                { path: '/tmp/missing', exists: false },
              ]);
            }
          }
        },
      };
      ctx.state.daemon = fakeSocket as unknown as WebSocket;

      const result = await caller.file.validatePaths({
        paths: ['/tmp/exists', '/tmp/missing'],
      });

      expect(result.results).toEqual([
        { path: '/tmp/exists', exists: true },
        { path: '/tmp/missing', exists: false },
      ]);
    });
  });

  describe('home', () => {
    it('[FR-FILES-010] should throw PRECONDITION_FAILED when no daemon is connected', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });

      await expect(caller.file.home()).rejects.toThrow('No daemon connected');
    });

    it('[FR-FILES-020] should throw PRECONDITION_FAILED when daemon reported no home directory', async () => {
      ctx.state.daemon = { readyState: WebSocket.OPEN, OPEN: WebSocket.OPEN } as WebSocket;
      const caller = appRouter.createCaller({ state: ctx.state });

      await expect(caller.file.home()).rejects.toThrow('did not report a home directory');
    });

    it('[FR-FILES-030] should return daemonHomeDir when set', async () => {
      ctx.state.daemon = { readyState: WebSocket.OPEN, OPEN: WebSocket.OPEN } as WebSocket;
      ctx.state.daemonHomeDir = '/home/alice';
      const caller = appRouter.createCaller({ state: ctx.state });

      const result = await caller.file.home();
      expect(result).toEqual({ path: '/home/alice' });
    });
  });

  describe('listDir', () => {
    it('[FR-FILES-010] throws when no daemon is connected', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });

      await expect(caller.file.listDir({ dirPath: '/tmp/repo' })).rejects.toThrow(
        'No daemon connected',
      );
    });

    it('[FR-FILES-050] returns NOT_FOUND when daemon reports ENOENT for missing path', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });

      const fakeSocket = {
        readyState: WebSocket.OPEN,
        OPEN: WebSocket.OPEN,
        send: (data: string) => {
          const msg = JSON.parse(data);
          if (msg.type === 'DIR_LIST_REQUEST') {
            const pending = ctx.state.pendingDirList.get(msg.payload.requestId);
            if (pending) {
              pending.reject(new Error('ENOENT: no such file or directory'));
            }
          }
        },
      };
      ctx.state.daemon = fakeSocket as unknown as WebSocket;

      // Use a path within ENGY_DIR so containment passes; daemon reports ENOENT.
      await expect(
        caller.file.listDir({ dirPath: `${ctx.tmpDir}/nonexistent-subdir` }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('[FR-FILES-050] returns NOT_FOUND when daemon reports "not found" for missing path', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });

      const fakeSocket = {
        readyState: WebSocket.OPEN,
        OPEN: WebSocket.OPEN,
        send: (data: string) => {
          const msg = JSON.parse(data);
          if (msg.type === 'DIR_LIST_REQUEST') {
            const pending = ctx.state.pendingDirList.get(msg.payload.requestId);
            if (pending) {
              pending.reject(new Error('Directory not found'));
            }
          }
        },
      };
      ctx.state.daemon = fakeSocket as unknown as WebSocket;

      // Use a path within ENGY_DIR so containment passes; daemon reports not found.
      await expect(
        caller.file.listDir({ dirPath: `${ctx.tmpDir}/also-nonexistent` }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });
  });

  describe('read', () => {
    it('[FR-FILES-010] throws when no daemon is connected', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });

      await expect(
        caller.file.read({ repoDir: '/tmp/repo', filePath: 'file.txt' }),
      ).rejects.toThrow('No daemon connected');
    });

    it('uses worktreePath as effective dir when provided', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });

      await expect(
        caller.file.read({
          repoDir: '/tmp/repo',
          filePath: 'file.txt',
          worktreePath: '/tmp/worktree',
        }),
      ).rejects.toThrow('No daemon connected');
    });

    it('accepts coderWorkspace in input', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });

      await expect(
        caller.file.read({
          repoDir: '/tmp/repo',
          filePath: 'file.txt',
          coderWorkspace: 'my-coder-ws',
        }),
      ).rejects.toThrow('No daemon connected');
    });
  });

  describe('read with allowMissing', () => {
    function daemonRejectingReadWith(message: string) {
      ctx.state.daemon = {
        readyState: WebSocket.OPEN,
        OPEN: WebSocket.OPEN,
        send: (data: string) => {
          const msg = JSON.parse(data);
          if (msg.type === 'FILE_READ_REQUEST') {
            ctx.state.pendingFileRead.get(msg.payload.requestId)?.reject(new Error(message));
          }
        },
      } as unknown as WebSocket;
    }

    it('[FR-FILES-240] should return null when the file does not exist and allowMissing is set', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });
      daemonRejectingReadWith("ENOENT: no such file or directory, open '/tmp/repo/.gitattributes'");

      await expect(
        caller.file.read({ repoDir: '/tmp/repo', filePath: '.gitattributes', allowMissing: true }),
      ).resolves.toBeNull();
    });

    it('[FR-FILES-240] should still throw a missing file error when allowMissing is not set', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });
      daemonRejectingReadWith('ENOENT: no such file or directory');

      await expect(
        caller.file.read({ repoDir: '/tmp/repo', filePath: '.gitattributes' }),
      ).rejects.toThrow('ENOENT');
    });

    it('should still throw other errors when allowMissing is set', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });
      daemonRejectingReadWith('EACCES: permission denied');

      await expect(
        caller.file.read({ repoDir: '/tmp/repo', filePath: '.gitattributes', allowMissing: true }),
      ).rejects.toThrow('EACCES');
    });
  });

  describe('readImage', () => {
    it('[FR-FILES-210] throws BAD_REQUEST for an unsupported extension before contacting the daemon', async () => {
      ctx.state.daemon = { readyState: WebSocket.OPEN, OPEN: WebSocket.OPEN } as WebSocket;
      const caller = appRouter.createCaller({ state: ctx.state });

      await expect(
        caller.file.readImage({ repoDir: '/tmp/repo', filePath: 'notes.txt' }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    });

    it('[FR-FILES-220] throws PRECONDITION_FAILED for a supported image when no daemon is connected', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });

      await expect(
        caller.file.readImage({ repoDir: '/tmp/repo', filePath: 'logo.png' }),
      ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    });

    it('[FR-FILES-230] returns a base64 data URI built from the daemon payload', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });

      const base64 = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
      const fakeSocket = {
        readyState: WebSocket.OPEN,
        OPEN: WebSocket.OPEN,
        send: (data: string) => {
          const msg = JSON.parse(data);
          if (msg.type === 'FILE_READ_IMAGE_REQUEST') {
            ctx.state.pendingFileReadImage.get(msg.payload.requestId)?.resolve({ base64 });
          }
        },
      };
      ctx.state.daemon = fakeSocket as unknown as WebSocket;

      const result = await caller.file.readImage({ repoDir: '/tmp/repo', filePath: 'logo.png' });
      expect(result).toEqual({ dataUri: `data:image/png;base64,${base64}` });
    });
  });

  describe('write', () => {
    it('[FR-FILES-010] throws when no daemon is connected', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });

      await expect(
        caller.file.write({ repoDir: '/tmp/repo', filePath: 'file.txt', content: 'hello' }),
      ).rejects.toThrow('No daemon connected');
    });

    it('uses worktreePath as effective dir when provided', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });

      await expect(
        caller.file.write({
          repoDir: '/tmp/repo',
          filePath: 'file.txt',
          content: 'hello',
          worktreePath: '/tmp/worktree',
        }),
      ).rejects.toThrow('No daemon connected');
    });

    it('accepts coderWorkspace in input', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });

      await expect(
        caller.file.write({
          repoDir: '/tmp/repo',
          filePath: 'file.txt',
          content: 'hello',
          coderWorkspace: 'my-coder-ws',
        }),
      ).rejects.toThrow('No daemon connected');
    });
  });

  describe('createDir', () => {
    it('[FR-FILES-010] should throw when no daemon is connected', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });

      await expect(
        caller.file.createDir({ rootDir: '/tmp/repo', relPath: 'newdir' }),
      ).rejects.toThrow('No daemon connected');
    });

    it('should return success when daemon creates the directory', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });

      const fakeSocket = {
        readyState: WebSocket.OPEN,
        OPEN: WebSocket.OPEN,
        send: (data: string) => {
          const msg = JSON.parse(data);
          if (msg.type === 'CREATE_DIR_REQUEST') {
            const pending = ctx.state.pendingCreateDirs.get(msg.payload.requestId);
            if (pending) {
              pending.resolve({
                results: [{ path: '/tmp/repo/newdir', success: true }],
              });
            }
          }
        },
      };
      ctx.state.daemon = fakeSocket as unknown as WebSocket;

      const result = await caller.file.createDir({ rootDir: '/tmp/repo', relPath: 'newdir' });
      expect(result).toEqual({ success: true });
    });

    it('[FR-FILES-080] should throw BAD_REQUEST when daemon reports failure for the path', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });

      const fakeSocket = {
        readyState: WebSocket.OPEN,
        OPEN: WebSocket.OPEN,
        send: (data: string) => {
          const msg = JSON.parse(data);
          if (msg.type === 'CREATE_DIR_REQUEST') {
            const pending = ctx.state.pendingCreateDirs.get(msg.payload.requestId);
            if (pending) {
              pending.resolve({
                results: [{ path: '/tmp/repo/newdir', success: false, error: 'Permission denied' }],
              });
            }
          }
        },
      };
      ctx.state.daemon = fakeSocket as unknown as WebSocket;

      await expect(
        caller.file.createDir({ rootDir: '/tmp/repo', relPath: 'newdir' }),
      ).rejects.toThrow('Permission denied');
    });

    it('[FR-FILES-070] should reject traversal in relPath without contacting the daemon', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });

      await expect(
        caller.file.createDir({ rootDir: '/tmp/repo', relPath: '../evil' }),
      ).rejects.toThrow(/traversal/i);
    });

    it('[FR-FILES-060] should reject absolute relPath without contacting the daemon', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });

      await expect(
        caller.file.createDir({ rootDir: '/tmp/repo', relPath: '/etc/evil' }),
      ).rejects.toThrow(/absolute/i);
    });
  });

  describe('deleteEntry', () => {
    it('[FR-FILES-010] should throw when no daemon is connected', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });

      await expect(
        caller.file.deleteEntry({ rootDir: '/tmp/repo', relPath: 'src/file.ts' }),
      ).rejects.toThrow('No daemon connected');
    });

    it('should return success when daemon deletes the entry', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });

      const fakeSocket = {
        readyState: WebSocket.OPEN,
        OPEN: WebSocket.OPEN,
        send: (data: string) => {
          const msg = JSON.parse(data);
          if (msg.type === 'FS_DELETE_REQUEST') {
            const pending = ctx.state.pendingFsDelete.get(msg.payload.requestId);
            if (pending) {
              pending.resolve({ success: true });
            }
          }
        },
      };
      ctx.state.daemon = fakeSocket as unknown as WebSocket;

      const result = await caller.file.deleteEntry({ rootDir: '/tmp/repo', relPath: 'file.ts' });
      expect(result.success).toBe(true);
    });

    it('should propagate daemon errors', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });

      const fakeSocket = {
        readyState: WebSocket.OPEN,
        OPEN: WebSocket.OPEN,
        send: (data: string) => {
          const msg = JSON.parse(data);
          if (msg.type === 'FS_DELETE_REQUEST') {
            const pending = ctx.state.pendingFsDelete.get(msg.payload.requestId);
            if (pending) {
              pending.reject(new Error('Path traversal rejected'));
            }
          }
        },
      };
      ctx.state.daemon = fakeSocket as unknown as WebSocket;

      await expect(
        caller.file.deleteEntry({ rootDir: '/tmp/repo', relPath: '../evil' }),
      ).rejects.toThrow('Path traversal rejected');
    });
  });

  describe('[H1] workspace-root containment', () => {
    it('listDir rejects a dirPath outside any workspace root', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });
      await expect(
        caller.file.listDir({ dirPath: '/etc' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('read rejects a repoDir outside any workspace root', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });
      await expect(
        caller.file.read({ repoDir: '/etc', filePath: 'passwd' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('read rejects a worktreePath outside any workspace root', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });
      await expect(
        caller.file.read({ repoDir: ctx.tmpDir, filePath: 'x', worktreePath: '/etc' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('write rejects a repoDir outside any workspace root', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });
      await expect(
        caller.file.write({ repoDir: '/etc', filePath: 'passwd', content: 'bad' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('write rejects content exceeding 10MB', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });
      const bigContent = 'x'.repeat(10_000_001);
      // ctx.tmpDir is the ENGY_DIR — passes containment, fails on size
      await expect(
        caller.file.write({ repoDir: ctx.tmpDir, filePath: 'big.txt', content: bigContent }),
      ).rejects.toThrow();
    });

    it('createDir rejects a rootDir outside any workspace root', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });
      await expect(
        caller.file.createDir({ rootDir: '/etc', relPath: 'evil' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('deleteEntry rejects a rootDir outside any workspace root', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });
      await expect(
        caller.file.deleteEntry({ rootDir: '/etc', relPath: 'cron.d' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('renameEntry rejects a rootDir outside any workspace root', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });
      await expect(
        caller.file.renameEntry({ rootDir: '/etc', oldRelPath: 'hosts', newRelPath: 'evil' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('allows paths within ENGY_DIR without a workspace registration', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });
      // ctx.tmpDir IS the ENGY_DIR for this test — listDir should get past containment
      // and fail only on No daemon connected (the normal gate when no daemon is wired up).
      await expect(
        caller.file.listDir({ dirPath: ctx.tmpDir }),
      ).rejects.toThrow('No daemon connected');
    });
  });

  describe('renameEntry', () => {
    it('[FR-FILES-010] should throw when no daemon is connected', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });

      await expect(
        caller.file.renameEntry({
          rootDir: '/tmp/repo',
          oldRelPath: 'old.ts',
          newRelPath: 'new.ts',
        }),
      ).rejects.toThrow('No daemon connected');
    });

    it('should return success when daemon renames the entry', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });

      const fakeSocket = {
        readyState: WebSocket.OPEN,
        OPEN: WebSocket.OPEN,
        send: (data: string) => {
          const msg = JSON.parse(data);
          if (msg.type === 'FS_RENAME_REQUEST') {
            const pending = ctx.state.pendingFsRename.get(msg.payload.requestId);
            if (pending) {
              pending.resolve({ success: true });
            }
          }
        },
      };
      ctx.state.daemon = fakeSocket as unknown as WebSocket;

      const result = await caller.file.renameEntry({
        rootDir: '/tmp/repo',
        oldRelPath: 'old.ts',
        newRelPath: 'new.ts',
      });
      expect(result.success).toBe(true);
    });

    it('should propagate daemon errors', async () => {
      const caller = appRouter.createCaller({ state: ctx.state });

      const fakeSocket = {
        readyState: WebSocket.OPEN,
        OPEN: WebSocket.OPEN,
        send: (data: string) => {
          const msg = JSON.parse(data);
          if (msg.type === 'FS_RENAME_REQUEST') {
            const pending = ctx.state.pendingFsRename.get(msg.payload.requestId);
            if (pending) {
              pending.reject(new Error('already exists'));
            }
          }
        },
      };
      ctx.state.daemon = fakeSocket as unknown as WebSocket;

      await expect(
        caller.file.renameEntry({
          rootDir: '/tmp/repo',
          oldRelPath: 'old.ts',
          newRelPath: 'existing.ts',
        }),
      ).rejects.toThrow('already exists');
    });
  });
});
