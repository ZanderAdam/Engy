import { describe, expect, it } from 'vitest';
import { buildAdjMap, detectCycle, tasksThatWouldCreateCycle } from './task-dependency-graph';

describe('task dependency graph', () => {
  describe('detectCycle', () => {
    it('should find a cycle through a transitive blocker', () => {
      const adj = buildAdjMap([
        { taskId: 9, blockerTaskId: 4 },
        { taskId: 4, blockerTaskId: 2 },
      ]);
      expect(detectCycle(2, [9], adj)).toBe(true);
    });

    it('should report no cycle for an unrelated blocker', () => {
      const adj = buildAdjMap([{ taskId: 9, blockerTaskId: 4 }]);
      expect(detectCycle(4, [7], adj)).toBe(false);
    });
  });

  describe('tasksThatWouldCreateCycle', () => {
    const tasks = [
      { id: 4, blockedBy: [] },
      { id: 9, blockedBy: [4] },
      { id: 12, blockedBy: [9] },
      { id: 20, blockedBy: [] },
    ];

    it('should list the tasks blocked by the edited task, directly or not', () => {
      expect(tasksThatWouldCreateCycle(4, tasks)).toEqual(new Set([9, 12]));
    });

    it('should list nothing for a task that blocks no one', () => {
      expect(tasksThatWouldCreateCycle(20, tasks)).toEqual(new Set());
    });
  });
});
