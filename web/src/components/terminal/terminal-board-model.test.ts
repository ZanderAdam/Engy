import { describe, expect, it } from 'vitest';
import type { SessionListItem } from './session-to-tab';
import {
  buildBoardRows,
  cardDetails,
  COLUMN_HOLD_MS,
  countByColumn,
  holdColumns,
  isColumnCollapsed,
  msUntilNextColumnChange,
  projectColor,
  shownColumn,
  TERMINAL_COLUMNS,
  terminalColumnOf,
  type BoardProject,
  type ColumnHolds,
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
  describe('terminalColumnOf', () => {
    it.each([
      ['waiting', 'needs'],
      ['active', 'running'],
      ['done', 'done'],
      ['idle', 'done'],
    ] as const)('[FR-TERMINAL-2040] should put a %s session in the %s column', (state, column) => {
      expect(terminalColumnOf(session({ activityState: state }))).toBe(column);
    });

    it('[FR-TERMINAL-2040] should put a session that needs attention in needs you', () => {
      expect(terminalColumnOf(session({ activityState: 'active', needsAttention: true }))).toBe(
        'needs',
      );
    });

    it('[FR-TERMINAL-2040] should put a failed session in error whatever its activity', () => {
      const lastFailure = { type: 'rate_limit', message: '', at: 1 };
      expect(terminalColumnOf(session({ activityState: 'active', lastFailure }))).toBe('error');
      expect(terminalColumnOf(session({ activityState: 'done', lastFailure }))).toBe('error');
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

      expect(rows.map((r) => [r.label, r.sessionCount])).toEqual([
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

      expect(rows[0].cells.running.map((s) => s.sessionId)).toEqual(['a']);
      expect(rows[0].cells.needs.map((s) => s.sessionId)).toEqual(['b']);
      expect(rows[0].sessionCount).toBe(2);
      expect(rows[1].cells.done.map((s) => s.sessionId)).toEqual(['c']);
    });

    it('[FR-TERMINAL-2040] should leave out parked sessions and sessions without a project', () => {
      const [row] = buildBoardRows(
        [project()],
        [
          session({ sessionId: 'parked', dormant: true }),
          session({ sessionId: 'workspace-only', projectSlug: undefined }),
        ],
      );
      expect(row.sessionCount).toBe(0);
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

    it('[FR-TERMINAL-2070] should place sessions by the column function it is given', () => {
      const [row] = buildBoardRows(
        [project()],
        [session({ activityState: 'active' })],
        () => 'error',
      );
      expect(row.cells.error).toHaveLength(1);
    });
  });

  describe('countByColumn', () => {
    it('[FR-TERMINAL-2040] should count sessions per column over all rows', () => {
      const rows = buildBoardRows(
        [project(), project({ projectSlug: 'b' })],
        [
          session({ sessionId: 'a', activityState: 'waiting' }),
          session({ sessionId: 'b', projectSlug: 'b', activityState: 'waiting' }),
          session({ sessionId: 'c', activityState: 'done' }),
        ],
      );
      expect(countByColumn(rows)).toEqual({ needs: 2, running: 0, error: 0, done: 1 });
    });
  });

  describe('isColumnCollapsed', () => {
    const counts = { needs: 0, running: 2, error: 0, done: 1 };

    it('[FR-TERMINAL-2100] should collapse an empty column while another column has sessions', () => {
      expect(isColumnCollapsed(counts, 'needs', {})).toBe(true);
      expect(isColumnCollapsed(counts, 'running', {})).toBe(false);
    });

    it('[FR-TERMINAL-2100] should keep every column open when the board has no sessions', () => {
      const empty = { needs: 0, running: 0, error: 0, done: 0 };
      expect(TERMINAL_COLUMNS.some((c) => isColumnCollapsed(empty, c, {}))).toBe(false);
    });

    it('[FR-TERMINAL-2100] should follow the user toggle over the default', () => {
      expect(isColumnCollapsed(counts, 'needs', { needs: false })).toBe(false);
      expect(isColumnCollapsed(counts, 'running', { running: true })).toBe(true);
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
        'lobby sync',
      );
      expect(details).toEqual({ time: '09h05', context: 'Allow Bash(rm -rf dist)?' });
    });

    it('[FR-TERMINAL-2050] should show the failure message and time for an error', () => {
      const details = cardDetails(
        session({ lastFailure: { type: 'rate_limit', message: 'Tests failing', at } }),
        'error',
        'skeleton AI',
      );
      expect(details).toEqual({ time: '09h05', context: 'Tests failing' });
    });

    it('[FR-TERMINAL-2050] should fall back to the failure type when there is no message', () => {
      const details = cardDetails(
        session({ lastFailure: { type: 'rate_limit', message: '', at } }),
        'error',
        'x',
      );
      expect(details.context).toBe('rate_limit');
    });

    it('[FR-TERMINAL-2050] should show the last title unless it is already the label', () => {
      const s = session({ lastTitle: 'Done. 1 commit', activityStateAt: at });
      expect(cardDetails(s, 'done', 'worktree cleanup').context).toBe('Done. 1 commit');
      expect(cardDetails(s, 'done', 'Done. 1 commit').context).toBeNull();
    });

    it('[FR-TERMINAL-2050] should show no time before the first state change', () => {
      expect(cardDetails(session(), 'done', 'x').time).toBeNull();
    });
  });

  describe('column hold', () => {
    const at = (state: SessionListItem['activityState'], id = 's1') =>
      session({ sessionId: id, activityState: state });

    function advance(holds: ColumnHolds, sessions: SessionListItem[], now: number) {
      return holdColumns(holds, sessions, now);
    }

    it('[FR-TERMINAL-2070] should show a new session in its column at once', () => {
      const holds = advance({}, [at('active')], 0);
      expect(shownColumn(holds.s1, at('active'))).toBe('running');
    });

    it('[FR-TERMINAL-2070] should keep the old column until the new one holds for the hold time', () => {
      let holds = advance({}, [at('active')], 0);
      holds = advance(holds, [at('done')], 1_000);
      expect(shownColumn(holds.s1, at('done'))).toBe('running');

      holds = advance(holds, [at('done')], 1_000 + COLUMN_HOLD_MS - 1);
      expect(shownColumn(holds.s1, at('done'))).toBe('running');

      holds = advance(holds, [at('done')], 1_000 + COLUMN_HOLD_MS);
      expect(shownColumn(holds.s1, at('done'))).toBe('done');
    });

    it('[FR-TERMINAL-2070] should not move a card whose column flips back inside the hold time', () => {
      let holds = advance({}, [at('active')], 0);
      holds = advance(holds, [at('done')], 1_000);
      holds = advance(holds, [at('active')], 2_000);
      holds = advance(holds, [at('active')], 2_000 + COLUMN_HOLD_MS);
      expect(shownColumn(holds.s1, at('active'))).toBe('running');
      expect(msUntilNextColumnChange(holds, 2_000 + COLUMN_HOLD_MS)).toBeNull();
    });

    it('[FR-TERMINAL-2070] should restart the hold when the pending column changes', () => {
      let holds = advance({}, [at('active')], 0);
      holds = advance(holds, [at('done')], 1_000);
      holds = advance(holds, [at('waiting')], 3_000);
      holds = advance(holds, [at('waiting')], 1_000 + COLUMN_HOLD_MS);
      expect(shownColumn(holds.s1, at('waiting'))).toBe('running');

      holds = advance(holds, [at('waiting')], 3_000 + COLUMN_HOLD_MS);
      expect(shownColumn(holds.s1, at('waiting'))).toBe('needs');
    });

    it('[FR-TERMINAL-2070] should not count a move inside one column as a change', () => {
      let holds = advance({}, [at('done')], 0);
      const before = holds;
      holds = advance(holds, [at('idle')], 1_000);
      expect(holds).toBe(before);
    });

    it('[FR-TERMINAL-2070] should drop the hold of a removed session', () => {
      const holds = advance({}, [at('active', 'a'), at('active', 'b')], 0);
      expect(Object.keys(advance(holds, [at('active', 'a')], 1))).toEqual(['a']);
    });

    it('[FR-TERMINAL-2070] should return the time left on the soonest pending move', () => {
      let holds = advance({}, [at('active', 'a'), at('active', 'b')], 0);
      holds = advance(holds, [at('done', 'a'), at('active', 'b')], 1_000);
      holds = advance(holds, [at('done', 'a'), at('done', 'b')], 2_000);
      expect(msUntilNextColumnChange(holds, 3_000)).toBe(COLUMN_HOLD_MS - 2_000);
    });
  });
});
