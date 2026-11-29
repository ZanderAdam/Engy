import { describe, it, expect, afterEach } from 'vitest';
import { WebSocket } from 'ws';
import { appRouter } from '../root';
import { setupTestDb, type TestContext } from '../test-helpers';
import { getDb } from '../../db/client';
import { reviewWorktrees, workspaces } from '../../db/schema';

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

  describe('getPatch', () => {
    it('[FR-GIT-020] throws when no daemon is connected', async () => {
      ctx = setupTestDb();
      const caller = appRouter.createCaller({ state: ctx.state });
      registerRepos(['/tmp/repo', '/tmp/worktree', '/tmp/engy']);

      await expect(
        caller.diff.getPatch({
          repoDir: '/tmp/repo',
          filePath: 'src/a.ts',
          spec: { kind: 'unstaged' },
        }),
      ).rejects.toThrow('No daemon connected');
    });

    it('[FR-GIT-560] should refuse a repoDir outside the registered roots before asking the daemon', async () => {
      ctx = setupTestDb();
      const caller = appRouter.createCaller({ state: ctx.state });
      registerRepos();

      await expect(
        caller.diff.getPatch({ repoDir: '/etc', filePath: 'passwd', spec: { kind: 'unstaged' } }),
      ).rejects.toThrow(/outside/);
    });

    it('[FR-GIT-390] accepts every patch spec kind', async () => {
      ctx = setupTestDb();
      const caller = appRouter.createCaller({ state: ctx.state });
      registerRepos(['/tmp/repo', '/tmp/worktree', '/tmp/engy']);
      const specs = [
        { kind: 'staged' as const, head: 'abc' },
        { kind: 'unstaged' as const },
        { kind: 'commit' as const, hash: 'abc' },
        { kind: 'range' as const, from: 'base', to: 'head' },
      ];

      for (const spec of specs) {
        await expect(
          caller.diff.getPatch({ repoDir: '/tmp/repo', filePath: 'a.ts', spec }),
        ).rejects.toThrow('No daemon connected');
      }
    });

    it('[FR-GIT-390] rejects a spec kind it does not know', async () => {
      ctx = setupTestDb();
      const caller = appRouter.createCaller({ state: ctx.state });
      registerRepos(['/tmp/repo', '/tmp/worktree', '/tmp/engy']);

      await expect(
        caller.diff.getPatch({
          repoDir: '/tmp/repo',
          filePath: 'a.ts',
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          spec: { kind: 'whatever' } as any,
        }),
      ).rejects.toThrow();
    });

    it('[FR-GIT-010] accepts a worktreePath as the effective dir', async () => {
      ctx = setupTestDb();
      const caller = appRouter.createCaller({ state: ctx.state });
      registerRepos(['/tmp/repo', '/tmp/worktree', '/tmp/engy']);

      await expect(
        caller.diff.getPatch({
          repoDir: '/tmp/repo',
          worktreePath: '/tmp/worktree',
          filePath: 'a.ts',
          spec: { kind: 'unstaged' },
        }),
      ).rejects.toThrow('No daemon connected');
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

  describe('getBranch', () => {
    it('[FR-GIT-510] answers a review worktree with the PR head branch when asked for comments', async () => {
      ctx = setupTestDb();
      const worktreePath = '/tmp/engy/_review/repo/pr-7';
      getDb()
        .insert(reviewWorktrees)
        .values({
          repoPath: '/tmp/repo',
          repoFullName: 'acme/repo',
          prNumber: 7,
          worktreePath,
          headRefName: 'feature/tokens',
          headSha: 'abc',
          createdByReview: true,
        })
        .run();
      const caller = appRouter.createCaller({ state: ctx.state });
      registerRepos(['/tmp/repo', '/tmp/worktree', '/tmp/engy']);
      ctx.state.daemon = {
        readyState: WebSocket.OPEN,
        OPEN: WebSocket.OPEN,
        send: (data: string) => {
          const msg = JSON.parse(data);
          ctx.state.pendingGitBranch
            .get(msg.payload.requestId)
            ?.resolve({ branch: 'engy/review/pr-7', repoRoot: '/tmp/repo' });
        },
      } as unknown as WebSocket;

      await expect(
        caller.diff.getBranch({ repoDir: '/tmp/repo', worktreePath, forComments: true }),
      ).resolves.toEqual({ branch: 'feature/tokens', repoRoot: '/tmp/repo' });
      await expect(caller.diff.getBranch({ repoDir: '/tmp/repo', worktreePath })).resolves.toEqual({
        branch: 'engy/review/pr-7',
        repoRoot: '/tmp/repo',
      });
    });

    it('[FR-GIT-510] asks the daemon for the branch alone, without a status listing', async () => {
      ctx = setupTestDb();
      const caller = appRouter.createCaller({ state: ctx.state });
      registerRepos(['/tmp/repo', '/tmp/worktree', '/tmp/engy']);
      const sent: string[] = [];
      ctx.state.daemon = {
        readyState: WebSocket.OPEN,
        OPEN: WebSocket.OPEN,
        send: (data: string) => {
          const msg = JSON.parse(data);
          sent.push(msg.type);
          ctx.state.pendingGitBranch
            .get(msg.payload.requestId)
            ?.resolve({ branch: 'feature/login', repoRoot: '/tmp/repo' });
        },
      } as unknown as WebSocket;

      await expect(caller.diff.getBranch({ repoDir: '/tmp/repo' })).resolves.toEqual({
        branch: 'feature/login',
        repoRoot: '/tmp/repo',
      });
      expect(sent).toEqual(['GIT_BRANCH_REQUEST']);
    });

    // A daemon older than GIT_BRANCH_REQUEST leaves it unanswered. The diff
    // surface keys its comment threads on the branch, so losing it hides every
    // comment and silently drops new ones — status carries the same branch.
    it('[FR-GIT-510] falls back to status when the daemon cannot answer a branch request', async () => {
      ctx = setupTestDb();
      const caller = appRouter.createCaller({ state: ctx.state });
      registerRepos(['/tmp/repo', '/tmp/worktree', '/tmp/engy']);
      const asked: string[] = [];
      ctx.state.daemon = {
        readyState: WebSocket.OPEN,
        OPEN: WebSocket.OPEN,
        send: (data: string) => {
          const msg = JSON.parse(data);
          asked.push(msg.type);
          if (msg.type === 'GIT_BRANCH_REQUEST') {
            ctx.state.pendingGitBranch
              .get(msg.payload.requestId)
              ?.reject(new Error('unknown message type'));
            return;
          }
          ctx.state.pendingGitStatus
            .get(msg.payload.requestId)
            ?.resolve({ files: [], branch: 'feature/login' });
        },
      } as unknown as WebSocket;

      await expect(caller.diff.getBranch({ repoDir: '/tmp/repo' })).resolves.toEqual({
        branch: 'feature/login',
        repoRoot: null,
      });
      expect(asked).toEqual(['GIT_BRANCH_REQUEST', 'GIT_STATUS_REQUEST']);
    });

    it('[FR-GIT-010] accepts a worktreePath as the effective dir', async () => {
      ctx = setupTestDb();
      const caller = appRouter.createCaller({ state: ctx.state });
      registerRepos(['/tmp/repo', '/tmp/worktree', '/tmp/engy']);
      let askedFor: string | null = null;
      ctx.state.daemon = {
        readyState: WebSocket.OPEN,
        OPEN: WebSocket.OPEN,
        send: (data: string) => {
          const msg = JSON.parse(data);
          askedFor = msg.payload.repoDir;
          ctx.state.pendingGitBranch
            .get(msg.payload.requestId)
            ?.resolve({ branch: 'wt', repoRoot: '/tmp/repo' });
        },
      } as unknown as WebSocket;

      await caller.diff.getBranch({ repoDir: '/tmp/repo', worktreePath: '/tmp/worktree' });

      expect(askedFor).toBe('/tmp/worktree');
    });

    it('[FR-GIT-020] throws when no daemon is connected', async () => {
      ctx = setupTestDb();
      const caller = appRouter.createCaller({ state: ctx.state });
      registerRepos(['/tmp/repo', '/tmp/worktree', '/tmp/engy']);

      await expect(caller.diff.getBranch({ repoDir: '/tmp/repo' })).rejects.toThrow(
        'No daemon connected',
      );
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
