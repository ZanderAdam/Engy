import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { AppState, TerminalSessionMeta } from '../trpc/context';
import { setupTestDb, type TestContext } from '../trpc/test-helpers';
import { handleSubagentStart, handleSubagentStop } from '../hooks/subagent';
import { eq } from 'drizzle-orm';
import { terminalSessions } from '../db/schema';
import { loadPersistedTerminalSessions, persistTerminalSession } from './terminal-session-store';

function meta(overrides: Partial<TerminalSessionMeta> = {}): TerminalSessionMeta {
  return {
    scopeType: 'project',
    scopeLabel: 'claude: web',
    workingDir: '/repo/web',
    cols: 80,
    rows: 24,
    ...overrides,
  };
}

describe('terminal-session-store', () => {
  let ctx: TestContext;
  let state: AppState;

  beforeEach(() => {
    ctx = setupTestDb();
    state = ctx.state;
  });

  afterEach(() => {
    ctx.cleanup();
  });

  describe('loadPersistedTerminalSessions', () => {
    const MASTER = 'a'.repeat(64);

    function storedCommand(sessionId: string): string | undefined {
      const row = ctx.db
        .select()
        .from(terminalSessions)
        .where(eq(terminalSessions.sessionId, sessionId))
        .get();
      return (row?.meta as TerminalSessionMeta | undefined)?.command;
    }

    it('[FR-TERMINAL-2000] should strip an inline master token prefix from a stored command and persist the cleaned command', () => {
      persistTerminalSession(
        't1',
        meta({ command: `ENGY_MCP_URL='http://h/mcp/t1' ENGY_MCP_TOKEN='${MASTER}' claude 'hi'` }),
      );
      state.terminalSessionMeta.clear();

      loadPersistedTerminalSessions(state);

      const expected = `ENGY_MCP_URL='http://h/mcp/t1' claude 'hi'`;
      expect(state.terminalSessionMeta.get('t1')?.command).toBe(expected);
      expect(storedCommand('t1')).toBe(expected);
    });

    it('[FR-TERMINAL-2000] should replace an inline Codex token header with the env-based header', () => {
      persistTerminalSession(
        't2',
        meta({
          command: `codex -c 'mcp_servers.Engy.url="http://h/mcp/t2"' -c 'mcp_servers.Engy.http_headers.x-engy-token="${MASTER}"'`,
        }),
      );
      state.terminalSessionMeta.clear();

      loadPersistedTerminalSessions(state);

      const command = state.terminalSessionMeta.get('t2')?.command;
      expect(command).not.toContain(MASTER);
      expect(command).toContain('env_http_headers={"x-engy-token"="ENGY_MCP_TOKEN"}');
      expect(storedCommand('t2')).toBe(command);
    });

    it('[FR-TERMINAL-2000] should leave a command without a token unchanged', () => {
      const command = `ENGY_MCP_URL='http://h/mcp/t3' claude 'hi'`;
      persistTerminalSession('t3', meta({ command }));
      state.terminalSessionMeta.clear();

      loadPersistedTerminalSessions(state);

      expect(state.terminalSessionMeta.get('t3')?.command).toBe(command);
    });

    it('[FR-TERMINAL-860] resets activeSubagents on reload so a stale persisted count cannot desync', () => {
      persistTerminalSession('w1', meta({ activeSubagents: 3 }));
      state.terminalSessionMeta.clear();

      loadPersistedTerminalSessions(state);

      expect(state.terminalSessionMeta.get('w1')?.activeSubagents).toBeUndefined();
    });

    it(
      '[FR-TERMINAL-860] a SubagentStop after reload does not floor a live count to 0, ' +
        'because the reload already reset it to 0',
      () => {
        persistTerminalSession('w1', meta({ activeSubagents: 2 }));
        state.terminalSessionMeta.clear();

        loadPersistedTerminalSessions(state);
        const reloadedMeta = state.terminalSessionMeta.get('w1')!;

        handleSubagentStop(
          { hook_event_name: 'SubagentStop', session_id: 'w1', agent_id: 'sub-1' },
          reloadedMeta,
          state,
          'w1',
        );

        expect(reloadedMeta.activeSubagents).toBe(0);

        handleSubagentStart(
          { hook_event_name: 'SubagentStart', session_id: 'w1', agent_id: 'sub-2' },
          reloadedMeta,
          state,
          'w1',
        );
        expect(reloadedMeta.activeSubagents).toBe(1);
      },
    );
  });
});
