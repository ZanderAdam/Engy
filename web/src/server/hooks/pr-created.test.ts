import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setupTestDb, type TestContext } from '../trpc/test-helpers';
import { appRouter } from '../trpc/root';
import { projects, prs, tasks, workspaces } from '../db/schema';
import { linkSpawnedTerminal } from '../tasks/sessions';
import { recordSessionStart } from '../ws/terminal-session-history';
import type { TerminalSessionMeta } from '../trpc/context';
import { handlePrCreated, PR_CREATED_EVENT } from './pr-created';
import { hookPayload } from './test-helpers';

describe('PR created hook', () => {
  let ctx: TestContext;
  let taskId: number;
  let meta: TerminalSessionMeta;

  beforeEach(() => {
    ctx = setupTestDb();
    const ws = ctx.db.insert(workspaces).values({ name: 'ws', slug: 'ws' }).returning().get();
    const project = ctx.db
      .insert(projects)
      .values({ workspaceId: ws.id, name: 'proj', slug: 'proj' })
      .returning()
      .get();
    taskId = ctx.db
      .insert(tasks)
      .values({ title: 'A', projectId: project.id })
      .returning()
      .get().id;
    meta = {
      scopeType: 'project',
      scopeLabel: 'impl: A',
      workingDir: '/repo',
      agentType: 'claude',
      taskId,
      cols: 80,
      rows: 24,
    };
    ctx.state.terminalSessionMeta.set('t1', meta);
    recordSessionStart('t1', meta);
    linkSpawnedTerminal('t1', meta);
  });

  afterEach(() => ctx.cleanup());

  async function taskPrs() {
    const sessions = await appRouter.createCaller({ state: ctx.state }).task.listSessions({
      id: taskId,
    });
    return sessions.flatMap((session) => session.prs.map((pr) => `${pr.url} ${pr.title}`));
  }

  function prCreated(fields: Record<string, unknown>) {
    handlePrCreated(hookPayload(PR_CREATED_EVENT, fields), meta, ctx.state, 't1');
  }

  it('[FR-TERMINAL-2400] should list a PR the session created on its task', async () => {
    prCreated({ number: 12, url: 'https://github.com/acme/app/pull/12' });

    expect(await taskPrs()).toEqual(['https://github.com/acme/app/pull/12 null']);
  });

  it('[FR-TERMINAL-2400] should record a PR once when the event repeats', async () => {
    prCreated({ number: 12, url: 'https://github.com/acme/app/pull/12' });
    prCreated({ number: 12, url: 'https://github.com/acme/app/pull/12' });

    expect(await taskPrs()).toHaveLength(1);
  });

  it("[FR-TERMINAL-2400] should build the URL from the session directory's GitHub origin when it is missing", async () => {
    ctx.state.repoFullNames.set('/repo/.wt/feat', 'acme/app');
    meta.agentCwd = '/repo/.wt/feat';

    prCreated({ number: 7 });

    await vi.waitFor(async () =>
      expect(await taskPrs()).toEqual(['https://github.com/acme/app/pull/7 null']),
    );
  });

  it('[FR-TERMINAL-2400] should record nothing when the repo of a URL-less PR cannot be resolved', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    prCreated({ number: 7 });

    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith('[hooks] Could not record PR #7:', expect.any(Error)),
    );
    expect(await taskPrs()).toEqual([]);
    warn.mockRestore();
  });

  it('[FR-TERMINAL-2400] should refuse a URL that is not a GitHub PR, or a bad number', async () => {
    prCreated({ number: 12, url: 'https://evil.example/acme/app/pull/12' });
    prCreated({ number: 12, url: 'https://github.com/acme/app/issues/12' });
    prCreated({ url: 'https://github.com/acme/app/pull/0' });
    prCreated({ url: 42 });
    ctx.state.repoFullNames.set('/repo', 'acme/app');
    prCreated({ number: -1 });
    prCreated({ number: '5' });
    prCreated({ number: 1.5 });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(await taskPrs()).toEqual([]);
  });

  it('[FR-TASK-380] should show the title while the PR poller tracks the PR as open', async () => {
    ctx.db
      .insert(prs)
      .values({
        repo: '/repo',
        repoFullName: 'acme/app',
        number: 12,
        title: 'Add PR links',
        url: 'https://github.com/acme/app/pull/12',
        headBranch: 'feat',
        author: 'me',
        checks: [],
      })
      .run();

    prCreated({ number: 12, url: 'https://github.com/acme/app/pull/12' });

    expect(await taskPrs()).toEqual(['https://github.com/acme/app/pull/12 Add PR links']);
  });
});
