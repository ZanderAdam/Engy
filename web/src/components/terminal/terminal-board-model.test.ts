import { describe, expect, it } from 'vitest';
import type { SessionListItem } from './session-to-tab';
import {
  buildBoardRows,
  cardDetails,
  projectColor,
  terminalStatusOf,
  type BoardProject,
} from './terminal-board-model';

function session(overrides: Partial<SessionListItem> = {}): SessionListItem {
  return {
    sessionId: 's1',
    scopeType: 'project',
    scopeLabel: 'project: initial',
    workingDir: '/repo',
    workspaceSlug: 'engy',
    projectSlug: 'initial',
    activityState: 'idle',
    status: 'active',
    browserCount: 1,
    ...overrides,
  };
}

function project(overrides: Partial<BoardProject> = {}): BoardProject {
  return {
    workspaceSlug: 'engy',
    workspaceName: 'Engy',
    projectSlug: 'initial',
    projectName: 'initial',
    isDefault: false,
    archived: false,
    ...overrides,
  };
}

describe('terminal board model', () => {
  describe('terminalStatusOf', () => {
    it.each([
      ['waiting', 'needs'],
      ['active', 'running'],
      ['done', 'done'],
      ['idle', 'idle'],
    ] as const)('[FR-TERMINAL-2040] should give a %s session the %s status', (state, status) => {
      expect(terminalStatusOf(session({ activityState: state }))).toBe(status);
    });

    it('[FR-TERMINAL-2040] should give a session that needs attention the needs status', () => {
      expect(terminalStatusOf(session({ activityState: 'active', needsAttention: true }))).toBe(
        'needs',
      );
    });

    it('[FR-TERMINAL-2040] should give a failed session the error status whatever its activity', () => {
      const lastFailure = { type: 'rate_limit', message: '', at: 1 };
      expect(terminalStatusOf(session({ activityState: 'active', lastFailure }))).toBe('error');
      expect(terminalStatusOf(session({ activityState: 'done', lastFailure }))).toBe('error');
    });

    it('[FR-TERMINAL-2040] should give a session whose last turn ended with an error the error status', () => {
      expect(terminalStatusOf(session({ activityState: 'done', lastTurnEnd: 'error' }))).toBe(
        'error',
      );
    });
  });

  describe('buildBoardRows', () => {
    it('[FR-TERMINAL-2040] should give every listed project a row, sessions or not', () => {
      const rows = buildBoardRows(
        [
          project(),
          project({
            workspaceSlug: 'carry',
            workspaceName: 'carry',
            projectSlug: 'mono',
            projectName: 'monorepo',
          }),
        ],
        [],
      );

      expect(rows.map((r) => [r.label, r.sessions.length])).toEqual([
        ['Engy / initial', 0],
        ['carry / monorepo', 0],
      ]);
    });

    it('[FR-TERMINAL-2040] should name a default project by its workspace', () => {
      const [row] = buildBoardRows([project({ isDefault: true, projectName: 'Default' })], []);
      expect(row.label).toBe('Engy');
    });

    it('[FR-TERMINAL-2040] should place sessions of every workspace in their own project row', () => {
      const rows = buildBoardRows(
        [project(), project({ workspaceSlug: 'other', workspaceName: 'Other' })],
        [
          session({ sessionId: 'a', activityState: 'active' }),
          session({ sessionId: 'b', activityState: 'waiting' }),
          session({ sessionId: 'c', workspaceSlug: 'other' }),
        ],
      );

      expect(rows[0].sessions.map((s) => s.sessionId)).toEqual(['a', 'b']);
      expect(rows[0].needsCount).toBe(1);
      expect(rows[1].sessions.map((s) => s.sessionId)).toEqual(['c']);
    });

    it('[FR-TERMINAL-2040] should list a row in terminal order, whatever the status', () => {
      const [row] = buildBoardRows(
        [project()],
        [
          session({ sessionId: 'a', activityState: 'waiting' }),
          session({ sessionId: 'b', activityState: 'done' }),
          session({ sessionId: 'c', activityState: 'active' }),
          session({ sessionId: 'unnumbered' }),
        ],
        ['c', 'a', 'b'],
      );
      expect(row.sessions.map((s) => s.sessionId)).toEqual(['c', 'a', 'b', 'unnumbered']);
    });

    it('[FR-TERMINAL-2040] should leave out parked sessions and sessions without a project', () => {
      const [row] = buildBoardRows(
        [project()],
        [
          session({ sessionId: 'parked', dormant: true }),
          session({ sessionId: 'workspace-only', projectSlug: undefined }),
        ],
      );
      expect(row.sessions).toHaveLength(0);
    });

    it('[FR-TERMINAL-2040] should hide an archived project without live sessions', () => {
      const rows = buildBoardRows([project({ archived: true })], []);
      expect(rows).toEqual([]);
    });

    it('[FR-TERMINAL-2040] should keep an archived project that still has a live session', () => {
      const rows = buildBoardRows([project({ archived: true })], [session()]);
      expect(rows).toHaveLength(1);
    });

    it('[FR-TERMINAL-2040] should add a row for a session whose project is not listed', () => {
      const rows = buildBoardRows([], [session({ workspaceSlug: 'ws', projectSlug: 'gone' })]);
      expect(rows.map((r) => r.label)).toEqual(['ws / gone']);
    });
  });

  describe('projectColor', () => {
    it('[FR-TERMINAL-2050] should give a project the same color every time', () => {
      expect(projectColor('engy/initial')).toBe(projectColor('engy/initial'));
    });
  });

  describe('cardDetails', () => {
    const at = new Date(2026, 10, 29, 9, 5).getTime();

    it('[FR-TERMINAL-2050] should show the prompt text for a session that needs you', () => {
      const details = cardDetails(
        session({
          activityState: 'waiting',
          attentionMessage: 'Allow Bash(rm -rf dist)?',
          activityStateAt: at,
        }),
        'needs',
      );
      expect(details).toEqual({ at, context: 'Allow Bash(rm -rf dist)?' });
    });

    it('[FR-TERMINAL-2050] should show the failure message and the failure time for an error', () => {
      const details = cardDetails(
        session({ lastFailure: { type: 'rate_limit', message: 'Tests failing', at } }),
        'error',
      );
      expect(details).toEqual({ at, context: 'Tests failing' });
    });

    it('[FR-TERMINAL-2050] should fall back to the failure type when there is no message', () => {
      const details = cardDetails(
        session({ lastFailure: { type: 'rate_limit', message: '', at } }),
        'error',
      );
      expect(details.context).toBe('rate_limit');
    });

    it('[FR-TERMINAL-2050] should show no time before the first state change', () => {
      expect(cardDetails(session(), 'idle').at).toBeNull();
    });

    it('[FR-TERMINAL-2210] should say a turn error for the error status', () => {
      const details = cardDetails(session({ lastTurnEnd: 'error', activityStateAt: at }), 'error');
      expect(details).toEqual({ at, context: 'Turn ended with an error' });
    });

    it('[FR-TERMINAL-2210] should say why the last turn ended when it was not an answer', () => {
      expect(cardDetails(session({ lastTurnEnd: 'aborted' }), 'idle').context).toBe('Interrupted');
      expect(cardDetails(session({ lastTurnEnd: 'refusal' }), 'done').context).toBe('Refused');
      expect(cardDetails(session({ lastTurnEnd: 'answer' }), 'done').context).toBeNull();
    });
  });
});
