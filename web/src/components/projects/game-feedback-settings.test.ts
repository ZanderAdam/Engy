// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameFeedbackSettings } from './game-feedback-settings';

interface Token {
  id: number;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

const mocks = vi.hoisted(() => ({ tokens: [] as Token[], revoke: vi.fn() }));

vi.mock('@/lib/trpc', () => ({
  trpc: {
    useUtils: () => ({ project: { listGameTokens: { invalidate: vi.fn() } } }),
    project: {
      listGameTokens: { useQuery: () => ({ data: mocks.tokens }) },
      revokeGameToken: { useMutation: () => ({ mutate: mocks.revoke }) },
    },
  },
}));

describe('GameFeedbackSettings', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    mocks.tokens = [];
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function render() {
    act(() => root.render(createElement(GameFeedbackSettings, { projectId: 1 })));
  }

  function click(label: string) {
    const button = [...document.querySelectorAll('button')].find((b) => b.textContent === label);
    if (!button) throw new Error(`No "${label}" button`);
    act(() => button.click());
  }

  it('[FR-FEEDBACK-260] should say that the publish command creates the token', () => {
    render();

    expect(container.textContent).toContain('godot-kit publish command creates one');
  });

  it('[FR-FEEDBACK-260] should list a token and revoke it after a confirm', () => {
    mocks.tokens = [{ id: 7, name: 'deck', createdAt: '2026-12-01', lastUsedAt: null }];
    render();
    expect(container.textContent).toContain('Last used never');

    click('Revoke');
    expect(mocks.revoke).not.toHaveBeenCalled();
    click('Revoke token');

    expect(mocks.revoke).toHaveBeenCalledWith({ id: 7 });
  });
});
