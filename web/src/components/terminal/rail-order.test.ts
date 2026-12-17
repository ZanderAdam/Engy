import { describe, it, expect } from 'vitest';
import {
  parkedRailSections,
  railGroupViewKey,
  railItems,
  railOrder,
  splitParkedTabs,
  railSections,
} from './rail-order';
import type { TerminalRailGroup, TerminalTab } from './types';

const OPS: TerminalRailGroup = { id: 'ops', name: 'Ops' };

function orchestrator(sessionId: string, worktreeBranch?: string): TerminalTab {
  const base = tab(sessionId);
  return { ...base, orchestrator: true, scope: { ...base.scope, worktreeBranch } };
}

function tab(sessionId: string, railGroup?: TerminalRailGroup): TerminalTab {
  return {
    sessionId,
    status: 'active',
    railGroup,
    scope: {
      scopeType: 'project',
      scopeLabel: sessionId,
      workingDir: '/tmp',
      groupKey: 'project:ws:alpha',
      workspaceSlug: 'ws',
    },
  };
}

describe('terminal rail order', () => {
  describe('[FR-TERMINAL-1090] splitParkedTabs', () => {
    it('should move dormant tabs out of the live list and keep their rail group', () => {
      const parked = { ...tab('a', OPS), status: 'dormant' as const };
      const live = tab('b');

      expect(splitParkedTabs([parked, live])).toEqual({ liveTabs: [live], parkedTabs: [parked] });
    });
  });

  describe('[FR-TERMINAL-1090] parkedRailSections', () => {
    function inProject(sessionId: string, project: string, worktreeBranch?: string): TerminalTab {
      const base = tab(sessionId);
      return {
        ...base,
        status: 'dormant',
        scope: {
          ...base.scope,
          groupKey: `project:ws:${project}`,
          projectSlug: project,
          worktreeBranch,
        },
      };
    }

    it('should group parked tabs by project and worktree like the live list', () => {
      const tabs = [
        inProject('a1', 'alpha'),
        inProject('b1', 'beta'),
        inProject('a2', 'alpha', 'feature'),
      ];
      const live = railSections(tabs, true, true);

      const parked = parkedRailSections(tabs, true, true);

      expect(parked.map((s) => s.projectLabel)).toEqual(live.map((s) => s.projectLabel));
      expect(parked.map((s) => s.worktreeGroups)).toEqual(live.map((s) => s.worktreeGroups));
    });

    it('should give a parked rail group header a key apart from its live header', () => {
      const parked = { ...tab('a', OPS), status: 'dormant' as const };
      const [liveItem] = railItems([tab('b', OPS)]);
      const [parkedItem] = railItems([parked]);

      expect(liveItem.kind === 'group' && railGroupViewKey(liveItem)).toBe('ops');
      expect(parkedItem.kind === 'group' && railGroupViewKey(parkedItem)).toBe('parked:ops');
    });

    it('should give parked sections keys that differ from the live ones', () => {
      const tabs = [inProject('a1', 'alpha')];

      const liveKeys = railSections(tabs, true, true).map((s) => s.key);
      const parkedKeys = parkedRailSections(tabs, true, true).map((s) => s.key);

      expect(parkedKeys).toEqual(liveKeys.map((key) => `parked:${key}`));
    });
  });

  describe('railItems', () => {
    it('[FR-TERMINAL-1010] should gather group members at the first member, in dock order', () => {
      const items = railItems([tab('a'), tab('o1', OPS), tab('b'), tab('o2', OPS)]);

      expect(
        items.map((item) =>
          item.kind === 'group'
            ? `${item.group.name}:${item.tabs.map((t) => t.sessionId).join(',')}`
            : item.tab.sessionId,
        ),
      ).toEqual(['a', 'Ops:o1,o2', 'b']);
    });
  });

  describe('railOrder', () => {
    const sections = railSections(
      [tab('a'), tab('o1', OPS), tab('b'), tab('o2', OPS)],
      false,
      true,
    );

    it('[FR-TERMINAL-900] should number group members together, as the rail lists them', () => {
      expect(railOrder(sections, []).map((t) => t.sessionId)).toEqual(['a', 'o1', 'o2', 'b']);
    });

    it('[FR-TERMINAL-900] should leave out the members of a collapsed group', () => {
      expect(railOrder(sections, [OPS.id]).map((t) => t.sessionId)).toEqual(['a', 'b']);
    });
  });
  describe('orchestrator position', () => {
    const order = (tabs: TerminalTab[], commandCenter = false) =>
      railOrder(railSections(tabs, commandCenter, true), []).map((t) => t.sessionId);

    it('[FR-TERMINAL-1290] should list the orchestrator first, ahead of older terminals', () => {
      expect(order([tab('a'), tab('b'), orchestrator('orch')])).toEqual(['orch', 'a', 'b']);
    });

    it('[FR-TERMINAL-1290] should keep the orchestrator first when a user group comes before it', () => {
      expect(order([tab('o1', OPS), tab('o2', OPS), orchestrator('orch')])).toEqual([
        'orch',
        'o1',
        'o2',
      ]);
    });

    it('[FR-TERMINAL-1290] should take the orchestrator out of a user group', () => {
      const grouped = { ...orchestrator('orch'), railGroup: OPS };
      expect(order([tab('o1', OPS), grouped])).toEqual(['orch', 'o1']);
    });

    it('[FR-TERMINAL-1290] should move the orchestrator worktree group above the default branch', () => {
      expect(order([tab('a'), orchestrator('orch', 'feat/x'), tab('x')])).toEqual([
        'orch',
        'a',
        'x',
      ]);
    });

    it('[FR-TERMINAL-1290] should keep the orchestrator first in its Command Center project', () => {
      expect(order([tab('a'), orchestrator('orch')], true)).toEqual(['orch', 'a']);
    });
  });
});
