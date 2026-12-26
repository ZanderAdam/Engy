"use client";

import { useCallback, useEffect, useRef, useMemo, useState } from "react";
import { DockviewReact, type DockviewApi, type SerializedDockview } from "dockview";
import type { TerminalActions } from "./terminal";
import { focusWhenFocusable } from "./focus-when-focusable";
import { createPendingFocus } from "./pending-focus";
import { createPendingOpen } from "./pending-open";
import { isStoppedTerminal, type TerminalActivityState, type TerminalTab, type TerminalScope, type TerminalPanelParams, type SplitPosition, type TerminalDropdownGroup, type TerminalRailGroup, type TurnEndReason } from "./types";
import { TerminalDockContext, type TerminalDockContextValue } from "./terminal-dock-context";
import { TerminalDockPanel } from "./terminal-dock-panel";
import { TerminalDockTab } from "./terminal-dock-tab";
import { TerminalDockWatermark } from "./terminal-dock-watermark";
import { TerminalDockActions } from "./terminal-dock-actions";
import { useOnEventsConnect, useOnServerEvent } from "@/contexts/events-context";
import { applyServerActivity } from "@/hooks/use-terminal-activity";
import { applyOscTitle } from "./osc-title";
import { useOptionalTab } from "@/components/tabs/tab-context";
import { randomId } from "@/lib/random-id";
import { trpc } from "@/lib/trpc";
import { authFetch } from "@/lib/client-auth";
import { sessionToTab, type SessionListItem } from "./session-to-tab";
import { publishTerminalSessions, clearTerminalSessions, terminalRailKey } from "./terminal-session-store";
import { orderTabsByPanelIds, reorderIndex } from "./tab-order";
import { registerPrimaryInjectTarget, isPrimaryReadyFor } from "./terminal-inject-priority";
import { COMMAND_CENTER_GROUP_KEY } from "./group-key";
import { resolveTerminalName } from "./terminal-label";
import { rememberAgentTerminal } from "./last-agent-terminal";

/** Pure decision for the `terminal:inject` race: which session id (if any)
 * this manager should write `context` to.
 *
 * A BOTTOM (fallback) manager defers to a ready primary for an unaddressed
 * event; without this, mount order alone (BOTTOM mounts first) would decide
 * the race even with its dock collapsed and invisible. */
export function resolveInjectTarget(params: {
  eventTabId: string | undefined | null;
  myTabId: string | null;
  terminalId: string | undefined;
  disableExternalEvents: boolean;
  primaryReady: boolean;
  activePanelId: string | undefined;
  hasHandler: (targetId: string) => boolean;
  /** The caller wants a dock on screen, and this one is not. */
  hidden?: boolean;
}): string | null {
  const { eventTabId, myTabId, terminalId, disableExternalEvents, primaryReady, activePanelId, hasHandler } = params;
  if (params.hidden) return null;
  // `!= null` deliberately: an absent tabId means "any manager may take
  // this", and a null must not be mistaken for a tab address no one owns.
  if (eventTabId != null && eventTabId !== myTabId) return null;
  if (disableExternalEvents && !terminalId && primaryReady) return null;
  const targetId = terminalId ?? activePanelId;
  if (!targetId || !hasHandler(targetId)) return null;
  return targetId;
}

/** A collapsed dock keeps its size-less host mounted, and a hidden tab is display:none. */
function isOnScreen(el: HTMLElement | null): boolean {
  return (
    el !== null && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden'
  );
}

export interface InjectEvent {
  context: string;
  terminalId?: string;
  tabId?: string;
  /** Set by whichever manager writes the text. Read back synchronously after
   * dispatch to tell "delivered" from "silently dropped". */
  handled?: boolean;
  /** False when the socket was closed and the text is lost. */
  written?: boolean;
  /** Only report the target: the manager sets `sessionId` and writes nothing. */
  resolveOnly?: boolean;
  visibleOnly?: boolean;
  sessionId?: string;
  agent?: boolean;
  title?: string;
  /** The terminal is connected, so a write reaches its process. */
  ready?: boolean;
}

/** Writes the text into the chosen terminal, or only reports what it is. */
export function answerInject(
  detail: InjectEvent,
  sessionId: string,
  tab: TerminalTab | undefined,
  actions: Pick<TerminalActions, 'write'>,
): void {
  if (detail.resolveOnly) {
    detail.sessionId = sessionId;
    detail.agent = !!tab?.scope.agentType;
    detail.title = tab && resolveTerminalName(tab);
    detail.ready = tab?.status === 'active';
  } else {
    detail.written = actions.write(detail.context);
  }
  detail.handled = true;
}

interface OpenEvent {
  scope: TerminalScope;
  tabId?: string;
}

interface TerminalFocusEvent {
  sessionId: string;
  tabId?: string;
}

interface TerminalRenameEvent {
  sessionId: string;
  newLabel: string;
  tabId?: string;
}

interface TerminalCloseEvent {
  sessionId: string;
  tabId?: string;
}

interface TerminalReorderEvent {
  sessionId: string;
  targetSessionId: string;
  position: 'before' | 'after';
  tabId?: string;
}

interface TerminalGroupEvent {
  sessionIds: string[];
  group: TerminalRailGroup | null;
  tabId?: string;
}

interface TerminalManagerProps {
  onCollapse: () => void;
  onReveal?: () => void;
  defaultScope?: TerminalScope;
  extraDropdownGroups?: TerminalDropdownGroup[];
  containerEnabled?: boolean;
  disableExternalEvents?: boolean;
  // When set, this manager publishes its live tab list to the terminal session
  // store under this key (the scope groupKey) for the terminal rail to consume.
  publishKey?: string;
  // Command Center: load and show EVERY terminal across all projects/worktrees
  // (via ?all=1) instead of just this scope's sessions, and react to every
  // session-change event rather than only this groupKey's. Layout persists under
  // a dedicated key so it doesn't clobber the per-project docks.
  global?: boolean;
  hideDormant?: boolean;
}

const ENGY_THEME = {
  name: 'engy',
  className: 'dockview-theme-engy dockview-theme-engy-terminal',
};

const COMPONENTS = { terminal: TerminalDockPanel };
const TAB_COMPONENTS = { 'terminal-tab': TerminalDockTab };

const COMMAND_CENTER_LAYOUT_KEY = 'terminal-layout:__command_center__';

function saveLayout(api: DockviewApi, layoutKey: string): void {
  try {
    const json = api.toJSON();
    localStorage.setItem(layoutKey, JSON.stringify(json));
  } catch {
    // localStorage may be full or unavailable
  }
}

function loadLayout(layoutKey: string): SerializedDockview | null {
  try {
    const raw = localStorage.getItem(layoutKey);
    if (!raw) return null;
    return JSON.parse(raw) as SerializedDockview;
  } catch {
    return null;
  }
}

function clearLayout(layoutKey: string): void {
  try {
    localStorage.removeItem(layoutKey);
  } catch {
    // ignore
  }
}

interface ServerActivityChange {
  state?: TerminalActivityState;
  sessionTitle?: string;
  lastTurnEnd?: TurnEndReason;
}

export function reduceServerActivity(
  existing: TerminalTab,
  change: ServerActivityChange,
): TerminalTab | null {
  const activityState = change.state ?? existing.activityState;
  const sessionTitle = change.sessionTitle ?? existing.sessionTitle;
  if (
    activityState === existing.activityState &&
    sessionTitle === existing.sessionTitle &&
    change.lastTurnEnd === existing.lastTurnEnd
  ) {
    return null;
  }
  return {
    ...existing,
    activityState,
    sessionTitle,
    lastTurnEnd: change.lastTurnEnd,
  };
}

function seedActivityStore(sessions: SessionListItem[]): void {
  for (const s of sessions) applyServerActivity(s.sessionId, s.activityState ?? 'idle');
}

export function TerminalManager({ onCollapse, onReveal, defaultScope, extraDropdownGroups, containerEnabled, disableExternalEvents = false, publishKey, global = false, hideDormant = false }: TerminalManagerProps) {
  const tabCtx = useOptionalTab();
  const myTabId = tabCtx?.tabId ?? null;

  const myTabIdRef = useRef(myTabId);
  useEffect(() => {
    myTabIdRef.current = myTabId;
  }, [myTabId]);

  // Tracks whether tabCtx.isActive is true — kept in a ref so event handlers
  // registered once (e.g. dockview's onReady) always read the latest value
  // without needing to be re-registered (standard latest-ref pattern).
  const isActiveRef = useRef(tabCtx?.isActive ?? true);
  useEffect(() => {
    isActiveRef.current = tabCtx?.isActive ?? true;
  }, [tabCtx?.isActive]);

  // True when this manager last wrote window.__engy_terminal_active = true,
  // so cleanup knows whether it should clear the global.
  const wroteActiveTrueRef = useRef(false);

  const tabsRef = useRef<Map<string, TerminalTab>>(new Map());
  const tabWsRefs = useRef<Map<string, TerminalActions>>(new Map());
  const dockviewApiRef = useRef<DockviewApi | null>(null);
  const restoringRef = useRef(false);
  // Debounces the "sessions created elsewhere" refetch so a burst of creations
  // (e.g. opening several terminals at once) coalesces into one list fetch.
  const sessionsSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const defaultScopeRef = useRef(defaultScope);
  useEffect(() => {
    defaultScopeRef.current = defaultScope;
  }, [defaultScope]);

  const globalRef = useRef(global);
  useEffect(() => {
    globalRef.current = global;
  }, [global]);

  // In global (Command Center) mode the dock lists every session and persists
  // its layout under a shared key; otherwise it is scoped to defaultScope.
  const getLayoutKey = useCallback(
    () =>
      globalRef.current
        ? COMMAND_CENTER_LAYOUT_KEY
        : `terminal-layout:${defaultScopeRef.current?.groupKey ?? ''}`,
    [],
  );
  const getFallbackGroupKey = useCallback(
    () => defaultScopeRef.current?.groupKey ?? COMMAND_CENTER_GROUP_KEY,
    [],
  );
  const buildSessionsUrl = useCallback((): string | null => {
    if (globalRef.current) return '/api/terminal/sessions?all=1';
    const scope = defaultScopeRef.current;
    if (!scope) return null;
    const params = new URLSearchParams({
      groupKey: scope.groupKey,
      scopeType: scope.scopeType,
      scopeLabel: scope.scopeLabel,
    });
    return `/api/terminal/sessions?${params}`;
  }, []);

  // Bumped whenever the tab set or active panel changes, to re-publish the
  // snapshot for the rail (see the publish effect below).
  const [tabsVersion, setTabsVersion] = useState(0);
  const bumpTabs = useCallback(() => setTabsVersion((v) => v + 1), []);

  const openTerminal = useCallback((scope?: TerminalScope, position?: SplitPosition) => {
    const finalScope = scope ?? defaultScopeRef.current;
    if (!finalScope) return;

    const api = dockviewApiRef.current;
    if (!api) return;

    // Suffix duplicate labels with an ordinal so two tabs with the same scope
    // are distinguishable (e.g. "project: initial" vs "project: initial (2)").
    const baseLabel = finalScope.scopeLabel;
    const existingLabels = new Set(
      [...tabsRef.current.values()].map((t) => t.scope.scopeLabel),
    );
    let label = baseLabel;
    if (existingLabels.has(baseLabel)) {
      let ordinal = 2;
      while (existingLabels.has(`${baseLabel} (${ordinal})`)) ordinal++;
      label = `${baseLabel} (${ordinal})`;
    }

    const sessionId = randomId();
    const scopeWithLabel: TerminalScope = label !== baseLabel
      ? { ...finalScope, scopeLabel: label }
      : finalScope;
    const newTab: TerminalTab = {
      sessionId,
      scope: scopeWithLabel,
      status: 'connecting',
    };
    tabsRef.current.set(sessionId, newTab);

    api.addPanel({
      id: sessionId,
      component: 'terminal',
      tabComponent: 'terminal-tab',
      title: label,
      params: { tab: newTab } satisfies TerminalPanelParams,
      renderer: 'always',
      ...(position && { position }),
    });
  }, []);

  // A fromJSON restore wipes panels opened before it, and on a freshly mounted
  // dock (mobile, StrictMode) the open would land on a disposed dockview.
  const [pendingOpen] = useState(() =>
    createPendingOpen((scope: TerminalScope | undefined) => openTerminal(scope)),
  );
  const markRestored = useCallback((api: DockviewApi) => pendingOpen.restored(api), [pendingOpen]);
  const openWhenRestored = useCallback(
    (scope?: TerminalScope) => pendingOpen.request(scope, dockviewApiRef.current),
    [pendingOpen],
  );

  const hideDormantRef = useRef(hideDormant);
  useEffect(() => {
    hideDormantRef.current = hideDormant;
  }, [hideDormant]);
  const dockSessions = useCallback(
    (sessions: SessionListItem[]) =>
      hideDormantRef.current ? sessions.filter((s) => !s.dormant) : sessions,
    [],
  );

  const discardDormant = trpc.terminal.discardDormantSession.useMutation({
    onError: (err) => console.error('Failed to discard dormant session:', err),
  });
  const discardDormantRef = useRef(discardDormant.mutate);
  useEffect(() => {
    discardDormantRef.current = discardDormant.mutate;
  }, [discardDormant.mutate]);

  const cleanupTerminal = useCallback((sessionId: string) => {
    // A dormant tab holds no socket, so there is no kill to send — the server
    // still has its metadata and would list the session again on the next load.
    if (tabsRef.current.get(sessionId)?.status === 'dormant') {
      discardDormantRef.current({ sessionId });
    }
    tabWsRefs.current.get(sessionId)?.kill();
    tabsRef.current.delete(sessionId);
    tabWsRefs.current.delete(sessionId);
  }, []);

  const broadcastActive = useCallback(() => {
    if (disableExternalEvents) return;
    const api = dockviewApiRef.current;
    const activeId = api?.activePanel?.id;
    const tab = activeId != null ? tabsRef.current.get(activeId) : undefined;
    // A dormant tab holds no session, so it must not auto-expand the dock the
    // way a restored live session does.
    const hasActiveTab = tab != null && !isStoppedTerminal(tab.status);
    const tabId = myTabIdRef.current;

    // Write per-tab map so useTerminalActive can seed correctly for any tab.
    if (tabId) {
      window.__engy_terminal_active_by_tab = {
        ...window.__engy_terminal_active_by_tab,
        [tabId]: hasActiveTab,
      };
    }

    // Only the active project tab (or a tab-less manager) writes the global flag.
    // Read isActiveRef.current so handlers registered at mount always see the
    // latest active state rather than the mount-time snapshot.
    if (!tabId || isActiveRef.current) {
      window.__engy_terminal_active = hasActiveTab;
      wroteActiveTrueRef.current = hasActiveTab;
    }

    window.dispatchEvent(
      new CustomEvent('terminal:active-changed', { detail: { hasActiveTab, tabId } }),
    );
  }, [disableExternalEvents]);

  const reveal = useCallback(() => {
    if (isActiveRef.current) onReveal?.();
  }, [onReveal]);

  const revealRef = useRef(reveal);
  useEffect(() => {
    revealRef.current = reveal;
  }, [reveal]);

  const dispatchActivityEvent = useCallback((sessionId: string, activityState: TerminalActivityState) => {
    if (disableExternalEvents) return;
    window.dispatchEvent(
      new CustomEvent('terminal:activity-changed', {
        detail: { sessionId, activityState, tabId: myTabIdRef.current },
      }),
    );
  }, [disableExternalEvents]);

  const commitTab = useCallback((sessionId: string, updated: TerminalTab) => {
    tabsRef.current.set(sessionId, updated);
    const panel = dockviewApiRef.current?.getPanel(sessionId);
    panel?.api.updateParameters({ tab: updated } satisfies TerminalPanelParams);
    bumpTabs();
  }, [bumpTabs]);

  const scheduleLayoutSave = useCallback(() => {
    if (restoringRef.current) return;
    // The global dock's layout is shared across every open tab and its session
    // list always comes from the server, so persisting (and racing) it adds no
    // value — skip it entirely in global mode.
    if (globalRef.current) return;

    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      const api = dockviewApiRef.current;
      const scope = defaultScopeRef.current;
      if (!api || !scope) return;

      if (api.panels.length === 0) {
        clearLayout(getLayoutKey());
      } else {
        saveLayout(api, getLayoutKey());
      }
    }, 200);
  }, [getLayoutKey]);

  const handleStatusChange = useCallback(
    (sessionId: string, status: TerminalTab['status']) => {
      const existing = tabsRef.current.get(sessionId);
      if (!existing) return;
      const stopped = isStoppedTerminal(status);
      const restoring = existing.status === 'dormant' && status === 'connecting';
      commitTab(sessionId, {
        ...existing,
        status,
        activityState: stopped ? 'idle' as const : existing.activityState,
        restore: restoring,
        brief: restoring ? undefined : existing.brief,
      });

      if (stopped) {
        dispatchActivityEvent(sessionId, 'idle');
        broadcastActive();
      }
    },
    [broadcastActive, commitTab, dispatchActivityEvent],
  );

  const handleReady = useCallback(
    (sessionId: string, actions: TerminalActions | null) => {
      if (actions) {
        tabWsRefs.current.set(sessionId, actions);
      } else {
        tabWsRefs.current.delete(sessionId);
      }
    },
    [],
  );

  const broadcastActiveRef = useRef(broadcastActive);
  useEffect(() => {
    broadcastActiveRef.current = broadcastActive;
  }, [broadcastActive]);

  const focusTerminalInput = useCallback((sessionId: string) => {
    focusWhenFocusable(() => tabWsRefs.current.get(sessionId));
  }, []);

  const [pendingFocus] = useState(() =>
    createPendingFocus((sessionId) => {
      // Always broadcast so the right panel expands even if the tab was already active
      broadcastActiveRef.current();
      revealRef.current();
      focusTerminalInput(sessionId);
      window.dispatchEvent(
        new CustomEvent('terminal:focused', {
          detail: { sessionId, tabId: myTabIdRef.current ?? undefined },
        }),
      );
    }),
  );

  const updateTabLabel = useCallback((sessionId: string, newLabel: string) => {
    const existing = tabsRef.current.get(sessionId);
    if (!existing) return;

    commitTab(sessionId, { ...existing, scope: { ...existing.scope, renamedLabel: newLabel } });
  }, [commitTab]);

  const handleOscTitle = useCallback((sessionId: string, title: string) => {
    const existing = tabsRef.current.get(sessionId);
    if (!existing) return;

    const updated = applyOscTitle(existing, title);
    if (updated) commitTab(sessionId, updated);
  }, [commitTab]);

  const applyRailGroup = useCallback((sessionId: string, group: TerminalRailGroup | null) => {
    const existing = tabsRef.current.get(sessionId);
    if (!existing) return;

    commitTab(sessionId, { ...existing, railGroup: group ?? undefined });
  }, [commitTab]);

  const renameTerminal = useCallback((sessionId: string, newLabel: string) => {
    updateTabLabel(sessionId, newLabel);

    authFetch('/api/terminal/sessions/rename', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, newLabel }),
    }).catch((err: unknown) => console.error('Failed to rename terminal session:', err));
  }, [updateTabLabel]);

  useEffect(() => {
    if (disableExternalEvents) return;
    return () => {
      const tabId = myTabIdRef.current;

      // Clear per-tab map entry
      if (tabId && window.__engy_terminal_active_by_tab) {
        const { [tabId]: _removed, ...rest } = window.__engy_terminal_active_by_tab;
        window.__engy_terminal_active_by_tab = rest;
      }

      // Clear the global flag only if this manager last set it to true —
      // i.e. this tab owned the active state. Without this guard, closing a
      // non-owning tab would incorrectly zero out the flag for the real owner.
      if (wroteActiveTrueRef.current) {
        window.__engy_terminal_active = false;
      }

      window.dispatchEvent(
        new CustomEvent('terminal:active-changed', { detail: { hasActiveTab: false, tabId } }),
      );
    };
  }, [disableExternalEvents]);

  // RIGHT (primary) registers its live readiness so BOTTOM (fallback) can
  // defer to it — see terminal-inject-priority.ts.
  useEffect(() => {
    if (disableExternalEvents) return;
    return registerPrimaryInjectTarget(myTabId, (visibleOnly) => {
      if (visibleOnly && !isOnScreen(dockviewRef.current)) return false;
      const targetId = dockviewApiRef.current?.activePanel?.id;
      return targetId != null && tabWsRefs.current.has(targetId);
    });
  }, [disableExternalEvents, myTabId]);

  // Deliberately NOT gated on disableExternalEvents — BOTTOM is often the
  // only manager holding a live terminal. The `handled` flag makes the first
  // manager that can route it the sole writer; priority is resolveInjectTarget.
  useEffect(() => {
    function onInject(e: Event) {
      const detail = (e as CustomEvent<InjectEvent>).detail;
      if (detail.handled) return;
      const targetId = resolveInjectTarget({
        eventTabId: detail.tabId,
        myTabId,
        terminalId: detail.terminalId,
        disableExternalEvents,
        primaryReady:
          disableExternalEvents &&
          !detail.terminalId &&
          isPrimaryReadyFor(detail.tabId, detail.visibleOnly),
        hidden: detail.visibleOnly && !isOnScreen(dockviewRef.current),
        activePanelId: dockviewApiRef.current?.activePanel?.id,
        hasHandler: (id) => tabWsRefs.current.has(id),
      });
      if (!targetId) return;

      answerInject(detail, targetId, tabsRef.current.get(targetId), tabWsRefs.current.get(targetId)!);
    }

    window.addEventListener('terminal:inject', onInject);
    return () => window.removeEventListener('terminal:inject', onInject);
  }, [myTabId, disableExternalEvents]);

  useEffect(() => {
    if (disableExternalEvents) return;

    function onOpen(e: Event) {
      const { scope, tabId } = (e as CustomEvent<OpenEvent>).detail;
      if (tabId !== undefined && tabId !== myTabId) return;
      openWhenRestored(scope);
    }

    window.addEventListener('terminal:open', onOpen);
    return () => window.removeEventListener('terminal:open', onOpen);
  }, [openWhenRestored, disableExternalEvents, myTabId]);

  // terminal:focus is always listened for (not gated by disableExternalEvents)
  // because it's an intentional user action from TaskTerminalButton, not a broadcast
  useEffect(() => {
    function onFocus(e: Event) {
      const { sessionId, tabId } = (e as CustomEvent<TerminalFocusEvent>).detail;
      if (tabId !== undefined && tabId !== myTabId) return;
      pendingFocus.request(sessionId, dockviewApiRef.current);
    }

    window.addEventListener('terminal:focus', onFocus);
    return () => window.removeEventListener('terminal:focus', onFocus);
  }, [pendingFocus, myTabId]);

  // terminal:rename — intentional user action from the rail's expanded list
  // (double-click to edit), mirroring the dock tab's rename. Reuses
  // renameTerminal (optimistic local label update + persist via the API).
  useEffect(() => {
    function onRename(e: Event) {
      const { sessionId, newLabel, tabId } = (e as CustomEvent<TerminalRenameEvent>).detail;
      if (tabId !== undefined && tabId !== myTabId) return;
      renameTerminal(sessionId, newLabel);
    }

    window.addEventListener('terminal:rename', onRename);
    return () => window.removeEventListener('terminal:rename', onRename);
  }, [renameTerminal, myTabId]);

  // terminal:close — intentional user action from the rail's expanded list,
  // mirroring the dock tab's close button (and the ungated terminal:rename
  // handler above). Closing the panel triggers onDidRemovePanel →
  // cleanupTerminal (kills the session), so this is the identical close path
  // the tab uses. Not gated by disableExternalEvents: sessionId is globally
  // unique, so getPanel returns undefined (a no-op) on any manager that does
  // not own the session.
  useEffect(() => {
    function onClose(e: Event) {
      const { sessionId, tabId } = (e as CustomEvent<TerminalCloseEvent>).detail;
      if (tabId !== undefined && tabId !== myTabId) return;
      dockviewApiRef.current?.getPanel(sessionId)?.api.close();
    }

    window.addEventListener('terminal:close', onClose);
    return () => window.removeEventListener('terminal:close', onClose);
  }, [myTabId]);

  // terminal:reorder — the rail's drag-and-drop. Moving the dockview panel is
  // the only write: the rail's own order is republished from the dock's panel
  // order, so the list and the tab strip cannot drift apart.
  useEffect(() => {
    function onReorder(e: Event) {
      const { sessionId, targetSessionId, position, tabId } = (e as CustomEvent<TerminalReorderEvent>).detail;
      if (tabId !== undefined && tabId !== myTabId) return;
      const api = dockviewApiRef.current;
      if (!api) return;
      const panel = api.getPanel(sessionId);
      const target = api.getPanel(targetSessionId);
      if (!panel || !target || panel === target) return;
      const group = target.api.group;
      const panelIds = group.panels.map((p) => p.id);
      panel.api.moveTo({ group, index: reorderIndex(panelIds, sessionId, targetSessionId, position) });
    }

    window.addEventListener('terminal:reorder', onReorder);
    return () => window.removeEventListener('terminal:reorder', onReorder);
  }, [myTabId]);

  // terminal:group — the rail puts terminals into a group, takes them out, or
  // renames a group. Applied locally first; the server stores it and
  // broadcasts it to every other browser.
  useEffect(() => {
    function onGroup(e: Event) {
      const { sessionIds, group, tabId } = (e as CustomEvent<TerminalGroupEvent>).detail;
      if (tabId !== undefined && tabId !== myTabId) return;
      for (const sessionId of sessionIds) applyRailGroup(sessionId, group);
      authFetch('/api/terminal/sessions/group', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionIds, group }),
      })
        .then(async (res) => {
          if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
        })
        .catch((err: unknown) => console.error('Failed to save terminal group:', err));
    }

    window.addEventListener('terminal:group', onGroup);
    return () => window.removeEventListener('terminal:group', onGroup);
  }, [myTabId, applyRailGroup]);

  // Cross-browser session sync: when another browser creates a session for this groupKey,
  // fetch updated session list and add any new sessions as tabs
  useOnServerEvent('TERMINAL_SESSIONS_CHANGE', useCallback((payload) => {
    const scope = defaultScopeRef.current;
    if (!scope && !globalRef.current) return;
    // Project docks only react to their own groupKey; the global (Command
    // Center) dock reacts to every session so terminals opened in any project
    // show up here immediately.
    if (!globalRef.current && payload.groupKey && payload.groupKey !== scope?.groupKey) return;

    const api = dockviewApiRef.current;
    if (!api) return;

    if (payload.action === 'created') {
      // Skip if we already know this session (e.g. we created it ourselves)
      if (tabsRef.current.has(payload.sessionId)) return;

      // Debounce: many `created` events in quick succession collapse into one
      // list fetch that adds every still-missing session as a panel.
      if (sessionsSyncTimerRef.current) clearTimeout(sessionsSyncTimerRef.current);
      sessionsSyncTimerRef.current = setTimeout(() => {
        const liveApi = dockviewApiRef.current;
        const url = buildSessionsUrl();
        if (!liveApi || !url) return;
        authFetch(url)
          .then((res) => res.json())
          .then((data: { sessions: SessionListItem[] }) => {
            seedActivityStore(data.sessions);
            for (const s of dockSessions(data.sessions)) {
              if (!tabsRef.current.has(s.sessionId)) {
                const tab = sessionToTab(s, getFallbackGroupKey());
                tabsRef.current.set(s.sessionId, tab);
                liveApi.addPanel({
                  id: s.sessionId,
                  component: 'terminal',
                  tabComponent: 'terminal-tab',
                  title: s.scopeLabel,
                  params: { tab } satisfies TerminalPanelParams,
                  renderer: 'always',
                });
              }
            }
            pendingFocus.flush(liveApi);
          })
          .catch((err: unknown) => console.error('Failed to sync terminal sessions:', err));
      }, 150);
    } else if (payload.action === 'renamed' && payload.newLabel) {
      updateTabLabel(payload.sessionId, payload.newLabel);
    } else if (payload.action === 'regrouped') {
      applyRailGroup(payload.sessionId, payload.railGroup ?? null);
    } else if (payload.action === 'parked') {
      const parked = tabsRef.current.get(payload.sessionId);
      if (parked) commitTab(payload.sessionId, { ...parked, brief: payload.brief });
      handleStatusChange(payload.sessionId, 'dormant');
    } else if (payload.action === 'destroyed' && payload.reason === 'killed') {
      // Deliberate teardown (user kill in another browser / agent
      // terminal_close) — remove the tab instead of leaving it as 'exited'.
      const panel = api.getPanel(payload.sessionId);
      if (panel) api.removePanel(panel);
    }
    // 'destroyed' without reason (natural PTY exit) keeps the tab so its
    // final output stays readable — the WS exit event marks it exited.
    // 'attached'/'detached' are informational — no action needed
  }, [updateTabLabel, applyRailGroup, buildSessionsUrl, dockSessions, getFallbackGroupKey, pendingFocus, commitTab, handleStatusChange]));

  // needsAttention has no broadcast of its own — every hook event that can
  // change it (Notification sets it, Stop/UserPromptSubmit clear it, and the
  // ack path clears it) already drives this broadcast, so it's reused as the
  // "maybe changed, go check" signal. Narrowed to a 'waiting' state or a tab
  // that currently shows the mark, so an ordinary active/idle cycle doesn't
  // trigger a refetch.
  useOnServerEvent('TERMINAL_ACTIVITY_CHANGE', useCallback((payload) => {
    if (payload.state) applyServerActivity(payload.sessionId, payload.state);
    const existing = tabsRef.current.get(payload.sessionId);
    if (existing) {
      const reduced = reduceServerActivity(existing, payload);
      if (reduced) commitTab(payload.sessionId, reduced);
    }

    if (payload.state !== 'waiting' && !existing?.needsAttention) return;

    const url = buildSessionsUrl();
    if (!url) return;
    authFetch(url)
      .then((res) => res.json())
      .then((data: { sessions: SessionListItem[] }) => {
        const s = data.sessions.find((x) => x.sessionId === payload.sessionId);
        const current = tabsRef.current.get(payload.sessionId);
        if (!s || !current || current.needsAttention === s.needsAttention) return;
        commitTab(payload.sessionId, { ...current, needsAttention: s.needsAttention });
      })
      .catch((err: unknown) => console.error('Failed to refresh attention state:', err));
  }, [buildSessionsUrl, commitTab]));

  // Activity broadcasts sent while the events socket was down are lost, so
  // re-read the server state on every reconnect.
  useOnEventsConnect(useCallback(() => {
    const url = buildSessionsUrl();
    if (!url) return;
    authFetch(url)
      .then((res) => res.json())
      .then((data: { sessions: SessionListItem[] }) => {
        seedActivityStore(data.sessions);
        for (const s of data.sessions) {
          const current = tabsRef.current.get(s.sessionId);
          if (!current) continue;
          const activityState = s.activityState ?? 'idle';
          if (
            current.activityState === activityState &&
            current.sessionTitle === s.sessionTitle &&
            current.lastTurnEnd === s.lastTurnEnd &&
            current.needsAttention === s.needsAttention &&
            (current.orchestrator === true) === (s.orchestrator === true)
          ) {
            continue;
          }
          commitTab(s.sessionId, {
            ...current,
            activityState,
            sessionTitle: s.sessionTitle,
            lastTurnEnd: s.lastTurnEnd,
            needsAttention: s.needsAttention,
            orchestrator: s.orchestrator,
          });
        }
      })
      .catch((err: unknown) => console.error('Failed to resync terminal activity:', err));
  }, [buildSessionsUrl, commitTab]));

  useOnServerEvent('TERMINAL_WORKERS_CHANGE', useCallback((payload) => {
    const existing = tabsRef.current.get(payload.sessionId);
    if (!existing || (existing.orchestrator === true) === payload.orchestrator) return;
    commitTab(payload.sessionId, { ...existing, orchestrator: payload.orchestrator });
  }, [commitTab]));

  useOnServerEvent('TERMINAL_BRANCH_CHANGE', useCallback((payload) => {
    const existing = tabsRef.current.get(payload.sessionId);
    if (
      !existing ||
      (existing.scope.worktreeBranch === payload.worktreeBranch &&
        existing.scope.agentCwd === payload.trackedDir)
    )
      return;
    commitTab(payload.sessionId, {
      ...existing,
      scope: {
        ...existing.scope,
        worktreeBranch: payload.worktreeBranch,
        agentCwd: payload.trackedDir,
      },
    });
  }, [commitTab]));

  const handleDockviewReady = useCallback(
    (event: { api: DockviewApi }) => {
      const api = event.api;
      dockviewApiRef.current = api;

      api.onDidActivePanelChange(() => {
        broadcastActive();
        scheduleLayoutSave();
        bumpTabs();
      });
      api.onDidRemovePanel((panel) => {
        cleanupTerminal(panel.id);
        broadcastActive();
        scheduleLayoutSave();
        bumpTabs();
      });
      api.onDidAddPanel(() => {
        scheduleLayoutSave();
        bumpTabs();
      });
      api.onDidMovePanel(() => {
        scheduleLayoutSave();
        bumpTabs();
      });
      api.onDidAddGroup(() => scheduleLayoutSave());
      api.onDidRemoveGroup(() => scheduleLayoutSave());

      if (!globalRef.current && !defaultScopeRef.current?.workingDir) {
        markRestored(api);
        return;
      }

      const url = buildSessionsUrl();
      if (!url) {
        markRestored(api);
        return;
      }

      authFetch(url)
        .then((res) => {
          if (!res.ok) throw new Error(`Failed to fetch sessions: ${res.status}`);
          return res.json();
        })
        .then((data: { sessions: SessionListItem[] }) => {
          // StrictMode mounts dockview twice. The disposed dock's fetch resolves
          // first, and its flush would use up the pending focus.
          if (dockviewApiRef.current !== api) return;
          seedActivityStore(data.sessions);
          const sessions = dockSessions(data.sessions);
          const fallbackGroupKey = getFallbackGroupKey();
          const activeSessions = new Set(sessions.map((s) => s.sessionId));
          const sessionMap = new Map(sessions.map((s) => [s.sessionId, s]));

          // Global mode never persists layout (see scheduleLayoutSave), so build
          // the dock fresh from the server list rather than a stale saved layout.
          const savedLayout = globalRef.current ? null : loadLayout(getLayoutKey());
          if (savedLayout) {
            const savedPanelIds = Object.keys(savedLayout.panels);
            const allAlive = savedPanelIds.length > 0
              && savedPanelIds.every((id) => activeSessions.has(id));

            if (allAlive) {
              for (const [id, panel] of Object.entries(savedLayout.panels)) {
                const tab = sessionToTab(sessionMap.get(id)!, fallbackGroupKey);
                tabsRef.current.set(id, tab);
                panel.params = { tab } satisfies TerminalPanelParams;
              }

              try {
                restoringRef.current = true;
                api.fromJSON(savedLayout);
                restoringRef.current = false;

                const restoredIds = new Set(savedPanelIds);
                for (const s of sessions) {
                  if (!restoredIds.has(s.sessionId)) {
                    const tab = sessionToTab(s, fallbackGroupKey);
                    tabsRef.current.set(s.sessionId, tab);
                    api.addPanel({
                      id: s.sessionId,
                      component: 'terminal',
                      tabComponent: 'terminal-tab',
                      title: s.scopeLabel,
                      params: { tab } satisfies TerminalPanelParams,
                      renderer: 'always',
                    });
                  }
                }

                scheduleLayoutSave();
                pendingFocus.flush(api);
                markRestored(api);
                return;
              } catch (err) {
                restoringRef.current = false;
                console.error('Failed to restore terminal layout:', err);
                tabsRef.current.clear();
              }
            } else {
              clearLayout(getLayoutKey());
            }
          }

          for (const s of sessions) {
            if (tabsRef.current.has(s.sessionId)) continue;
            const tab = sessionToTab(s, fallbackGroupKey);
            tabsRef.current.set(s.sessionId, tab);
            api.addPanel({
              id: s.sessionId,
              component: 'terminal',
              tabComponent: 'terminal-tab',
              title: s.scopeLabel,
              params: { tab } satisfies TerminalPanelParams,
              renderer: 'always',
            });
          }
          pendingFocus.flush(api);
          markRestored(api);
        })
        .catch((err: unknown) => {
          console.error('Failed to restore terminal sessions:', err);
          if (dockviewApiRef.current === api) markRestored(api);
        });
    },
    [
      pendingFocus,
      broadcastActive,
      cleanupTerminal,
      scheduleLayoutSave,
      bumpTabs,
      buildSessionsUrl,
      dockSessions,
      getFallbackGroupKey,
      getLayoutKey,
      markRestored,
    ],
  );

  // Publish the live tab snapshot for the terminal rail whenever tabs or the
  // active panel change. Keyed by tab + scope and cleared on unmount so a scope
  // switch (or another tab on the same scope) doesn't leave a stale list.
  const railKey = publishKey ? terminalRailKey(myTabId, publishKey) : null;
  const visible = tabCtx?.isActive ?? true;
  useEffect(() => {
    if (!railKey) return;
    const api = dockviewApiRef.current;
    publishTerminalSessions(railKey, {
      tabs: orderTabsByPanelIds(api?.panels.map((p) => p.id) ?? [], tabsRef.current),
      activeId: api?.activePanel?.id ?? null,
      visible,
      commandCenter: global,
    });
  }, [railKey, tabsVersion, visible, global]);

  useEffect(() => {
    if (!railKey) return;
    return () => clearTerminalSessions(railKey);
  }, [railKey]);

  useEffect(
    () => () => {
      if (sessionsSyncTimerRef.current) clearTimeout(sessionsSyncTimerRef.current);
      // Saving from a disposed dockview writes a layout that restores to no panels.
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    },
    [],
  );

  const contextValue = useMemo<TerminalDockContextValue>(
    () => ({
      openTerminal,
      handleStatusChange,
      handleReady,
      handleOscTitle,
      renameTerminal,
      onCollapse,
      extraDropdownGroups,
      containerEnabled,
      defaultScope,
      global,
    }),
    [openTerminal, handleStatusChange, handleReady, handleOscTitle, renameTerminal, onCollapse, extraDropdownGroups, containerEnabled, defaultScope, global],
  );

  const dockviewRef = useRef<HTMLDivElement>(null);

  // Self-heal for dockview's always-rendered panel overlays. Dockview syncs
  // them via rAF-deferred DOM measurements, which can capture a degenerate box
  // while an ancestor is animating (e.g. the mobile sheet's slide-in) and never
  // correct it — the terminal is left as a small square until the host is
  // closed and reopened. A forced layout re-fires every panel's dimension
  // events unconditionally, making the overlays re-measure against the settled
  // DOM. Trigger it whenever an ancestor animation/transition ends or the root
  // box changes size (e.g. un-hidden by a project tab switch).
  useEffect(() => {
    const el = dockviewRef.current;
    if (!el) return;

    let rafId = 0;
    const heal = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = requestAnimationFrame(() => {
          const api = dockviewApiRef.current;
          const root = dockviewRef.current;
          if (!api || !root || root.clientWidth === 0 || root.clientHeight === 0) return;
          api.layout(root.clientWidth, root.clientHeight, true);
        });
      });
    };

    // Window-level capture listeners see every animation on the page; the
    // contains() check keeps the non-ancestor fast path O(1). Accepted over
    // threading a ref from each animated host (Sheet, panel wrapper) down here.
    // The cancel events matter: rapid open/close interrupts an animation,
    // which fires animationcancel/transitioncancel instead of the end events.
    const onAncestorSettled = (e: Event) => {
      if (e.target instanceof Node && e.target.contains(el)) heal();
    };
    const settleEvents = ['animationend', 'animationcancel', 'transitionend', 'transitioncancel'];
    for (const name of settleEvents) window.addEventListener(name, onAncestorSettled, true);
    const resizeObserver = new ResizeObserver(heal);
    resizeObserver.observe(el);

    return () => {
      cancelAnimationFrame(rafId);
      for (const name of settleEvents) window.removeEventListener(name, onAncestorSettled, true);
      resizeObserver.disconnect();
    };
  }, []);

  useEffect(() => {
    const container = dockviewRef.current;
    if (!container) return;

    const tabsContainer = container.querySelector<HTMLElement>('.dv-tabs-container');
    if (!tabsContainer) return;

    function onWheel(e: WheelEvent) {
      if (e.deltaY === 0) return;
      e.preventDefault();
      tabsContainer!.scrollLeft += e.deltaY;
    }

    tabsContainer.addEventListener('wheel', onWheel, { passive: false });
    return () => tabsContainer.removeEventListener('wheel', onWheel);
  }, []);

  // Deferred, because dockview marks the focused panel active after the focus event.
  const rememberFocusedAgent = useCallback(() => {
    setTimeout(() => {
      const activeId = dockviewApiRef.current?.activePanel?.id;
      const tab = activeId != null ? tabsRef.current.get(activeId) : undefined;
      if (tab?.scope.agentType) rememberAgentTerminal(tab.sessionId, tab.scope);
    }, 0);
  }, []);

  return (
    <TerminalDockContext.Provider value={contextValue}>
      <div className="contents" onFocus={rememberFocusedAgent}>
        <DockviewReact
          ref={dockviewRef}
          className="flex-1 min-h-0"
          theme={ENGY_THEME}
          components={COMPONENTS}
          tabComponents={TAB_COMPONENTS}
          watermarkComponent={TerminalDockWatermark}
          rightHeaderActionsComponent={TerminalDockActions}
          onReady={handleDockviewReady}
          disableFloatingGroups
          disableTabsOverflowList
          defaultRenderer="always"
          scrollbars="native"
        />
      </div>
    </TerminalDockContext.Provider>
  );
}
