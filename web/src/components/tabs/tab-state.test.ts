import { describe, it, expect, vi, afterEach } from 'vitest';
import { setModTitles } from '@/components/mods/mod-titles';
import {
  closeOtherTabs,
  closeTabsToRight,
  collapseToFreshTab,
  computeInitialTabs,
  dedupeProjectTabs,
  deriveDefaultTitle,
  deriveDocumentTitle,
  findReusableProjectTab,
  loadPersisted,
  navigateOrReuseTab,
  normalizeVirtualPath,
  projectTabKey,
  redirectTab,
  TERMINALS_PATH,
  TERMINALS_TAB_ID,
  withTerminalsTab,
  type Tab,
  parseVirtualPath,
  deriveTabTitle,
} from './tab-state';

function tab(partial: Partial<Tab> & { virtualPath: string }): Tab {
  return {
    id: partial.id ?? partial.virtualPath,
    virtualPath: partial.virtualPath,
    title: partial.title ?? partial.virtualPath,
    lastActiveAt: partial.lastActiveAt ?? 0,
  };
}

describe('tab-state dedup', () => {
  describe('projectTabKey', () => {
    it('should key project routes by workspace, project, and worktree', () => {
      expect(projectTabKey('/w/eng/projects/initial/code?wt=feature')).toBe('eng/initial@feature');
    });

    it('should ignore the section so different sections share a key', () => {
      const code = projectTabKey('/w/eng/projects/initial/code?wt=feature');
      const docs = projectTabKey('/w/eng/projects/initial/docs?wt=feature');
      expect(code).toBe(docs);
    });

    it('should treat absent worktree (default branch) as a distinct key from a named worktree', () => {
      const def = projectTabKey('/w/eng/projects/initial/code');
      const wt = projectTabKey('/w/eng/projects/initial/code?wt=feature');
      expect(def).toBe('eng/initial@');
      expect(def).not.toBe(wt);
    });

    it('should treat an empty wt param the same as an absent one (both default branch)', () => {
      expect(projectTabKey('/w/eng/projects/initial/code?wt=')).toBe(
        projectTabKey('/w/eng/projects/initial/code'),
      );
    });

    it('should return null for non-project paths', () => {
      expect(projectTabKey('/')).toBeNull();
      expect(projectTabKey('/open?path=/tmp/foo')).toBeNull();
      expect(projectTabKey('/w/eng/settings')).toBeNull();
    });
  });

  describe('findReusableProjectTab', () => {
    const tabs = [
      tab({ id: 'home', virtualPath: '/' }),
      tab({ id: 'a', virtualPath: '/w/eng/projects/initial/docs?wt=feature' }),
    ];

    it('should find a tab on the same project+worktree regardless of section', () => {
      const found = findReusableProjectTab(tabs, '/w/eng/projects/initial/code?wt=feature');
      expect(found?.id).toBe('a');
    });

    it('should not match a different worktree of the same project', () => {
      expect(findReusableProjectTab(tabs, '/w/eng/projects/initial/code')).toBeUndefined();
    });

    it('should never reuse for non-project paths', () => {
      expect(findReusableProjectTab(tabs, '/')).toBeUndefined();
    });
  });

  describe('dedupeProjectTabs', () => {
    it('should collapse same project+worktree tabs, keeping the most recently active', () => {
      const result = dedupeProjectTabs([
        tab({ id: 'old', virtualPath: '/w/eng/projects/initial/code?wt=feature', lastActiveAt: 1 }),
        tab({ id: 'new', virtualPath: '/w/eng/projects/initial/docs?wt=feature', lastActiveAt: 5 }),
      ]);
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('new');
    });

    it('should preserve order and keep distinct project+worktree combos', () => {
      const result = dedupeProjectTabs([
        tab({ id: 'home', virtualPath: '/' }),
        tab({ id: 'a', virtualPath: '/w/eng/projects/initial/code?wt=feature' }),
        tab({ id: 'b', virtualPath: '/w/eng/projects/initial/code' }),
      ]);
      expect(result.map((t) => t.id)).toEqual(['home', 'a', 'b']);
    });

    it('should never collapse non-project tabs even when identical', () => {
      const result = dedupeProjectTabs([
        tab({ id: 'h1', virtualPath: '/' }),
        tab({ id: 'h2', virtualPath: '/' }),
      ]);
      expect(result).toHaveLength(2);
    });

    it('should keep the most-recently-active duplicate at the first occurrence position', () => {
      const result = dedupeProjectTabs([
        tab({ id: 'old', virtualPath: '/w/eng/projects/initial/code', lastActiveAt: 1 }),
        tab({ id: 'home', virtualPath: '/' }),
        tab({ id: 'new', virtualPath: '/w/eng/projects/initial/docs', lastActiveAt: 9 }),
      ]);
      expect(result.map((t) => t.id)).toEqual(['new', 'home']);
    });
  });

  describe('navigateOrReuseTab', () => {
    const PATH = '/w/eng/projects/initial/code?wt=feature';

    it('should focus an existing tab on the same project+worktree instead of navigating in place', () => {
      const state = {
        tabs: [
          tab({ id: 'home', virtualPath: '/' }),
          tab({ id: 'proj', virtualPath: '/w/eng/projects/initial/docs?wt=feature' }),
        ],
        activeTabId: 'home',
      };
      const result = navigateOrReuseTab(state, 'home', PATH);
      expect(result.activeTabId).toBe('proj');
      expect(result.tabs.find((t) => t.id === 'proj')?.virtualPath).toBe(PATH);
      expect(result.tabs.find((t) => t.id === 'home')?.virtualPath).toBe('/');
      expect(result.tabs).toHaveLength(2);
    });

    it('should navigate in place when the current tab already shows the project', () => {
      const state = {
        tabs: [tab({ id: 'proj', virtualPath: '/w/eng/projects/initial/docs?wt=feature' })],
        activeTabId: 'proj',
      };
      const result = navigateOrReuseTab(state, 'proj', PATH);
      expect(result.activeTabId).toBe('proj');
      expect(result.tabs[0].virtualPath).toBe(PATH);
    });

    it('should navigate in place for non-project paths', () => {
      const state = {
        tabs: [tab({ id: 'home', virtualPath: '/' })],
        activeTabId: 'home',
      };
      const result = navigateOrReuseTab(state, 'home', '/w/eng/tasks');
      expect(result.activeTabId).toBe('home');
      expect(result.tabs.find((t) => t.id === 'home')?.virtualPath).toBe('/w/eng/tasks');
    });

    it('should never reuse when navigation comes from a background tab', () => {
      const state = {
        tabs: [
          tab({ id: 'active', virtualPath: '/w/eng/tasks' }),
          tab({ id: 'background', virtualPath: '/' }),
          tab({ id: 'proj', virtualPath: '/w/eng/projects/initial/docs?wt=feature' }),
        ],
        activeTabId: 'active',
      };
      const result = navigateOrReuseTab(state, 'background', PATH);
      expect(result.activeTabId).toBe('active');
      expect(result.tabs.find((t) => t.id === 'background')?.virtualPath).toBe(PATH);
      expect(result.tabs).toHaveLength(3);
    });

    it('should leave state unchanged for an unknown tab id', () => {
      const state = {
        tabs: [
          tab({ id: 'home', virtualPath: '/' }),
          tab({ id: 'proj', virtualPath: '/w/eng/projects/initial/docs?wt=feature' }),
        ],
        activeTabId: 'home',
      };
      const result = navigateOrReuseTab(state, 'ghost', PATH);
      expect(result.activeTabId).toBe('home');
      expect(result.tabs.map((t) => t.virtualPath)).toEqual(state.tabs.map((t) => t.virtualPath));
    });

    it('should navigate in place when only a different worktree of the project is open', () => {
      const state = {
        tabs: [
          tab({ id: 'home', virtualPath: '/' }),
          tab({ id: 'default', virtualPath: '/w/eng/projects/initial/code' }),
        ],
        activeTabId: 'home',
      };
      const result = navigateOrReuseTab(state, 'home', PATH);
      expect(result.activeTabId).toBe('home');
      expect(result.tabs.find((t) => t.id === 'home')?.virtualPath).toBe(PATH);
    });
  });

  describe('computeInitialTabs', () => {
    const PATH = '/w/eng/projects/initial/code?wt=feature';

    it('should open a single fresh tab when nothing is persisted', () => {
      const { tabs, activeTabId } = computeInitialTabs(PATH, []);
      expect(tabs).toHaveLength(1);
      expect(tabs[0].virtualPath).toBe(PATH);
      expect(activeTabId).toBe(tabs[0].id);
    });

    it('should activate an exact-path match without adding a tab', () => {
      const persisted = [
        tab({ id: 'home', virtualPath: '/' }),
        tab({ id: 'exact', virtualPath: PATH }),
      ];
      const { tabs, activeTabId } = computeInitialTabs(PATH, persisted);
      expect(tabs).toHaveLength(2);
      expect(activeTabId).toBe('exact');
    });

    it('should reuse and navigate a same project+worktree tab on a different section', () => {
      const persisted = [
        tab({ id: 'home', virtualPath: '/' }),
        tab({ id: 'reuse', virtualPath: '/w/eng/projects/initial/docs?wt=feature' }),
      ];
      const { tabs, activeTabId } = computeInitialTabs(PATH, persisted);
      expect(tabs).toHaveLength(2);
      expect(activeTabId).toBe('reuse');
      expect(tabs.find((t) => t.id === 'reuse')?.virtualPath).toBe(PATH);
    });

    it('should prepend a new active tab when no match exists', () => {
      const persisted = [tab({ id: 'home', virtualPath: '/' })];
      const { tabs, activeTabId } = computeInitialTabs(PATH, persisted);
      expect(tabs).toHaveLength(2);
      expect(tabs[0].virtualPath).toBe(PATH);
      expect(activeTabId).toBe(tabs[0].id);
    });

    it('should collapse duplicate project tabs already persisted', () => {
      const persisted = [
        tab({ id: 'old', virtualPath: '/w/eng/projects/initial/code?wt=feature', lastActiveAt: 1 }),
        tab({ id: 'new', virtualPath: '/w/eng/projects/initial/docs?wt=feature', lastActiveAt: 5 }),
      ];
      const { tabs, activeTabId } = computeInitialTabs(PATH, persisted);
      expect(tabs).toHaveLength(1);
      expect(activeTabId).toBe('new');
      expect(tabs[0].virtualPath).toBe(PATH);
    });
  });

  describe('closeOtherTabs', () => {
    const state = {
      tabs: [tab({ id: 'a', virtualPath: '/a' }), tab({ id: 'b', virtualPath: '/b' })],
      activeTabId: 'a',
    };

    it('should keep only the anchor and focus it', () => {
      const next = closeOtherTabs(state, 'b');
      expect(next.tabs.map((t) => t.id)).toEqual(['b']);
      expect(next.activeTabId).toBe('b');
    });

    it('should leave state untouched for an unknown id', () => {
      expect(closeOtherTabs(state, 'gone')).toBe(state);
    });

    it('should leave state untouched when the anchor is already alone', () => {
      const only = { tabs: [tab({ id: 'a', virtualPath: '/a' })], activeTabId: 'a' };
      expect(closeOtherTabs(only, 'a')).toBe(only);
    });
  });

  describe('closeTabsToRight', () => {
    const state = {
      tabs: [
        tab({ id: 'a', virtualPath: '/a' }),
        tab({ id: 'b', virtualPath: '/b' }),
        tab({ id: 'c', virtualPath: '/c' }),
      ],
      activeTabId: 'a',
    };

    it('should drop every tab after the anchor', () => {
      const next = closeTabsToRight(state, 'b');
      expect(next.tabs.map((t) => t.id)).toEqual(['a', 'b']);
    });

    it('should keep the active tab focused when it survives', () => {
      expect(closeTabsToRight(state, 'b').activeTabId).toBe('a');
    });

    it('should fall back to the anchor when the active tab was closed', () => {
      expect(closeTabsToRight({ ...state, activeTabId: 'c' }, 'a').activeTabId).toBe('a');
    });

    it('should leave state untouched on the rightmost tab', () => {
      expect(closeTabsToRight(state, 'c')).toBe(state);
    });

    it('should leave state untouched for an unknown id', () => {
      expect(closeTabsToRight(state, 'gone')).toBe(state);
    });
  });

  describe('redirectTab', () => {
    it('[FR-TERMINAL-1210] should move the tab to the target when no other tab shows that project', () => {
      const state = {
        tabs: [tab({ id: 'a', virtualPath: '/t/s1' })],
        activeTabId: 'a',
      };
      const next = redirectTab(state, 'a', '/w/eng/projects/p?terminal=s1');
      expect(next.tabs.map((t) => t.virtualPath)).toEqual(['/w/eng/projects/p?terminal=s1']);
      expect(next.activeTabId).toBe('a');
    });

    it('[FR-TERMINAL-1210] should drop the redirecting tab and keep the open tab section', () => {
      const state = {
        tabs: [
          tab({ id: 'proj', virtualPath: '/w/eng/projects/p/tasks?wt=b' }),
          tab({ id: 'link', virtualPath: '/t/s1' }),
        ],
        activeTabId: 'link',
      };
      const next = redirectTab(state, 'link', '/w/eng/projects/p?terminal=s1&wt=b');
      expect(next.tabs.map((t) => [t.id, t.virtualPath])).toEqual([
        ['proj', '/w/eng/projects/p/tasks?wt=b&terminal=s1'],
      ]);
      expect(next.activeTabId).toBe('proj');
    });

    it('[FR-TERMINAL-1210] should not steal focus when the redirecting tab is in the background', () => {
      const state = {
        tabs: [
          tab({ id: 'proj', virtualPath: '/w/eng/projects/p?wt=b' }),
          tab({ id: 'other', virtualPath: '/inbox' }),
          tab({ id: 'link', virtualPath: '/t/s1' }),
        ],
        activeTabId: 'other',
      };
      expect(redirectTab(state, 'link', '/w/eng/projects/p?terminal=s1&wt=b').activeTabId).toBe(
        'other',
      );
    });

    it('[FR-TERMINAL-1210] should strip the param in place when an earlier tab shows the same project', () => {
      const state = {
        tabs: [
          tab({ id: 'b', virtualPath: '/w/eng/projects/p?wt=b' }),
          tab({ id: 'a', virtualPath: '/w/eng/projects/p/tasks?terminal=s1&wt=b' }),
        ],
        activeTabId: 'a',
      };
      const next = redirectTab(state, 'a', '/w/eng/projects/p/tasks?wt=b');
      expect(next.tabs.map((t) => [t.id, t.virtualPath])).toEqual([
        ['b', '/w/eng/projects/p?wt=b'],
        ['a', '/w/eng/projects/p/tasks?wt=b'],
      ]);
      expect(next.activeTabId).toBe('a');
    });

    it('[FR-TERMINAL-1210] should strip the param on the same tab without touching other tabs', () => {
      const state = {
        tabs: [tab({ id: 'proj', virtualPath: '/w/eng/projects/p/tasks?terminal=s1&wt=b' })],
        activeTabId: 'proj',
      };
      const next = redirectTab(state, 'proj', '/w/eng/projects/p/tasks?wt=b');
      expect(next.tabs[0].virtualPath).toBe('/w/eng/projects/p/tasks?wt=b');
    });
  });

  describe('collapseToFreshTab', () => {
    it('should return exactly one blank tab so the shell never renders zero tabs', () => {
      const { tabs, activeTabId } = collapseToFreshTab();
      expect(tabs).toHaveLength(1);
      expect(tabs[0].virtualPath).toBe('/');
      expect(activeTabId).toBe(tabs[0].id);
    });

    it('should mint a distinct tab on every call', () => {
      expect(collapseToFreshTab().tabs[0].id).not.toBe(collapseToFreshTab().tabs[0].id);
    });
  });

  describe('deriveDefaultTitle', () => {
    it('should capitalise the inbox tab title', () => {
      expect(deriveDefaultTitle('/inbox')).toBe('Inbox');
    });
  });

  describe('deriveDocumentTitle', () => {
    it('should return the app name for home', () => {
      expect(deriveDocumentTitle('/')).toBe('Engy');
    });

    it('should capitalise the inbox', () => {
      expect(deriveDocumentTitle('/inbox')).toBe('Inbox · Engy');
    });

    it('should put the section first on workspace routes', () => {
      expect(deriveDocumentTitle('/w/calc/tasks')).toBe('Tasks · calc · Engy');
    });

    it('should show the workspace alone on the overview', () => {
      expect(deriveDocumentTitle('/w/calc')).toBe('calc · Engy');
    });

    it('should include project and worktree on project routes', () => {
      expect(deriveDocumentTitle('/w/calc/projects/api/docs?wt=feat')).toBe(
        'Docs · api (feat) · calc · Engy',
      );
    });

    it('should name the directory on the open route', () => {
      expect(deriveDocumentTitle('/open?path=%2Fhome%2Fme%2Frepo')).toBe('repo · Open · Engy');
    });
  });
});

describe('Terminals tab', () => {
  const terminals = tab({ id: TERMINALS_TAB_ID, virtualPath: TERMINALS_PATH });
  const project = tab({ id: 'p', virtualPath: '/w/eng/projects/initial/docs' });

  describe('withTerminalsTab', () => {
    it('[FR-TERMINAL-2030] should add the Terminals tab first when it is missing', () => {
      const next = withTerminalsTab({ tabs: [project], activeTabId: 'p' });
      expect(next.tabs.map((t) => t.id)).toEqual([TERMINALS_TAB_ID, 'p']);
      expect(next.activeTabId).toBe('p');
    });

    it('[FR-TERMINAL-2030] should move the Terminals tab back to the front', () => {
      const next = withTerminalsTab({ tabs: [project, terminals], activeTabId: 'p' });
      expect(next.tabs.map((t) => t.id)).toEqual([TERMINALS_TAB_ID, 'p']);
    });

    it('[FR-TERMINAL-2030] should fold another tab on the board path into it and focus it', () => {
      const stray = tab({ id: 'stray', virtualPath: TERMINALS_PATH });
      const next = withTerminalsTab({ tabs: [terminals, project, stray], activeTabId: 'stray' });
      expect(next.tabs.map((t) => t.id)).toEqual([TERMINALS_TAB_ID, 'p']);
      expect(next.activeTabId).toBe(TERMINALS_TAB_ID);
    });

    it('[FR-TERMINAL-2030] should keep the same state when it is already in place', () => {
      const state = { tabs: [terminals, project], activeTabId: 'p' };
      expect(withTerminalsTab(state)).toBe(state);
    });

    it('[FR-TERMINAL-2030] should keep the Terminals tab after close others and close all', () => {
      const state = { tabs: [terminals, project], activeTabId: 'p' };
      expect(withTerminalsTab(closeOtherTabs(state, 'p')).tabs.map((t) => t.id)).toEqual([
        TERMINALS_TAB_ID,
        'p',
      ]);
      expect(withTerminalsTab(collapseToFreshTab()).tabs[0].id).toBe(TERMINALS_TAB_ID);
    });

    it('[FR-TERMINAL-2030] should open on the Terminals tab for the board URL', () => {
      const next = withTerminalsTab(computeInitialTabs(TERMINALS_PATH, []));
      expect(next.tabs.map((t) => t.id)).toEqual([TERMINALS_TAB_ID]);
      expect(next.activeTabId).toBe(TERMINALS_TAB_ID);
    });
  });

  describe('navigation', () => {
    it('[FR-TERMINAL-2030] should open a target from the Terminals tab in a new tab', () => {
      const state = { tabs: [terminals], activeTabId: TERMINALS_TAB_ID };
      const next = navigateOrReuseTab(state, TERMINALS_TAB_ID, '/t/abc');

      expect(next.tabs[0]).toBe(terminals);
      expect(next.tabs[1].virtualPath).toBe('/t/abc');
      expect(next.activeTabId).toBe(next.tabs[1].id);
    });

    it('[FR-TERMINAL-2030] should reuse an open project tab for a target from the Terminals tab', () => {
      const state = { tabs: [terminals, project], activeTabId: TERMINALS_TAB_ID };
      const next = navigateOrReuseTab(state, TERMINALS_TAB_ID, '/w/eng/projects/initial');

      expect(next.tabs).toHaveLength(2);
      expect(next.tabs[0]).toBe(terminals);
      expect(next.activeTabId).toBe('p');
    });

    it('[FR-TERMINAL-2030] should keep the Terminals tab on the board when it redirects', () => {
      const state = { tabs: [terminals], activeTabId: TERMINALS_TAB_ID };
      const next = redirectTab(state, TERMINALS_TAB_ID, '/w/eng/projects/initial');
      expect(next.tabs[0]).toBe(terminals);
      expect(next.activeTabId).not.toBe(TERMINALS_TAB_ID);
    });

    it('[FR-TERMINAL-2030] should focus the Terminals tab for a link to the board', () => {
      const state = { tabs: [terminals, project], activeTabId: 'p' };
      const next = navigateOrReuseTab(state, 'p', TERMINALS_PATH);
      expect(next.tabs).toBe(state.tabs);
      expect(next.activeTabId).toBe(TERMINALS_TAB_ID);
    });
  });

  describe('titles', () => {
    it('[FR-TERMINAL-2030] should name the board tab and page', () => {
      expect(deriveDefaultTitle(TERMINALS_PATH)).toBe('CMD');
      expect(deriveDocumentTitle(TERMINALS_PATH)).toBe('Command Center · Engy');
    });
  });
});

describe('auth token in tab paths', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('should drop the token param and keep the rest of the query', () => {
    expect(normalizeVirtualPath('/w/ws?token=secret-0123456789&terminal=t1')).toBe(
      '/w/ws?terminal=t1',
    );
    expect(normalizeVirtualPath('/?token=secret-0123456789')).toBe('/');
  });

  it('should remove a token saved in a tab path before the tabs are used', () => {
    const saved = {
      tabs: [tab({ virtualPath: '/w/ws?token=secret-0123456789' })],
      activeTabId: 'a',
    };
    vi.stubGlobal('window', { localStorage: { getItem: () => JSON.stringify(saved) } });

    expect(loadPersisted()?.tabs[0].virtualPath).toBe('/w/ws');
  });
});

describe('mod routes', () => {
  const path = '/w/ws/projects/game/mods/1a2b3c4d-shanties?path=a';

  it('[FR-MODS-120] should read the mod id', () => {
    expect(parseVirtualPath(path)).toMatchObject({
      section: 'mods',
      modId: '1a2b3c4d-shanties',
    });
  });

  it('[FR-MODS-120] should title the tab with the mod label once it is known', () => {
    expect(deriveDocumentTitle(path)).toBe('shanties · game · ws · Engy');

    setModTitles([{ id: '1a2b3c4d-shanties', label: 'Shanty packs' }]);

    expect(deriveDocumentTitle(path)).toBe('Shanty packs · game · ws · Engy');
    expect(deriveTabTitle(path).segments).toEqual(['ws', 'game', 'Shanty packs']);
  });
});

describe('tab-state media route', () => {
  const project = '/w/eng/projects/initial/media?dir=%2Frepo%2Fshots';

  it('[FR-MEDIA-280] should parse the gallery route of a project and of a workspace', () => {
    expect(parseVirtualPath(project)).toEqual({
      workspace: 'eng',
      project: 'initial',
      section: 'media',
    });
    expect(parseVirtualPath('/w/eng/media?dir=%2Fdocs')).toEqual({
      workspace: 'eng',
      section: 'media',
    });
  });

  it('should name the tab and the document after the folder', () => {
    expect(deriveTabTitle(project).segments).toEqual(['eng', 'initial', 'Media: shots']);
    expect(deriveDocumentTitle(project)).toBe('Media: shots · initial · eng · Engy');
  });
});
