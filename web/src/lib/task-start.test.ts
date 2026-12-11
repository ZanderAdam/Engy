import { describe, it, expect } from 'vitest';
import { implementTaskLaunch, planTaskLaunch, type TaskStartContext } from './task-start';

const ctx: TaskStartContext = {
  taskId: 42,
  taskSlug: 'engy-T42',
  projectDir: '/docs/projects/initial',
  planFilePath: '',
  planSkill: '/engy:plan',
  implementSkill: '/engy:implement',
};

describe('task start', () => {
  describe('planTaskLaunch', () => {
    it('[FR-TASK-370] should run the plan skill on the host, bound to the task', () => {
      const launch = planTaskLaunch(ctx);
      expect(launch.prompt).toMatch(
        /^Use \/engy:plan to plan engy-T42, output plan to \/docs\/projects\/initial\/plans\/engy-T42-<short-slug>\.plan\.md/,
      );
      expect(launch).toMatchObject({ scopeLabel: 'plan: T42', containerMode: 'host', taskId: 42 });
      expect(launch.implementing).toBeUndefined();
    });

    it('should point a replan at the existing plan file', () => {
      const launch = planTaskLaunch({ ...ctx, planFilePath: 'plans/engy-T42-x.plan.md' }, true);
      expect(launch.prompt).toBe(
        'Use /engy:plan to replan engy-T42, existing plan at /docs/projects/initial/plans/engy-T42-x.plan.md. Replan based on the updated task description.',
      );
      expect(launch.scopeLabel).toBe('replan: T42');
    });
  });

  describe('implementTaskLaunch', () => {
    it('[FR-TASK-370] should run the implement skill as an implementing launch', () => {
      const launch = implementTaskLaunch(ctx, { needsPlan: false, containerEnabled: false });
      expect(launch).toEqual({
        prompt: 'Use /engy:implement for engy-T42',
        scopeLabel: 'impl: T42',
        containerMode: undefined,
        taskId: 42,
        implementing: true,
      });
    });

    it('should name the plan file when the task needs one and has it', () => {
      const launch = implementTaskLaunch(
        { ...ctx, planFilePath: 'plans/engy-T42-x.plan.md' },
        { needsPlan: true, containerEnabled: false },
      );
      expect(launch.prompt).toBe(
        'Use /engy:implement for engy-T42, plan at /docs/projects/initial/plans/engy-T42-x.plan.md',
      );
    });

    it('should run in the container when the workspace enables containers', () => {
      const launch = implementTaskLaunch(ctx, { needsPlan: false, containerEnabled: true });
      expect(launch.containerMode).toBe('container');
    });
  });
});
