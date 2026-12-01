// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { trpc, getTrpcClientOptions } from '@/lib/trpc';
import { TerminalSessionLabel } from './terminal-session-label';
import { resolveTerminalLabel, resolveTerminalName, resolveTerminalStatus } from './terminal-label';
import type { TerminalTab } from './types';

function tab(overrides: Partial<TerminalTab> = {}): TerminalTab {
  return {
    sessionId: 'sess-1',
    status: 'connecting',
    scope: {
      scopeType: 'project',
      scopeLabel: 'claude: web',
      workingDir: '/repo/web',
      groupKey: 'project:ws:alpha',
      workspaceSlug: 'ws',
    },
    ...overrides,
  };
}

// The label reads the session's current branch over tRPC, so it needs the
// provider. Nothing is fetched during a static render, so the assertions see
// the scope's own branch.
function render(t: TerminalTab): string {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(
    createElement(
      trpc.Provider,
      {
        client: trpc.createClient(getTrpcClientOptions()),
        queryClient,
      } as ComponentProps<typeof trpc.Provider>,
      createElement(
        QueryClientProvider,
        { client: queryClient } as ComponentProps<typeof QueryClientProvider>,
        createElement(TerminalSessionLabel, { tab: t }),
      ),
    ),
  );
}

describe('resolveTerminalLabel', () => {
  const scope = {
    scopeType: 'project' as const,
    scopeLabel: 'claude: web',
    workingDir: '/repo',
    groupKey: 'g',
    workspaceSlug: 'ws',
  };

  it('[FR-TERMINAL-660] should rank rename, then session title, then agent title, then scope', () => {
    const renamed = { ...scope, renamedLabel: 'my rename' };
    expect(
      resolveTerminalLabel({ scope: renamed, sessionTitle: 'session', oscTitle: 'agent title' }),
    ).toBe('my rename');
    expect(resolveTerminalLabel({ scope, sessionTitle: 'session', oscTitle: 'agent title' })).toBe(
      'session',
    );
    expect(resolveTerminalLabel({ scope, oscTitle: 'agent title' })).toBe('agent title');
    expect(resolveTerminalLabel({ scope })).toBe('claude: web');
  });
});

describe('resolveTerminalStatus', () => {
  const scope = {
    scopeType: 'project' as const,
    scopeLabel: 'claude: web',
    workingDir: '/repo',
    groupKey: 'g',
    workspaceSlug: 'ws',
  };

  it('[FR-TERMINAL-2200] should show the agent title under the name', () => {
    expect(resolveTerminalStatus({ scope, oscTitle: 'working' })).toBe('working');
    expect(resolveTerminalName({ scope, oscTitle: 'working' })).toBe('claude: web');
  });

  it('[FR-TERMINAL-2200] should show the agent title under a different name', () => {
    expect(resolveTerminalStatus({ scope, sessionTitle: 'session', oscTitle: 'working' })).toBe(
      'working',
    );
  });

  it('[FR-TERMINAL-2200] should show nothing when the agent title is the name', () => {
    expect(
      resolveTerminalStatus({ scope, sessionTitle: 'working', oscTitle: 'working' }),
    ).toBeUndefined();
    expect(resolveTerminalStatus({ scope })).toBeUndefined();
  });
});

describe('TerminalSessionLabel', () => {
  it('[FR-TERMINAL-660] should render the manual rename as the main line over the agent title and scope label', () => {
    const html = render(
      tab({ oscTitle: 'agent title', scope: { ...tab().scope, renamedLabel: 'my rename' } }),
    );
    expect(html.indexOf('my rename')).toBeLessThan(html.indexOf('agent title'));
  });

  it('[FR-TERMINAL-2200] should render the scope as the name and the agent title under it', () => {
    const html = render(tab({ oscTitle: 'agent title' }));
    expect(html.indexOf('claude: web')).toBeLessThan(html.indexOf('agent title'));
  });

  it("[FR-TERMINAL-2200] should render Claude's session title as the name over the agent title", () => {
    const html = render(tab({ sessionTitle: 'Fix the badge', oscTitle: 'agent title' }));
    expect(html.indexOf('Fix the badge')).toBeLessThan(html.indexOf('agent title'));
    expect(html).not.toContain('claude: web');
  });

  it('[FR-TERMINAL-660] should render the scope label as the main line when neither rename nor title is set', () => {
    const html = render(tab());
    expect(html).toContain('claude: web');
  });

  it('[FR-TERMINAL-680] should leave scopeLabel intact on the tab when a rename is set', () => {
    const t = tab({ scope: { ...tab().scope, renamedLabel: 'my rename' } });
    expect(t.scope.scopeLabel).toBe('claude: web');
  });

  it('[FR-TERMINAL-670][FR-GIT-530] should show the recorded branch until git answers', () => {
    const html = render(tab({ scope: { ...tab().scope, worktreeBranch: 'aadamovic/m14-hooks' } }));
    expect(html).toContain('aadamovic/m14-hooks');
  });

  it('[FR-TERMINAL-670] should render no sub line when the branch is unset', () => {
    const html = render(tab());
    expect(html).not.toContain('font-mono');
  });

  it('[FR-TERMINAL-740] should render the attention indicator when needsAttention is set', () => {
    const html = render(tab({ needsAttention: true }));
    expect(html).toContain('Needs attention');
  });

  it('[FR-TERMINAL-740] should render no attention indicator when needsAttention is unset', () => {
    const html = render(tab());
    expect(html).not.toContain('Needs attention');
  });
});

describe('rename seed (resolveTerminalName)', () => {
  const scope = tab().scope;

  it('[FR-TERMINAL-970] should seed the rename input with the current manual rename', () => {
    expect(resolveTerminalName({ scope: { ...scope, renamedLabel: 'my rename' } })).toBe(
      'my rename',
    );
  });

  it("[FR-TERMINAL-970] should seed the rename input with Claude's session title, else the scope", () => {
    expect(resolveTerminalName({ scope, sessionTitle: 'Fix the badge' })).toBe('Fix the badge');
    expect(resolveTerminalName({ scope, oscTitle: 'agent title' })).toBe('claude: web');
  });
});
