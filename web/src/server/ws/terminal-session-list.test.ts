import { describe, it, expect } from 'vitest';
import type { WebSocket } from 'ws';
import { listProjectActivity, listTerminalSessions } from './terminal-session-list';
import type { AppState } from '../trpc/context';

type Meta = AppState['terminalSessionMeta'] extends Map<string, infer V> ? V : never;

function meta(overrides: Partial<Meta> = {}): Meta {
  return {
    scopeType: 'project',
    scopeLabel: 'claude: web',
    workingDir: '/repo/web',
    groupKey: 'project:ws:alpha',
    workspaceSlug: 'ws',
    projectSlug: 'alpha',
    worktreeBranch: undefined,
    activityState: 'idle',
    cols: 80,
    rows: 24,
    ...overrides,
  } as Meta;
}

function openWs(): WebSocket {
  return { readyState: 1 } as WebSocket; // 1 === WebSocket.OPEN
}

function makeState(
  metaEntries: Array<[string, Meta]>,
  sockets: Record<string, Set<WebSocket>> = {},
): Pick<AppState, 'terminalSessionMeta' | 'terminalSessions'> {
  return {
    terminalSessionMeta: new Map(metaEntries),
    terminalSessions: new Map(Object.entries(sockets)),
  } as Pick<AppState, 'terminalSessionMeta' | 'terminalSessions'>;
}

describe('terminal relay', () => {
  describe('listTerminalSessions', () => {
    it('[FR-TERMINAL-170] in all mode returns every session with project, worktree, and activity fields', () => {
      const state = makeState(
        [
          [
            's1',
            meta({ projectSlug: 'alpha', worktreeBranch: 'feature-x', activityState: 'waiting' }),
          ],
          ['s2', meta({ projectSlug: 'beta', scopeLabel: 'shell' })],
        ],
        { s1: new Set([openWs()]) },
      );

      const result = listTerminalSessions(state, {
        all: true,
        groupKey: null,
        scopeType: '',
        scopeLabel: '',
      });

      expect(result.map((r) => r.sessionId).sort()).toEqual(['s1', 's2']);
      const s1 = result.find((r) => r.sessionId === 's1')!;
      expect(s1.projectSlug).toBe('alpha');
      expect(s1.worktreeBranch).toBe('feature-x');
      expect(s1.activityState).toBe('waiting');
      expect(s1.status).toBe('active'); // one open browser
      const s2 = result.find((r) => r.sessionId === 's2')!;
      expect(s2.status).toBe('suspended'); // no browser attached
      expect(s2.activityState).toBe('idle');
    });

    it('[FR-TERMINAL-870] surfaces agentCwd, so a reloaded tab knows where the agent moved to', () => {
      const state = makeState([
        ['s1', meta({ agentCwd: '/wt/feature' })],
        ['s2', meta()],
      ]);

      const result = listTerminalSessions(state, {
        all: true,
        groupKey: null,
        scopeType: '',
        scopeLabel: '',
      });

      expect(result.find((r) => r.sessionId === 's1')!.agentCwd).toBe('/wt/feature');
      expect(result.find((r) => r.sessionId === 's2')!.agentCwd).toBeUndefined();
    });

    it('[FR-TERMINAL-740] surfaces needsAttention, defaulting to false when unset', () => {
      const state = makeState([
        ['s1', meta({ needsAttention: true })],
        ['s2', meta()],
      ]);

      const result = listTerminalSessions(state, {
        all: true,
        groupKey: null,
        scopeType: '',
        scopeLabel: '',
      });

      expect(result.find((r) => r.sessionId === 's1')!.needsAttention).toBe(true);
      expect(result.find((r) => r.sessionId === 's2')!.needsAttention).toBe(false);
    });

    it('[FR-TERMINAL-1290] surfaces the orchestrator role, defaulting to false when unset', () => {
      const state = makeState([
        ['s1', meta({ orchestrator: true })],
        ['s2', meta()],
      ]);

      const result = listTerminalSessions(state, {
        all: true,
        groupKey: null,
        scopeType: '',
        scopeLabel: '',
      });

      expect(result.find((r) => r.sessionId === 's1')!.orchestrator).toBe(true);
      expect(result.find((r) => r.sessionId === 's2')!.orchestrator).toBe(false);
    });

    it('[FR-TERMINAL-520] reports the dormant marker so the client can offer a restore', () => {
      const state = makeState([
        ['s1', meta({ dormant: true })],
        ['s2', meta()],
      ]);

      const result = listTerminalSessions(state, {
        all: true,
        groupKey: null,
        scopeType: '',
        scopeLabel: '',
      });

      expect(result.find((r) => r.sessionId === 's1')!.dormant).toBe(true);
      expect(result.find((r) => r.sessionId === 's2')!.dormant).toBe(false);
    });

    it('[FR-TERMINAL-840][FR-TERMINAL-850] surfaces activeSubagents and lastFailure, defaulting to 0 / undefined', () => {
      const state = makeState([
        [
          's1',
          meta({
            activeSubagents: 2,
            lastFailure: { type: 'rate_limit', message: 'try again later', at: 123 },
          }),
        ],
        ['s2', meta()],
      ]);

      const result = listTerminalSessions(state, {
        all: true,
        groupKey: null,
        scopeType: '',
        scopeLabel: '',
      });

      const s1 = result.find((r) => r.sessionId === 's1')!;
      expect(s1.activeSubagents).toBe(2);
      expect(s1.lastFailure).toEqual({ type: 'rate_limit', message: 'try again later', at: 123 });
      const s2 = result.find((r) => r.sessionId === 's2')!;
      expect(s2.activeSubagents).toBe(0);
      expect(s2.lastFailure).toBeUndefined();
    });

    it('[FR-TERMINAL-2080] surfaces attentionMessage and activityStateAt', () => {
      const state = makeState([
        [
          's1',
          meta({ needsAttention: true, attentionMessage: 'Allow Edit?', activityStateAt: 42 }),
        ],
      ]);

      const [item] = listTerminalSessions(state, {
        all: true,
        groupKey: null,
        scopeType: '',
        scopeLabel: '',
      });

      expect(item.attentionMessage).toBe('Allow Edit?');
      expect(item.activityStateAt).toBe(42);
    });

    it('[FR-TERMINAL-800] surfaces hookDriven, defaulting to false when unset', () => {
      const state = makeState([
        ['s1', meta({ hookDriven: true })],
        ['s2', meta()],
      ]);

      const result = listTerminalSessions(state, {
        all: true,
        groupKey: null,
        scopeType: '',
        scopeLabel: '',
      });

      expect(result.find((r) => r.sessionId === 's1')!.hookDriven).toBe(true);
      expect(result.find((r) => r.sessionId === 's2')!.hookDriven).toBe(false);
    });

    it('[FR-TERMINAL-170] non-all mode filters by groupKey', () => {
      const state = makeState([
        ['s1', meta({ groupKey: 'gk-a' })],
        ['s2', meta({ groupKey: 'gk-b' })],
      ]);

      const result = listTerminalSessions(state, {
        all: false,
        groupKey: 'gk-a',
        scopeType: '',
        scopeLabel: '',
      });

      expect(result.map((r) => r.sessionId)).toEqual(['s1']);
    });

    it('[FR-TERMINAL-170] non-all mode with no groupKey falls back to scopeType + scopeLabel', () => {
      const state = makeState([
        ['s1', meta({ groupKey: undefined, scopeType: 'project', scopeLabel: 'claude: web' })],
        ['s2', meta({ groupKey: undefined, scopeType: 'project', scopeLabel: 'claude: api' })],
        ['s3', meta({ groupKey: undefined, scopeType: 'dir', scopeLabel: 'claude: web' })],
      ]);

      const result = listTerminalSessions(state, {
        all: false,
        groupKey: null,
        scopeType: 'project',
        scopeLabel: 'claude: web',
      });

      expect(result.map((r) => r.sessionId)).toEqual(['s1']);
    });
  });

  it("[FR-TERMINAL-2190] should return Claude's session title and the last turn end", () => {
    const state = makeState([
      ['s1', meta({ sessionTitle: 'Fix the badge', lastTurnEnd: 'aborted' })],
    ]);

    const [item] = listTerminalSessions(state, {
      all: true,
      groupKey: null,
      scopeType: '',
      scopeLabel: '',
    });

    expect(item).toMatchObject({ sessionTitle: 'Fix the badge', lastTurnEnd: 'aborted' });
  });

  describe('listProjectActivity', () => {
    it('[FR-TERMINAL-2120] should leave shell-dock sessions out of the project snapshot', () => {
      const state = makeState([
        ['agent', meta({ activityState: 'done' })],
        ['shell', meta({ groupKey: 'shell:project:ws:alpha', activityState: 'done' })],
      ]);

      expect(listProjectActivity(state)).toEqual([
        { sessionId: 'agent', workspaceSlug: 'ws', projectSlug: 'alpha', state: 'done' },
      ]);
    });
  });
});
