import { createServer, type Server } from 'node:http';
import { projects, workspaces } from '../db/schema';
import type { TestContext } from '../trpc/test-helpers';
import type { AppState, TerminalSessionMeta } from '../trpc/context';
import { fakeDaemon } from '../hooks/test-helpers';
import { handleGameFeedbackRequest } from './http';

export const PNG = Buffer.from('\x89PNG\r\n\x1a\nimage', 'latin1').toString('base64');

export function seedProject(ctx: TestContext, slug = 'shanty') {
  const workspace = ctx.db.insert(workspaces).values({ name: slug, slug }).returning().get();
  const project = ctx.db
    .insert(projects)
    .values({ workspaceId: workspace.id, name: `Project ${slug}`, slug, projectDir: slug })
    .returning()
    .get();
  return { workspace, project };
}

export function connectDaemon(state: AppState) {
  const daemon = fakeDaemon();
  state.terminalDaemon = daemon.ws;
  state.daemonTerminalSessions.synced = true;
  state.daemonTerminalSessions.agentExited = new Set();
  const pastes = () =>
    daemon.sent
      .map((frame) => JSON.parse(frame) as { d?: string; sessionId: string })
      .filter((frame) => frame.d?.startsWith('\x1b[200~'));
  return { ...daemon, pastes };
}

export function addTerminal(
  state: AppState,
  sessionId: string,
  overrides: Partial<TerminalSessionMeta> = {},
): TerminalSessionMeta {
  const meta: TerminalSessionMeta = {
    scopeType: 'project',
    scopeLabel: sessionId,
    workingDir: '/tmp',
    agentType: 'claude',
    activityState: 'idle',
    workspaceSlug: 'shanty',
    projectSlug: 'shanty',
    cols: 80,
    rows: 24,
    ...overrides,
  };
  state.terminalSessionMeta.set(sessionId, meta);
  state.daemonTerminalSessions.ids.add(sessionId);
  return meta;
}

export function startFeedbackServer(state: AppState): Promise<{ server: Server; url: string }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => handleGameFeedbackRequest(state, req, res));
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({ server, url: `http://127.0.0.1:${port}/game-feedback` });
    });
  });
}
