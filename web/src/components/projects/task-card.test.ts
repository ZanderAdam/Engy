// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Task } from './types';
import type { SessionPr } from '@/server/tasks/session-prs';

const query = { useQuery: () => ({ data: undefined }) };
let prsByTask: Record<number, SessionPr[]> | undefined;
const mutation = { useMutation: () => ({ mutate: vi.fn(), isPending: false }) };

vi.mock('@/lib/trpc', () => ({
  trpc: {
    useUtils: () => ({}),
    taskGroup: { list: query },
    question: { unansweredByTask: query },
    task: { update: mutation, prsByTask: { useQuery: () => ({ data: prsByTask }) } },
  },
}));
vi.mock('@/components/tabs/tab-context', () => ({
  useVirtualParams: () => ({ workspace: 'ws', project: 'proj' }),
  useTabId: () => 'tab',
}));
vi.mock('@/hooks/use-task-terminals', () => ({
  useTaskTerminals: () => new Map([[1, [{ sessionId: 's1', scopeLabel: 'impl: T-1' }]]]),
}));
vi.mock('@/hooks/use-terminal-activity', () => ({ useTerminalActivity: () => 'idle' }));
vi.mock('@/hooks/use-execution-status', () => ({
  useExecutionStatus: () => ({ status: null, isActive: false, start: vi.fn(), stop: vi.fn() }),
}));
vi.mock('@/hooks/use-task-has-plan', () => ({
  useTaskHasPlan: () => ({ hasPlan: false, taskSlug: 'ws-T1', planFilePath: null }),
}));
vi.mock('@/hooks/use-quick-action', () => ({
  useQuickAction: () => ({ disabled: false, launch: vi.fn(), projectSlug: 'proj' }),
}));
vi.mock('@/components/terminal/use-send-to-terminal', () => ({
  useSendToTerminal: () => ({ focusTerminal: vi.fn() }),
}));

const { TaskCard } = await import('./task-card');

const task: Task = {
  id: 1,
  projectId: 1,
  milestoneRef: null,
  taskGroupId: null,
  title: 'Do it',
  description: null,
  status: 'todo',
  type: 'ai',
  importance: null,
  urgency: null,
  subStatus: null,
  needsPlan: false,
  specId: null,
  createdAt: '',
  updatedAt: '',
};

function renderCard() {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(
    createElement(TaskCard, {
      task,
      showCheckbox: true,
      dragHandleProps: {},
    }),
  );
  return host;
}

function pr(number: number): SessionPr {
  return {
    repoFullName: 'acme/app',
    number,
    url: `https://github.com/acme/app/pull/${number}`,
    title: `PR ${number}`,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('TaskCard', () => {
  beforeEach(() => {
    prsByTask = undefined;
  });

  it('[FR-TASK-350] should give every control on the card an accessible name', () => {
    const controls = [...renderCard().querySelectorAll('button, [role="button"]')];
    const unnamed = controls.filter(
      (el) => !el.getAttribute('aria-label') && !el.textContent?.trim(),
    );

    expect(controls.length).toBeGreaterThan(5);
    expect(unnamed.map((el) => el.outerHTML)).toEqual([]);
  });

  it('[FR-TASK-350] should name each icon action by what it does', () => {
    const labels = [...renderCard().querySelectorAll('[aria-label]')].map((el) =>
      el.getAttribute('aria-label'),
    );

    expect(labels).toEqual(
      expect.arrayContaining([
        'Drag to move',
        'Mark task done',
        'Copy ws-T1',
        'Start Implementing',
        'More task actions',
        'AI task, switch to Human',
        'Open terminal: impl: T-1',
        'Status: Todo, change status',
      ]),
    );
  });

  describe('[FR-TASK-410] PR control', () => {
    it('should link a single PR to GitHub by its number', () => {
      prsByTask = { [task.id]: [pr(12)] };

      const link = renderCard().querySelector('a[href="https://github.com/acme/app/pull/12"]');

      expect(link?.textContent).toBe('#12');
      expect(link?.getAttribute('target')).toBe('_blank');
      expect(link?.getAttribute('aria-label')).toBe('Open pull request acme/app#12 PR 12');
    });

    it('should not open the task when the PR link is clicked', () => {
      prsByTask = { [task.id]: [pr(12)] };
      const onClick = vi.fn();
      const host = document.createElement('div');
      document.body.append(host);
      const root = createRoot(host);
      act(() => root.render(createElement(TaskCard, { task, onClick })));
      const link = host.querySelector<HTMLAnchorElement>('a[href$="/pull/12"]')!;
      link.addEventListener('click', (e) => e.preventDefault());

      act(() => link.click());

      expect(onClick).not.toHaveBeenCalled();
      act(() => root.unmount());
      host.remove();
    });

    it('should show the count when the task has several PRs', () => {
      prsByTask = { [task.id]: [pr(12), pr(13)] };

      const button = renderCard().querySelector(
        '[aria-label="Open pull request (2 pull requests)"]',
      );

      expect(button?.textContent).toBe('2');
    });

    it('should show no PR control without PRs', () => {
      expect(renderCard().querySelector('[aria-label^="Open pull request"]')).toBeNull();
    });
  });
});
