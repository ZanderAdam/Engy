// @vitest-environment jsdom
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { MobileHeader } from './mobile-header';
import { MobileHeaderMenu } from './header/mobile-header-menu';

const list = vi.hoisted(() => ({
  mods: [{ id: 'a', label: 'Shanty packs' }],
  errors: [{ sourcePath: '/repo/mod.json', message: 'invalid JSON' }],
}));

vi.mock('@/components/mods/use-project-mods', () => ({ useProjectMods: () => list }));
vi.mock('@/components/ui/dropdown-menu', () => {
  const Plain = ({ children }: { children: ReactNode }) => createElement('div', null, children);
  return {
    DropdownMenu: Plain,
    DropdownMenuTrigger: Plain,
    DropdownMenuContent: Plain,
    DropdownMenuItem: Plain,
    DropdownMenuLabel: Plain,
    DropdownMenuSeparator: () => null,
  };
});
vi.mock('@/components/tabs/tab-context', () => ({
  useVirtualNavigate: () => ({ push: () => {} }),
  useVirtualPathname: () => '/w/ws/projects/game/docs',
  useVirtualSearchParams: () => new URLSearchParams(),
}));
vi.mock('./mobile-identity-bar', () => ({ MobileIdentityBar: () => null }));
vi.mock('./mobile-overlay-context', () => ({
  useMobileOverlay: () => ({ overlay: null }),
  useOptionalMobileOverlay: () => null,
}));
vi.mock('@/components/projects/worktree-dropdown', () => ({ WorktreeDropdown: () => null }));
vi.mock('./header/section-badge', () => ({ SectionBadge: () => null }));
vi.mock('@/lib/trpc', () => ({ trpc: { inbox: { counts: { useQuery: () => ({}) } } } }));
vi.mock('@/components/header-action-state', () => ({
  useHeaderActionState: () => ({ unansweredCount: 0 }),
  HeaderActionDialogs: () => null,
}));
vi.mock('@/components/tabs/use-go-to-chords', () => ({ useOpenInbox: () => () => {} }));
vi.mock('@/components/theme-menu-items', () => ({ ThemeMenuItems: () => null }));
vi.mock('@/components/questions/question-list', () => ({ QuestionList: () => null }));

describe('mobile mod entries', () => {
  it('[FR-MODS-110] should list mods and load errors in the section menu', () => {
    const html = renderToStaticMarkup(
      createElement(MobileHeader, {
        workspace: { id: 1, slug: 'ws', name: 'ws', repos: [] },
        project: { id: 2, slug: 'game', name: 'game' },
      }),
    );

    expect(html).toContain('Shanty packs');
    expect(html).toContain('/repo/mod.json');
  });

  it('[FR-MODS-110] should list mods in the header menu, which the terminal sheet leaves in reach', () => {
    const html = renderToStaticMarkup(
      createElement(MobileHeaderMenu, {
        project: { workspaceId: 1, projectId: 2, basePath: '/w/ws/projects/game' },
      }),
    );

    expect(html).toContain('Shanty packs');
  });
});
