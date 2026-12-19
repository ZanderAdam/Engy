import { describe, it, expect } from 'vitest';
import type { TaskExecutionSession, TaskTerminalSession } from '@/server/tasks/sessions';
import type { SessionPr } from '@/server/tasks/session-prs';
import { taskPrs, taskSessionAction, taskSessionTitle } from './task-sessions-model';

function pr(number: number, overrides: Partial<SessionPr> = {}): SessionPr {
  return {
    repoFullName: 'acme/app',
    number,
    url: `https://github.com/acme/app/pull/${number}`,
    title: null,
    createdAt: `2026-01-0${number}T00:00:00.000Z`,
    ...overrides,
  };
}

function terminal(overrides: Partial<TaskTerminalSession> = {}): TaskTerminalSession {
  return {
    kind: 'terminal',
    key: 'k',
    state: 'live',
    terminalSessionId: 'k',
    label: 'impl: task',
    agentType: 'claude',
    workingDir: '/repo',
    groupKey: 'ws:proj',
    workspaceSlug: 'ws',
    projectSlug: 'proj',
    worktreeBranch: null,
    containerMode: null,
    lastActiveAt: '2026-01-01T00:00:00.000Z',
    prs: [],
    ...overrides,
  };
}

const execution: TaskExecutionSession = {
  kind: 'execution',
  key: 'e',
  status: 'completed',
  executionMode: 'group',
  branch: null,
  worktreePath: null,
  lastActiveAt: '2026-01-01T00:00:00.000Z',
  prs: [],
};

describe('task sessions model', () => {
  describe('taskSessionAction', () => {
    it('[FR-TASK-340] should open a live or parked terminal', () => {
      expect(taskSessionAction(terminal({ state: 'live' }))).toBe('open');
      expect(taskSessionAction(terminal({ state: 'parked' }))).toBe('open');
    });

    it('[FR-TASK-340] should resume an ended Claude terminal', () => {
      expect(taskSessionAction(terminal({ state: 'ended', terminalSessionId: null }))).toBe(
        'resume',
      );
    });

    it('[FR-TASK-340] should offer no action for a session with no workspace', () => {
      expect(taskSessionAction(terminal({ state: 'ended', workspaceSlug: null }))).toBeNull();
    });

    it('[FR-TASK-340] should offer no action for an ended Codex terminal or an execution', () => {
      expect(taskSessionAction(terminal({ state: 'ended', agentType: 'codex' }))).toBeNull();
      expect(taskSessionAction(execution)).toBeNull();
    });
  });

  describe('taskSessionTitle', () => {
    it('should name a background run by its mode', () => {
      expect(taskSessionTitle(execution)).toBe('Background group run');
    });
  });

  describe('taskPrs', () => {
    it('[FR-TASK-400] should list every session PR once, oldest first', () => {
      const sessions = [
        terminal({ key: 'a', prs: [pr(3), pr(1, { createdAt: '2026-01-05T00:00:00.000Z' })] }),
        { ...execution, prs: [pr(1)] },
      ];

      expect(taskPrs(sessions).map((p) => `${p.number} ${p.createdAt}`)).toEqual([
        '1 2026-01-01T00:00:00.000Z',
        '3 2026-01-03T00:00:00.000Z',
      ]);
    });
  });
});
