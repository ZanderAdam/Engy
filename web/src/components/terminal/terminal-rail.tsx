'use client';

import { useRef, useState, type DragEvent } from 'react';
import {
  RiAddLine,
  RiArrowLeftSLine,
  RiArrowRightSLine,
  RiCloseLine,
  RiFolderLine,
  RiGitBranchLine,
  RiLayoutGridLine,
  RiListUnordered,
  RiPauseLine,
  RiTerminalLine,
} from '@remixicon/react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { Checkbox } from '@/components/ui/checkbox';
import { CloseTerminalDialog } from './close-terminal-dialog';
import { useCanHover } from '@/hooks/use-can-hover';
import { cn } from '@/lib/utils';
import { useTabId } from '@/components/tabs/tab-context';
import { useTerminalScope } from './use-terminal-scope';
import { useTerminalSessions, terminalRailKey } from './terminal-session-store';
import { useTerminalNumber } from './use-terminal-number';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { TerminalSessionLabel } from './terminal-session-label';
import { resolveTerminalName, resolveTerminalStatus } from './terminal-label';
import { TerminalNewMenuContent } from './terminal-new-menu';
import {
  useCommandCenterMode,
  setCommandCenterMode,
  COMMAND_CENTER_GROUP_KEY,
} from './command-center/use-command-center-mode';
import { cloneScopeForNewTerminal, newTaskProject } from './command-center/new-terminal-scope';
import { ProjectNewTaskButton } from './project-new-task-button';
import {
  getTerminalRailBoxStyle,
  type TerminalDropdownGroup,
  type TerminalScope,
  type TerminalRailGroup,
  type TerminalTab,
} from './types';
import type { TerminalWorktreeGroup } from './worktree-grouping';
import {
  orchestratorFirst,
  parkedRailSections,
  railGroupViewKey,
  railItems,
  railSections,
  splitParkedTabs,
  type TerminalRailGroupItem,
  type TerminalRailSection,
} from './rail-order';
import {
  planGroupHeaderDrop,
  planTerminalDrop,
  railDropZone,
  type RailDropPlan,
  type RailDropZone,
} from './rail-drop';
import {
  RailDropLine,
  TerminalRailGroupHeader,
  type RailDropHandlers,
} from './terminal-rail-group-header';
import { setWorktreeGrouping, useWorktreeGrouping } from './use-worktree-grouping';
import { setRailGroupCollapsed, useCollapsedRailGroups } from './use-collapsed-rail-groups';
import { CollapsibleRailGroup } from './collapsible-rail-group';
import { canParkTerminal, useParkSession } from './use-park-session';
import { randomId } from '@/lib/random-id';

function railButtonName(tab: TerminalTab): string {
  const status = resolveTerminalStatus(tab);
  const name = resolveTerminalName(tab);
  return status ? `${name}: ${status}` : name;
}

interface RailDragHandlers extends RailDropHandlers {
  draggable: boolean;
  onDragStart: (e: DragEvent<HTMLElement>) => void;
  onDragEnd: () => void;
}

interface RailDropTarget {
  id: string;
  zone: RailDropZone;
}

const NEW_GROUP_NAME = 'Group';

function groupDropId(groupId: string): string {
  return `group:${groupId}`;
}

// Dots mode stays focus-and-sort only: grouping happens in the expanded list.
function dropZoneAt(e: DragEvent<HTMLElement>, groupable: boolean): RailDropZone {
  const rect = e.currentTarget.getBoundingClientRect();
  const offsetY = e.clientY - rect.top;
  if (!groupable) return offsetY < rect.height / 2 ? 'before' : 'after';
  return railDropZone(offsetY, rect.height);
}

interface TerminalRailProps {
  // Collapse state of the terminal dock (owned by ThreePanelLayout). The rail
  // hosts the collapse control so the dock's controls + the rail share one
  // column.
  collapsed: boolean;
  setCollapsed: (collapsed: boolean) => void;
  // Same per-repo/worktree groups the dock's new-terminal menu uses, so the
  // rail's "+" offers the identical unified menu.
  extraDropdownGroups?: TerminalDropdownGroup[];
  containerEnabled?: boolean;
}

// Persistent rail of terminal status dots, immediately left of the terminal
// dock (so it lands at the screen edge when the dock collapses to zero width).
// Each dot is a filled box coloured by activity (idle/active/waiting/done);
// clicking it dispatches terminal:focus, which focuses the session and
// auto-expands the dock. The list toggle widens the rail into a labelled list
// that stays open until toggled (it does not close on outside clicks and
// survives dock collapse). A "+" opens a new terminal.
export function TerminalRail({
  collapsed,
  setCollapsed,
  extraDropdownGroups,
  containerEnabled,
}: TerminalRailProps) {
  const scope = useTerminalScope();
  const tabId = useTabId();
  const commandCenter = useCommandCenterMode();
  const { tabs, activeId } = useTerminalSessions(
    terminalRailKey(tabId, commandCenter ? COMMAND_CENTER_GROUP_KEY : scope.groupKey),
  );
  const [listExpanded, setListExpanded] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [closingTab, setClosingTab] = useState<TerminalTab | null>(null);
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<RailDropTarget | null>(null);
  const [parkedOpen, setParkedOpen] = useState(false);
  const parkSession = useParkSession();
  const draggingIdRef = useRef<string | null>(null);
  const byWorktree = useWorktreeGrouping();
  const collapsedGroups = useCollapsedRailGroups();
  const canHover = useCanHover();
  const sectionActionClass = cn(
    'mt-1 shrink-0 rounded-sm p-0.5 text-muted-foreground hover:bg-muted-foreground/20 hover:text-foreground',
    canHover ? 'opacity-0 group-hover/section:opacity-100' : 'opacity-100',
  );

  function focusSession(sessionId: string) {
    window.dispatchEvent(new CustomEvent('terminal:focus', { detail: { sessionId, tabId } }));
  }

  // Closing from the rail mirrors the dock tab's close: dispatch terminal:close
  // so the manager removes the dockview panel, triggering the same
  // onDidRemovePanel cleanup (which kills the session).
  function closeSession(sessionId: string) {
    window.dispatchEvent(new CustomEvent('terminal:close', { detail: { sessionId, tabId } }));
  }

  // The rail lives outside the dockview, so it opens terminals the same way the
  // manager's own controls do — by dispatching terminal:open (falling back to
  // the default scope for the plain "New Terminal" item). Split has no meaning
  // here (no reference panel), so it's omitted from the menu.
  function openTerminalFromRail(chosen?: TerminalScope) {
    window.dispatchEvent(
      new CustomEvent('terminal:open', { detail: { scope: chosen ?? scope, tabId } }),
    );
  }

  function commitRename(sessionId: string, value: string, currentLabel: string) {
    setEditingId(null);
    const trimmed = value.trim();
    if (trimmed && trimmed !== currentLabel) {
      window.dispatchEvent(
        new CustomEvent('terminal:rename', { detail: { sessionId, newLabel: trimmed, tabId } }),
      );
    }
  }

  const ctrlButton =
    'flex size-7 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground';

  const { liveTabs, parkedTabs } = splitParkedTabs(tabs);
  const sections = railSections(liveTabs, commandCenter, byWorktree, scope.groupKey);
  const parkedSections = parkedRailSections(parkedTabs, commandCenter, byWorktree, scope.groupKey);

  function setRailGroup(sessionIds: string[], group: TerminalRailGroup | null) {
    window.dispatchEvent(
      new CustomEvent('terminal:group', { detail: { sessionIds, group, tabId } }),
    );
  }

  function commitGroupRename(item: TerminalRailGroupItem, value: string | null) {
    setEditingGroupId(null);
    const name = value?.trim();
    if (!name || name === item.group.name) return;
    const members = tabs.filter((t) => t.railGroup?.id === item.group.id);
    setRailGroup(
      members.map((t) => t.sessionId),
      { id: item.group.id, name },
    );
  }

  // The rail only asks the dock to move the panel; the reordered list comes
  // back through the session store, so the list and the tab strip cannot drift
  // apart (see terminal:reorder in TerminalManager).
  function applyDropPlan(sessionId: string, plan: RailDropPlan) {
    if (plan.regroup) setRailGroup(plan.regroup.sessionIds, plan.regroup.group);
    if (plan.reorder) {
      window.dispatchEvent(
        new CustomEvent('terminal:reorder', { detail: { sessionId, ...plan.reorder, tabId } }),
      );
    }
  }

  function endDrag() {
    draggingIdRef.current = null;
    setDropTarget(null);
  }

  function dropHandlers(
    id: string,
    groupable: boolean,
    plan: (dragged: TerminalTab, zone: RailDropZone) => RailDropPlan,
  ): RailDropHandlers {
    return {
      onDragOver: (e) => {
        if (!draggingIdRef.current || draggingIdRef.current === id) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const zone = dropZoneAt(e, groupable);
        setDropTarget((current) =>
          current?.id === id && current.zone === zone ? current : { id, zone },
        );
      },
      onDragLeave: (e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setDropTarget((current) => (current?.id === id ? null : current));
      },
      onDrop: (e) => {
        e.preventDefault();
        const dragged = tabs.find((t) => t.sessionId === draggingIdRef.current);
        const zone = dropZoneAt(e, groupable);
        endDrag();
        if (dragged) applyDropPlan(dragged.sessionId, plan(dragged, zone));
      },
    };
  }

  function dragProps(tab: TerminalTab, groupable: boolean): RailDragHandlers {
    return {
      draggable: true,
      onDragStart: (e: DragEvent<HTMLElement>) => {
        draggingIdRef.current = tab.sessionId;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', tab.sessionId);
      },
      onDragEnd: endDrag,
      ...dropHandlers(tab.sessionId, groupable, (dragged, zone) =>
        planTerminalDrop(dragged, tab, zone, {
          byWorktree,
          newGroup: () => ({ id: randomId(), name: NEW_GROUP_NAME }),
        }),
      ),
    };
  }

  function dropZoneFor(id: string): RailDropZone | undefined {
    return dropTarget?.id === id ? dropTarget.zone : undefined;
  }

  function renderGroup(item: TerminalRailGroupItem) {
    const viewKey = railGroupViewKey(item);
    const collapsedGroup = collapsedGroups.includes(viewKey);
    const dropId = groupDropId(viewKey);
    return (
      <div key={dropId} className="flex flex-col gap-0.5">
        <TerminalRailGroupHeader
          group={item.group}
          count={item.tabs.length}
          collapsed={collapsedGroup}
          editing={editingGroupId === viewKey}
          dropZone={dropZoneFor(dropId)}
          dropHandlers={dropHandlers(dropId, true, (dragged, zone) =>
            planGroupHeaderDrop(dragged, item, zone, { byWorktree }),
          )}
          onToggle={() => setRailGroupCollapsed(viewKey, !collapsedGroup)}
          onStartRename={() => setEditingGroupId(viewKey)}
          onRename={(name) => commitGroupRename(item, name)}
        />
        {!collapsedGroup && (
          <div className="ml-3 flex flex-col gap-0.5 border-l border-border/60 pl-1">
            {item.tabs.map(renderExpandedRow)}
          </div>
        )}
      </div>
    );
  }

  function renderExpandedItems(groupTabs: TerminalTab[]) {
    return railItems(groupTabs).map((item) =>
      item.kind === 'group' ? renderGroup(item) : renderExpandedRow(item.tab),
    );
  }

  function renderDotItems(groupTabs: TerminalTab[]) {
    return railItems(groupTabs).flatMap((item) => {
      if (item.kind === 'terminal') return [renderDot(item.tab)];
      const viewKey = railGroupViewKey(item);
      return [
        <Tooltip key={groupDropId(viewKey)}>
          <TooltipTrigger asChild>
            <span
              className="flex size-5 items-center justify-center text-muted-foreground"
              aria-label={`Group ${item.group.name}`}
            >
              <RiFolderLine className="size-3" />
            </span>
          </TooltipTrigger>
          <TooltipContent side="left" className="text-xs">
            {item.group.name}
          </TooltipContent>
        </Tooltip>,
        ...(collapsedGroups.includes(viewKey) ? [] : item.tabs.map(renderDot)),
      ];
    });
  }

  function renderWorktreeGroup(
    group: TerminalWorktreeGroup,
    sectionKey: string,
    showHeader: boolean,
    dots: boolean,
  ) {
    const key = group.branch ?? '__default__';
    if (dots) {
      return (
        <div key={key} className="flex flex-col items-center gap-1.5">
          {showHeader && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span
                  className="flex size-5 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
                  aria-label={`Worktree ${group.label}`}
                >
                  <RiGitBranchLine className="size-3" />
                </span>
              </TooltipTrigger>
              <TooltipContent side="left" className="font-mono text-xs">
                {group.label}
              </TooltipContent>
            </Tooltip>
          )}
          {renderDotItems(group.tabs)}
        </div>
      );
    }
    if (!showHeader) {
      return (
        <div key={key} className="flex flex-col gap-0.5">
          {renderExpandedItems(group.tabs)}
        </div>
      );
    }
    const groupId = `${sectionKey}|${group.branch ?? ''}`;
    return (
      <CollapsibleRailGroup
        key={key}
        accessibleName={`worktree ${group.label}`}
        tabs={group.tabs}
        open={!collapsedGroups.includes(groupId)}
        onOpenChange={(open) => setRailGroupCollapsed(groupId, !open)}
        label={
          <>
            <RiGitBranchLine className="size-3 shrink-0" />
            <span className="truncate font-mono">{group.label}</span>
          </>
        }
        headerClassName="gap-1.5 pt-1 pb-0.5 text-[11px] font-medium text-muted-foreground"
        contentClassName="ml-3 flex flex-col gap-0.5 border-l border-border/60 pl-1"
      >
        {renderExpandedItems(group.tabs)}
      </CollapsibleRailGroup>
    );
  }

  function renderSection(section: TerminalRailSection, dots: boolean, parked = false) {
    const showWorktreeHeaders = section.worktreeGroups.length > 1;
    const worktreeGroups = orchestratorFirst(section.worktreeGroups).map((g) =>
      renderWorktreeGroup(g, section.key, showWorktreeHeaders, dots),
    );
    const fullLabel = section.workspaceSlug
      ? `${section.workspaceSlug} / ${section.projectLabel}`
      : section.projectLabel;
    const taskProject = newTaskProject(section.worktreeGroups);
    if (dots) {
      return (
        <div key={section.key} className="flex flex-col items-center gap-1.5">
          {section.projectLabel && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="block max-w-8 truncate text-[9px] font-semibold uppercase text-muted-foreground">
                  {section.projectLabel}
                </span>
              </TooltipTrigger>
              <TooltipContent side="left" className="text-xs">
                {fullLabel}
              </TooltipContent>
            </Tooltip>
          )}
          {worktreeGroups}
        </div>
      );
    }
    if (!section.projectLabel) {
      return (
        <div key={section.key} className="flex flex-col gap-0.5 pb-1">
          {worktreeGroups}
        </div>
      );
    }
    return (
      <CollapsibleRailGroup
        key={section.key}
        accessibleName={`project ${section.projectLabel}`}
        tabs={section.worktreeGroups.flatMap((g) => g.tabs)}
        open={!collapsedGroups.includes(section.key)}
        onOpenChange={(open) => setRailGroupCollapsed(section.key, !open)}
        label={
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="flex min-w-0 items-baseline gap-1 truncate">
                {section.workspaceSlug && (
                  <span className="max-w-[45%] shrink-0 truncate font-normal text-muted-foreground">
                    {section.workspaceSlug} /
                  </span>
                )}
                <span className="truncate">{section.projectLabel}</span>
              </span>
            </TooltipTrigger>
            <TooltipContent side="left">{fullLabel}</TooltipContent>
          </Tooltip>
        }
        headerClassName="pt-1.5 pb-0.5 text-xs font-semibold text-foreground/80"
        contentClassName="flex flex-col gap-0.5 pb-1"
        actions={
          section.isProject &&
          !parked && (
            <>
              {taskProject && (
                <ProjectNewTaskButton
                  project={taskProject}
                  projectLabel={section.projectLabel}
                  className={sectionActionClass}
                  iconClassName="size-3"
                  tooltipSide="left"
                />
              )}
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={() => {
                      const cloned = cloneScopeForNewTerminal(section.worktreeGroups);
                      if (cloned) openTerminalFromRail(cloned);
                    }}
                    aria-label={`New terminal in ${section.projectLabel}`}
                    className={sectionActionClass}
                  >
                    <RiAddLine className="size-3" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="left">New terminal in {section.projectLabel}</TooltipContent>
              </Tooltip>
            </>
          )
        }
      >
        {worktreeGroups}
      </CollapsibleRailGroup>
    );
  }

  function renderExpandedRow(tab: TerminalTab) {
    const renameSeed = resolveTerminalName(tab);
    return editingId === tab.sessionId ? (
      <input
        key={tab.sessionId}
        className="rounded-sm border border-border bg-transparent px-2 py-1.5 text-xs font-mono outline-none"
        defaultValue={renameSeed}
        autoFocus
        onKeyDown={(e) => {
          if (e.key === 'Enter') commitRename(tab.sessionId, e.currentTarget.value, renameSeed);
          else if (e.key === 'Escape') setEditingId(null);
        }}
        onBlur={(e) => commitRename(tab.sessionId, e.currentTarget.value, renameSeed)}
      />
    ) : (
      <div
        key={tab.sessionId}
        {...dragProps(tab, true)}
        className={cn(
          'group relative flex items-start rounded-sm hover:bg-muted',
          tab.sessionId === activeId && 'bg-muted',
          dropZoneFor(tab.sessionId) === 'into' && 'ring-1 ring-inset ring-primary',
        )}
      >
        <RailDropLine zone={dropZoneFor(tab.sessionId)} />
        <button
          type="button"
          onClick={() => focusSession(tab.sessionId)}
          onDoubleClick={() => setEditingId(tab.sessionId)}
          aria-current={tab.sessionId === activeId || undefined}
          title={tab.brief ?? 'Double-click to rename'}
          className="flex min-w-0 flex-1 items-start px-2 py-1.5 text-left text-xs"
        >
          <TerminalSessionLabel tab={tab} iconBox />
        </button>
        {canParkTerminal(tab) && (
          <button
            type="button"
            onClick={() => parkSession(tab.sessionId)}
            aria-label={`Park terminal ${tab.scope.scopeLabel}`}
            title="Park: stop the agent and keep the tab"
            className={cn(
              'mt-1 shrink-0 rounded-sm p-0.5 text-muted-foreground hover:bg-muted-foreground/20 hover:text-foreground',
              canHover ? 'opacity-0 group-hover:opacity-100' : 'opacity-100',
            )}
          >
            <RiPauseLine className="size-3" />
          </button>
        )}
        <button
          type="button"
          onClick={() => setClosingTab(tab)}
          aria-label={`Close terminal ${tab.scope.scopeLabel}`}
          className={cn(
            'mr-1 mt-1 shrink-0 rounded-sm p-0.5 text-muted-foreground hover:bg-muted-foreground/20 hover:text-foreground',
            canHover ? 'opacity-0 group-hover:opacity-100' : 'opacity-100',
          )}
        >
          <RiCloseLine className="size-3" />
        </button>
      </div>
    );
  }

  function renderParkedList() {
    if (parkedTabs.length === 0) return null;
    return (
      <div className="mt-auto pt-1">
        <CollapsibleRailGroup
          accessibleName="parked terminals"
          tabs={parkedTabs}
          open={parkedOpen}
          onOpenChange={setParkedOpen}
          label={
            <>
              <RiPauseLine className="size-3 shrink-0" />
              <span className="truncate">Parked</span>
            </>
          }
          headerClassName="gap-1.5 pt-1 pb-0.5 text-[11px] font-medium text-muted-foreground"
          contentClassName="ml-3 flex flex-col gap-0.5 border-l border-border/60 pl-1"
        >
          {parkedSections.map((section) => renderSection(section, false, true))}
        </CollapsibleRailGroup>
      </div>
    );
  }

  function renderParkedDots() {
    if (parkedTabs.length === 0) return null;
    return (
      <div className="mt-auto flex flex-col items-center gap-1.5">
        {parkedOpen && parkedSections.map((section) => renderSection(section, true, true))}
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={() => setParkedOpen(!parkedOpen)}
              aria-label={`${parkedOpen ? 'Hide' : 'Show'} ${parkedTabs.length} parked terminals`}
              aria-expanded={parkedOpen}
              className="flex size-6 items-center justify-center rounded-[5px] text-[11px] tabular-nums text-muted-foreground hover:bg-muted"
            >
              {parkedOpen ? <RiPauseLine className="size-3" /> : parkedTabs.length}
            </button>
          </TooltipTrigger>
          <TooltipContent side="left" className="text-xs">
            Parked
          </TooltipContent>
        </Tooltip>
      </div>
    );
  }

  function renderDot(tab: TerminalTab) {
    return (
      <TerminalRailDot
        key={tab.sessionId}
        tab={tab}
        active={tab.sessionId === activeId}
        dropZone={dropZoneFor(tab.sessionId)}
        dragProps={dragProps(tab, false)}
        onFocus={() => focusSession(tab.sessionId)}
      />
    );
  }

  return (
    <TooltipProvider delayDuration={300}>
      <div
        className={cn(
          'flex shrink-0 flex-col gap-1.5 border-l border-border bg-background py-1.5 transition-[width] duration-200 ease-in-out',
          listExpanded ? 'w-60' : 'w-10 items-center',
        )}
      >
        {/* Controls — vertical icons when narrow, a header row when expanded. */}
        <div
          className={cn(
            'flex gap-1',
            listExpanded ? 'flex-row items-center px-1' : 'flex-col items-center',
          )}
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={() => setCollapsed(!collapsed)}
                aria-label={collapsed ? 'Show terminal panel' : 'Collapse terminal panel'}
                className={ctrlButton}
              >
                {collapsed ? (
                  <RiArrowLeftSLine className="size-4" />
                ) : (
                  <RiArrowRightSLine className="size-4" />
                )}
              </button>
            </TooltipTrigger>
            <TooltipContent side="left">
              {collapsed ? 'Show panel' : 'Collapse panel'}
            </TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={() => {
                  const next = !commandCenter;
                  setCommandCenterMode(next);
                  if (next) setCollapsed(false);
                }}
                aria-label="Command Center — all terminals"
                aria-pressed={commandCenter}
                className={cn(ctrlButton, commandCenter && 'bg-muted text-foreground')}
              >
                <RiLayoutGridLine className="size-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="left">
              {commandCenter ? 'Exit Command Center' : 'Command Center — all terminals'}
            </TooltipContent>
          </Tooltip>

          {commandCenter ? (
            // The generic "+" is scoped to the CURRENT project, which would
            // silently bypass the Command Center's per-project creation —
            // disable it and point at the project groups' own "+" instead.
            <Tooltip>
              <TooltipTrigger asChild>
                {/* Disabled buttons swallow pointer events; the span keeps the
                    tooltip hoverable. */}
                <span className="inline-flex">
                  <button
                    type="button"
                    disabled
                    aria-label="New terminal (disabled in Command Center)"
                    className={cn(
                      ctrlButton,
                      'opacity-40 hover:bg-transparent hover:text-muted-foreground',
                    )}
                  >
                    <RiAddLine className="size-3.5" />
                  </button>
                </span>
              </TooltipTrigger>
              <TooltipContent side="left">
                In Command Center, use a project group&apos;s + in the expanded list
              </TooltipContent>
            </Tooltip>
          ) : (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="New terminal"
                  title="New terminal"
                  className={ctrlButton}
                >
                  <RiAddLine className="size-3.5" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                side="left"
                align="start"
                className="max-h-[70vh] overflow-y-auto"
              >
                <TerminalNewMenuContent
                  openTerminal={openTerminalFromRail}
                  extraDropdownGroups={extraDropdownGroups}
                  containerEnabled={containerEnabled}
                  defaultScope={scope}
                />
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={() => setListExpanded((v) => !v)}
                aria-label={listExpanded ? 'Collapse terminal list' : 'Expand terminal list'}
                aria-expanded={listExpanded}
                className={cn(ctrlButton, listExpanded && 'bg-muted text-foreground')}
              >
                <RiListUnordered className="size-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="left">Terminal list</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <span className="flex size-7 items-center justify-center">
                <Checkbox
                  checked={byWorktree}
                  onCheckedChange={(checked) => setWorktreeGrouping(checked === true)}
                  aria-label="Group terminals by worktree"
                />
              </span>
            </TooltipTrigger>
            <TooltipContent side="left">Group by worktree</TooltipContent>
          </Tooltip>
        </div>

        {/* Sessions — colour-coded dots when narrow, labelled rows when
            expanded. Grouped by worktree, and by project in Command Center mode. */}
        {listExpanded ? (
          <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1">
            {tabs.length === 0 ? (
              <p className="px-2 py-1.5 text-[11px] text-muted-foreground">No terminals</p>
            ) : (
              sections.map((section) => renderSection(section, false))
            )}
            {renderParkedList()}
          </div>
        ) : (
          <>
            {sections.map((section) => renderSection(section, true))}
            {renderParkedDots()}
          </>
        )}
      </div>

      <CloseTerminalDialog
        open={closingTab !== null}
        onOpenChange={(open) => {
          if (!open) setClosingTab(null);
        }}
        label={closingTab?.scope.scopeLabel ?? ''}
        onConfirm={() => closeSession(closingTab!.sessionId)}
      />
    </TooltipProvider>
  );
}

// A dot is its own component so it can call useTerminalNumber — the same
// hook the expanded list gets its number from via TerminalSessionLabel. The
// collapsed dot swaps the glyph for the number rather than adding a badge:
// the glyph is identical on every dot, so it carries nothing the number does
// not.
function TerminalRailDot({
  tab,
  active,
  dropZone,
  dragProps,
  onFocus,
}: {
  tab: TerminalTab;
  active: boolean;
  dropZone: RailDropZone | undefined;
  dragProps: RailDragHandlers;
  onFocus: () => void;
}) {
  const terminalNumber = useTerminalNumber(tab.sessionId);
  const spoken = terminalNumber === null ? '' : `${terminalNumber} `;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onFocus}
          {...dragProps}
          aria-label={`Focus terminal ${spoken}${railButtonName(tab)}`}
          aria-current={active || undefined}
          className={cn(
            'relative flex size-6 items-center justify-center rounded-[5px] transition-colors',
            getTerminalRailBoxStyle(tab),
            active && 'ring-1 ring-inset ring-foreground/60',
          )}
        >
          <RailDropLine zone={dropZone} />
          {terminalNumber === null ? (
            <RiTerminalLine className="size-3" />
          ) : (
            <span className="text-[11px] font-medium tabular-nums">{terminalNumber}</span>
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent side="left" className="max-w-72">
        <TerminalSessionLabel tab={tab} />
        {tab.brief && <p className="pt-1 text-xs">{tab.brief}</p>}
      </TooltipContent>
    </Tooltip>
  );
}
