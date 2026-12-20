import { describe, it, expect } from 'vitest';
import { projectGroupKey } from '@/components/terminal/group-key';
import { buildCustomActionScope } from './custom-action-scope';

describe('custom action scope', () => {
  describe('buildCustomActionScope', () => {
    const action = { label: 'Run game', command: 'godot --path .', repo: '/repos/game' };
    const base = {
      workspaceSlug: 'games',
      projectSlug: 'jam',
      projectId: 7,
      worktreeRepoMap: new Map<string, string>(),
    };

    it('[FR-PROJECT-220] should open a plain run-once terminal in the action repo', () => {
      const scope = buildCustomActionScope(action, base);

      expect(scope).toEqual({
        scopeType: 'project',
        scopeLabel: 'action: Run game',
        renamedLabel: 'action: Run game',
        workingDir: '/repos/game',
        command: 'godot --path .',
        runOnce: true,
        groupKey: 'project:games:jam',
        workspaceSlug: 'games',
        projectId: 7,
        projectSlug: 'jam',
        worktreeBranch: undefined,
      });
      expect(scope.agentType).toBeUndefined();
    });

    it('[FR-PROJECT-220] should run in the worktree of the action repo when one is selected', () => {
      const scope = buildCustomActionScope(action, {
        ...base,
        worktreeBranch: 'feat',
        worktreeRepoMap: new Map([['/repos/game', '/repos/game/.claude/worktrees/feat']]),
      });

      expect(scope.workingDir).toBe('/repos/game/.claude/worktrees/feat');
      expect(scope.groupKey).toBe(projectGroupKey('games', 'jam', 'feat'));
      expect(scope.worktreeBranch).toBe('feat');
    });
  });
});
