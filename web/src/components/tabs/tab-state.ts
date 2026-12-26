import { modTitle } from '@/components/mods/mod-titles';
import { randomId } from '@/lib/random-id';

export interface Tab {
  id: string;
  virtualPath: string;
  title: string;
  lastActiveAt: number;
}

export interface TabsState {
  tabs: Tab[];
  activeTabId: string;
}

interface PersistedTabsV1 {
  tabs: Tab[];
  activeTabId: string | null;
}

const PERSIST_KEY = 'engy:tabs:v1';

export const TERMINALS_TAB_ID = 'terminals';
export const TERMINALS_PATH = '/terminals';
const TERMINALS_TITLE = 'CMD';
const TERMINALS_DOCUMENT_TITLE = 'Command Center';

export function normalizeVirtualPath(raw: string): string {
  if (!raw) return '/';
  try {
    const url = new URL(raw, 'http://_');
    url.searchParams.delete('token');
    const pathname = url.pathname || '/';
    const search = url.search || '';
    return `${pathname}${search}`;
  } catch {
    return raw.startsWith('/') ? raw : `/${raw}`;
  }
}

export interface VirtualParams {
  workspace?: string;
  project?: string;
  section?: string;
  modId?: string;
}

export function parseVirtualPath(virtualPath: string): VirtualParams {
  const path = virtualPath.split('?')[0];
  const segments = path.split('/').filter(Boolean);
  if (segments.length === 0) return {};
  if (segments[0] !== 'w') {
    return { section: segments[0] };
  }

  const workspace = segments[1];
  if (!workspace) return {};

  if (segments[2] !== 'projects') {
    return { workspace, section: segments[2] };
  }

  const project = segments[3];
  const section = segments[4];
  if (section === 'mods' && segments[5]) {
    return { workspace, project, section, modId: segments[5] };
  }
  return { workspace, project, section };
}

function basenameFromPath(rawPath: string | null): string | null {
  if (!rawPath) return null;
  const trimmed = rawPath.replace(/\/+$/, '');
  const last = trimmed.split('/').filter(Boolean).pop();
  return last ?? null;
}

function deriveTitleSegments(virtualPath: string): string[] {
  const { workspace, project, section, modId } = parseVirtualPath(virtualPath);
  if (!workspace) {
    if (section === 'open') {
      const idx = virtualPath.indexOf('?');
      const search = idx >= 0 ? virtualPath.slice(idx + 1) : '';
      const dirName = basenameFromPath(new URLSearchParams(search).get('path'));
      return dirName ? ['open', dirName] : ['open'];
    }
    if (section === 'inbox') return ['Inbox'];
    if (section === 'terminals') return [TERMINALS_TITLE];
    return [section ?? 'engy'];
  }
  const parts: string[] = [workspace];
  if (project) parts.push(project);
  if (modId) parts.push(modTitle(modId));
  else if (section === 'media') parts.push(mediaTitle(virtualPath));
  else if (section) parts.push(section);
  return parts;
}

function mediaTitle(virtualPath: string): string {
  const folder = basenameFromPath(searchParam(virtualPath, 'dir'));
  return folder ? `Media: ${folder}` : 'Media';
}

interface TabTitle {
  segments: string[];
  worktree?: string;
}

export function deriveTabTitle(virtualPath: string): TabTitle {
  const segments = deriveTitleSegments(virtualPath);
  const wt = searchParam(virtualPath, 'wt');
  if (wt) return { segments, worktree: wt };
  // Project routes that haven't picked a worktree are on the default branch —
  // show that explicitly so the second-row chip doesn't render as a blank gap.
  const { workspace, project } = parseVirtualPath(virtualPath);
  if (workspace && project) return { segments, worktree: 'default' };
  return { segments };
}

export function deriveDefaultTitle(virtualPath: string): string {
  const { segments, worktree } = deriveTabTitle(virtualPath);
  const base = segments.join(' › ');
  return worktree ? `${base} (${worktree})` : base;
}

export function deriveDocumentTitle(virtualPath: string): string {
  const { workspace, project, section, modId } = parseVirtualPath(virtualPath);
  if (!workspace) {
    if (section === 'open') {
      const [dirName] = deriveTitleSegments(virtualPath).slice(1);
      return dirName ? `${dirName} · Open · Engy` : 'Open · Engy';
    }
    if (section === 'inbox') return 'Inbox · Engy';
    if (section === 'terminals') return `${TERMINALS_DOCUMENT_TITLE} · Engy`;
    return 'Engy';
  }
  const parts: string[] = [];
  if (modId) parts.push(modTitle(modId));
  else if (section === 'media') parts.push(mediaTitle(virtualPath));
  else if (section) parts.push(section.charAt(0).toUpperCase() + section.slice(1));
  if (project) {
    const wt = searchParam(virtualPath, 'wt');
    parts.push(wt ? `${project} (${wt})` : project);
  }
  parts.push(workspace, 'Engy');
  return parts.join(' · ');
}

function searchParam(virtualPath: string, name: string): string | null {
  const idx = virtualPath.indexOf('?');
  if (idx < 0) return null;
  return new URLSearchParams(virtualPath.slice(idx + 1)).get(name);
}

/**
 * Stable identity for a "project tab": a workspace + project + worktree combo,
 * independent of which section (code/docs/tasks/diffs) is showing. Returns null
 * for non-project paths (home, open-directory) so those never get deduplicated.
 */
export function projectTabKey(virtualPath: string): string | null {
  const { workspace, project } = parseVirtualPath(virtualPath);
  if (!workspace || !project) return null;
  const worktree = searchParam(virtualPath, 'wt') ?? '';
  return `${workspace}/${project}@${worktree}`;
}

/**
 * Find an open tab already showing the same project + worktree as `virtualPath`,
 * so callers can focus it instead of opening a duplicate. Returns undefined for
 * non-project paths or when no match exists.
 */
export function findReusableProjectTab(tabs: Tab[], virtualPath: string): Tab | undefined {
  const key = projectTabKey(virtualPath);
  if (!key) return undefined;
  return tabs.find((t) => projectTabKey(t.virtualPath) === key);
}

/**
 * Collapse tabs that point at the same project + worktree, keeping the most
 * recently active one and preserving order. Non-project tabs are never merged.
 * Used on load to clean up duplicates persisted before dedup existed.
 */
export function dedupeProjectTabs(tabs: Tab[]): Tab[] {
  const keptByKey = new Map<string, Tab>();
  const result: Tab[] = [];
  for (const tab of tabs) {
    const key = projectTabKey(tab.virtualPath);
    if (!key) {
      result.push(tab);
      continue;
    }
    const existing = keptByKey.get(key);
    if (!existing) {
      keptByKey.set(key, tab);
      result.push(tab);
      continue;
    }
    if (tab.lastActiveAt > existing.lastActiveAt) {
      result[result.indexOf(existing)] = tab;
      keptByKey.set(key, tab);
    }
  }
  return result;
}

export function makeTab(virtualPath: string): Tab {
  const path = normalizeVirtualPath(virtualPath);
  return {
    id: randomId(),
    virtualPath: path,
    title: deriveDefaultTitle(path),
    lastActiveAt: Date.now(),
  };
}

/**
 * Discards every open tab and starts over on a single blank one. The shell must
 * never render zero tabs, so both "close the last remaining tab" and "close all
 * tabs" land here rather than on an empty tab list.
 */
export function collapseToFreshTab(): TabsState {
  const fresh = makeTab('/');
  return { tabs: [fresh], activeTabId: fresh.id };
}

/**
 * Reduces the strip to `keepId` alone and focuses it. Unlike `closeTab` this
 * can never empty the strip, since the anchor always survives. Returns `state`
 * untouched when the id is unknown or there is nothing left to close, so a
 * no-op never triggers a re-render, a persist, or a history rewrite.
 */
export function closeOtherTabs(state: TabsState, keepId: string): TabsState {
  const keep = state.tabs.find((t) => t.id === keepId);
  if (!keep) return state;
  if (state.tabs.length === 1 && state.activeTabId === keepId) return state;
  return { tabs: [keep], activeTabId: keepId };
}

/**
 * Drops every tab after `keepId`. Focus only moves when the active tab was one
 * of the closed ones — otherwise the user stays exactly where they were. Same
 * no-op contract as `closeOtherTabs`.
 */
export function closeTabsToRight(state: TabsState, keepId: string): TabsState {
  const idx = state.tabs.findIndex((t) => t.id === keepId);
  if (idx < 0 || idx === state.tabs.length - 1) return state;
  const tabs = state.tabs.slice(0, idx + 1);
  const activeSurvives = tabs.some((t) => t.id === state.activeTabId);
  return { tabs, activeTabId: activeSurvives ? state.activeTabId : keepId };
}

export function navigateTab(tabs: Tab[], tabId: string, path: string): Tab[] {
  return tabs.map((t) =>
    t.id === tabId
      ? { ...t, virtualPath: path, title: deriveDefaultTitle(path), lastActiveAt: Date.now() }
      : t,
  );
}

/**
 * In-tab navigation with dedup: when the active tab navigates to a project +
 * worktree that another tab already shows, focus that tab (navigating it to
 * the requested section) and leave `tabId` untouched — plain clicks must never
 * duplicate an open project tab. Navigation from a background tab always goes
 * in place so it can never steal focus from the visible tab.
 */
export function navigateOrReuseTab(state: TabsState, tabId: string, path: string): TabsState {
  if (isTerminalsPath(path)) {
    return tabId === state.activeTabId ? { ...state, activeTabId: TERMINALS_TAB_ID } : state;
  }
  if (tabId === TERMINALS_TAB_ID) return openFromTerminalsTab(state, path);
  if (tabId === state.activeTabId) {
    const existing = findReusableProjectTab(state.tabs, path);
    if (existing && existing.id !== tabId) {
      return { tabs: navigateTab(state.tabs, existing.id, path), activeTabId: existing.id };
    }
  }
  return { ...state, tabs: navigateTab(state.tabs, tabId, path) };
}

function withSearchParam(virtualPath: string, name: string, value: string): string {
  const idx = virtualPath.indexOf('?');
  const pathname = idx < 0 ? virtualPath : virtualPath.slice(0, idx);
  const params = new URLSearchParams(idx < 0 ? '' : virtualPath.slice(idx + 1));
  params.set(name, value);
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

export function redirectTab(state: TabsState, tabId: string, path: string): TabsState {
  if (tabId === TERMINALS_TAB_ID) return openFromTerminalsTab(state, path);
  const terminal = searchParam(path, 'terminal');
  const current = state.tabs.find((t) => t.id === tabId);
  const existing = findReusableProjectTab(state.tabs, path);
  const staysInPlace =
    !existing ||
    existing.id === tabId ||
    terminal === null ||
    (current !== undefined && projectTabKey(current.virtualPath) === projectTabKey(path));
  if (staysInPlace) {
    return { ...state, tabs: navigateTab(state.tabs, tabId, path) };
  }
  const target = withSearchParam(existing.virtualPath, 'terminal', terminal);
  const remaining = state.tabs.filter((t) => t.id !== tabId);
  return {
    tabs: navigateTab(remaining, existing.id, target),
    activeTabId: state.activeTabId === tabId ? existing.id : state.activeTabId,
  };
}

export function isTerminalsPath(virtualPath: string): boolean {
  return virtualPath.split('?')[0] === TERMINALS_PATH;
}

function makeTerminalsTab(): Tab {
  return {
    id: TERMINALS_TAB_ID,
    virtualPath: TERMINALS_PATH,
    title: TERMINALS_TITLE,
    lastActiveAt: Date.now(),
  };
}

/**
 * Keeps the Terminals tab first and unique. Any other tab on its path folds into it, and
 * focus moves to it when the focused tab is gone.
 */
export function withTerminalsTab(state: TabsState): TabsState {
  const existing = state.tabs.find((t) => t.id === TERMINALS_TAB_ID);
  const pinned =
    existing && existing.virtualPath === TERMINALS_PATH ? existing : makeTerminalsTab();
  const rest = state.tabs.filter(
    (t) => t.id !== TERMINALS_TAB_ID && !isTerminalsPath(t.virtualPath),
  );
  const activeTabId = rest.some((t) => t.id === state.activeTabId)
    ? state.activeTabId
    : TERMINALS_TAB_ID;
  const unchanged =
    state.tabs[0] === pinned &&
    rest.length === state.tabs.length - 1 &&
    activeTabId === state.activeTabId;
  if (unchanged) return state;
  return { tabs: [pinned, ...rest], activeTabId };
}

/**
 * The Terminals tab never leaves its board: a navigation from it opens the target in a
 * project tab (an open one when it shows the same project and worktree) and focuses it.
 */
function openFromTerminalsTab(state: TabsState, path: string): TabsState {
  if (isTerminalsPath(path)) return state;
  const existing = findReusableProjectTab(state.tabs, path);
  if (existing) {
    return { tabs: navigateTab(state.tabs, existing.id, path), activeTabId: existing.id };
  }
  const opened = makeTab(path);
  return { tabs: [...state.tabs, opened], activeTabId: opened.id };
}

/**
 * Resolve the tab set to start from on load. Collapses project-tab duplicates
 * persisted before dedup existed, then reuses an existing project tab matching
 * the bootstrap URL (navigating it to the requested section) rather than opening
 * a duplicate. Falls back to prepending a fresh active tab.
 */
export function computeInitialTabs(urlPath: string, persistedTabs: Tab[]): TabsState {
  const savedTabs = dedupeProjectTabs(persistedTabs);
  if (savedTabs.length > 0) {
    const exact = savedTabs.find((t) => t.virtualPath === urlPath);
    if (exact) return { tabs: savedTabs, activeTabId: exact.id };
    const reusable = findReusableProjectTab(savedTabs, urlPath);
    if (reusable) {
      return { tabs: navigateTab(savedTabs, reusable.id, urlPath), activeTabId: reusable.id };
    }
    const newActive = makeTab(urlPath);
    return { tabs: [newActive, ...savedTabs], activeTabId: newActive.id };
  }
  const initial = makeTab(urlPath);
  return { tabs: [initial], activeTabId: initial.id };
}

export function loadPersisted(): PersistedTabsV1 | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(PERSIST_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedTabsV1;
    if (!Array.isArray(parsed.tabs)) return null;
    const tabs = parsed.tabs.map((tab) => ({
      ...tab,
      virtualPath: normalizeVirtualPath(tab.virtualPath),
    }));
    return { ...parsed, tabs };
  } catch {
    return null;
  }
}

let lastPersistedJson: string | null = null;

export function savePersisted(state: PersistedTabsV1): void {
  if (typeof window === 'undefined') return;
  try {
    const json = JSON.stringify(state);
    if (json === lastPersistedJson) return;
    window.localStorage.setItem(PERSIST_KEY, json);
    lastPersistedJson = json;
  } catch {
    // localStorage may be full or unavailable
  }
}
