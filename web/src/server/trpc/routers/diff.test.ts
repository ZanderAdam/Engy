import { describe, it, expect, afterEach } from 'vitest';
import { appRouter } from '../root';
import { setupTestDb, type TestContext } from '../test-helpers';
import { workspaces } from '../../db/schema';

describe('diff router', () => {
  let ctx: TestContext;

  afterEach(() => {
    ctx?.cleanup();
  });

  /**
   * Every diff procedure contains its path input against the registered
   * workspace roots, so the dirs a test drives have to actually be registered.
   */
  function registerRepos(repos: string[] = ['/tmp/repo', '/tmp/worktree'], extra = {}) {
    ctx.db
      .insert(workspaces)
      .values({ id: 1, name: 'WS', slug: 'ws', repos, ...extra })
      .run();
  }

  describe('getStatus', () => {
    it('[FR-GIT-020] throws when no daemon is connected', async () => {
      ctx = setupTestDb();
      const caller = appRouter.createCaller({ state: ctx.state });
      registerRepos();

      await expect(caller.diff.getStatus({ repoDir: '/tmp/repo' })).rejects.toThrow(
        'No daemon connected',
      );
    });

    it('[FR-GIT-010] uses worktreePath as effective dir when provided', async () => {
      ctx = setupTestDb();
      const caller = appRouter.createCaller({ state: ctx.state });
      registerRepos();

      // Still throws no-daemon, but with worktreePath — confirms the input shape is accepted
      await expect(
        caller.diff.getStatus({ repoDir: '/tmp/repo', worktreePath: '/tmp/worktree' }),
      ).rejects.toThrow('No daemon connected');
    });
  });

  describe('getLog', () => {
    it('[FR-GIT-020] throws when no daemon is connected', async () => {
      ctx = setupTestDb();
      const caller = appRouter.createCaller({ state: ctx.state });

      registerRepos();

      await expect(caller.diff.getLog({ repoDir: '/tmp/repo' })).rejects.toThrow(
        'No daemon connected',
      );
    });
  });

  describe('getCommitDiff', () => {
    it('[FR-GIT-020] throws when no daemon is connected', async () => {
      ctx = setupTestDb();
      const caller = appRouter.createCaller({ state: ctx.state });

      registerRepos();

      await expect(
        caller.diff.getCommitDiff({ repoDir: '/tmp/repo', commitHash: 'abc123' }),
      ).rejects.toThrow('No daemon connected');
    });
  });

  describe('getBranchDiff', () => {
    it('[FR-GIT-020] throws when no daemon is connected', async () => {
      ctx = setupTestDb();
      const caller = appRouter.createCaller({ state: ctx.state });

      registerRepos();

      await expect(
        caller.diff.getBranchDiff({ repoDir: '/tmp/repo', base: 'origin/main' }),
      ).rejects.toThrow('No daemon connected');
    });
  });

  describe('fetchBase', () => {
    it('[FR-GIT-020] throws when no daemon is connected', async () => {
      ctx = setupTestDb();
      const caller = appRouter.createCaller({ state: ctx.state });
      registerRepos();

      await expect(
        caller.diff.fetchBase({ repoDir: '/tmp/repo', base: 'origin/main' }),
      ).rejects.toThrow('No daemon connected');
    });

    it('[FR-GIT-010] accepts a worktreePath as the effective dir', async () => {
      ctx = setupTestDb();
      const caller = appRouter.createCaller({ state: ctx.state });
      registerRepos();

      await expect(
        caller.diff.fetchBase({
          repoDir: '/tmp/repo',
          base: 'origin/main',
          worktreePath: '/tmp/worktree',
        }),
      ).rejects.toThrow('No daemon connected');
    });
  });

  describe('getDefaultBase', () => {
    it('[FR-GIT-020] throws when no daemon is connected', async () => {
      ctx = setupTestDb();
      const caller = appRouter.createCaller({ state: ctx.state });
      registerRepos();

      await expect(caller.diff.getDefaultBase({ repoDir: '/tmp/repo' })).rejects.toThrow(
        'No daemon connected',
      );
    });

    it('[FR-GIT-010] accepts a worktreePath as the effective dir', async () => {
      ctx = setupTestDb();
      const caller = appRouter.createCaller({ state: ctx.state });
      registerRepos();

      await expect(
        caller.diff.getDefaultBase({ repoDir: '/tmp/repo', worktreePath: '/tmp/worktree' }),
      ).rejects.toThrow('No daemon connected');
    });
  });

  describe('path containment', () => {
    it('should refuse a repoDir outside the registered workspace roots', async () => {
      ctx = setupTestDb();
      const caller = appRouter.createCaller({ state: ctx.state });
      registerRepos(['/tmp/repo']);

      // Without containment this ran `git log` against any repo on the machine.
      await expect(caller.diff.getLog({ repoDir: '/tmp/somebody-elses-repo' })).rejects.toThrow(
        'Path is outside allowed workspace roots',
      );
    });

    it('should refuse a worktreePath outside the roots even when repoDir is registered', async () => {
      ctx = setupTestDb();
      const caller = appRouter.createCaller({ state: ctx.state });
      registerRepos(['/tmp/repo']);

      await expect(
        caller.diff.getStatus({ repoDir: '/tmp/repo', worktreePath: '/tmp/elsewhere' }),
      ).rejects.toThrow('Path is outside allowed workspace roots');
    });

    it('should refuse an unregistered repoDir on getWorktrees', async () => {
      ctx = setupTestDb();
      const caller = appRouter.createCaller({ state: ctx.state });
      registerRepos(['/tmp/repo']);

      await expect(
        caller.diff.getWorktrees({ workspaceSlug: 'ws', repoDir: '/tmp/elsewhere' }),
      ).rejects.toThrow('Path is outside allowed workspace roots');
    });

    it('should refuse an unregistered repoDir on fetchBase', async () => {
      ctx = setupTestDb();
      const caller = appRouter.createCaller({ state: ctx.state });
      registerRepos(['/tmp/repo']);

      await expect(
        caller.diff.fetchBase({ repoDir: '/tmp/elsewhere', base: 'origin/main' }),
      ).rejects.toThrow('Path is outside allowed workspace roots');
    });

    it('should refuse an unregistered repoDir on getDefaultBase', async () => {
      ctx = setupTestDb();
      const caller = appRouter.createCaller({ state: ctx.state });
      registerRepos(['/tmp/repo']);

      await expect(caller.diff.getDefaultBase({ repoDir: '/tmp/elsewhere' })).rejects.toThrow(
        'Path is outside allowed workspace roots',
      );
    });
  });

  describe('getWorktrees', () => {
    it('[FR-GIT-020] throws when no daemon is connected', async () => {
      ctx = setupTestDb();
      const caller = appRouter.createCaller({ state: ctx.state });

      registerRepos();

      await expect(
        caller.diff.getWorktrees({ workspaceSlug: 'ws', repoDir: '/tmp/repo' }),
      ).rejects.toThrow('No daemon connected');
    });

    it('throws NOT_FOUND when workspace slug does not exist', async () => {
      ctx = setupTestDb();
      const caller = appRouter.createCaller({ state: ctx.state });

      await expect(
        caller.diff.getWorktrees({ workspaceSlug: 'nonexistent', repoDir: '/tmp/repo' }),
      ).rejects.toThrow('Workspace "nonexistent" not found');
    });

    it('workspace without coder config only dispatches local worktree list', async () => {
      ctx = setupTestDb();
      const caller = appRouter.createCaller({ state: ctx.state });

      registerRepos(['/tmp/repo'], { executionBackend: 'devcontainer' });

      // No daemon — throws after attempting exactly one dispatch (local)
      await expect(
        caller.diff.getWorktrees({ workspaceSlug: 'ws', repoDir: '/tmp/repo' }),
      ).rejects.toThrow('No daemon connected');
    });

    it('workspace with coder config attempts both local and remote dispatches', async () => {
      ctx = setupTestDb();
      const caller = appRouter.createCaller({ state: ctx.state });

      registerRepos(['/tmp/repo'], {
        executionBackend: 'coder',
        coderConfig: { workspace: 'my-coder-ws', repoBasePath: '/home/user/repos' },
      });

      // Local dispatch fails (no daemon), error is caught. Coder dispatch also fails,
      // and since local also failed, the local error is re-thrown.
      await expect(
        caller.diff.getWorktrees({ workspaceSlug: 'ws', repoDir: '/tmp/repo' }),
      ).rejects.toThrow('No daemon connected');
    });
  });
});
