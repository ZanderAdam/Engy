'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  RiAddLine,
  RiArrowDownSLine,
  RiArrowRightSLine,
  RiCloseLine,
  RiTaskLine,
} from '@remixicon/react';
import { toast } from 'sonner';
import { MobileIdentityBar } from '@/components/layout/mobile-identity-bar';
import {
  MobileOverlayProvider,
  useOptionalMobileOverlay,
} from '@/components/layout/mobile-overlay-context';
import { useSettledWhenOpen } from '@/components/layout/mobile-terminal-sheet';
import { useOptionalTab } from '@/components/tabs/tab-context';
import { useRequestNewTask } from '@/components/projects/new-task-request';
import { ThreePanelLayout } from '@/components/layout/three-panel-layout';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { useAllTerminals } from '@/hooks/use-all-terminals';
import { useCanHover } from '@/hooks/use-can-hover';
import { useNow } from '@/hooks/use-now';
import { useIsMobile } from '@/hooks/use-mobile';
import { formatRelativeTime } from '@/lib/relative-time';
import { trpc } from '@/lib/trpc';
import { cn } from '@/lib/utils';
import { CloseTerminalDialog } from './close-terminal-dialog';
import { COMMAND_CENTER_GROUP_KEY } from './group-key';
import { sessionToTab, type SessionListItem } from './session-to-tab';
import {
  buildBoardRows,
  cardDetails,
  isBoardSession,
  projectColor,
  BOARD_STATUS_STYLES,
  BOARD_STATUSES,
  boardStatusOf,
  type BoardProject,
  type BoardRow,
} from './terminal-board-model';
import { resolveTerminalName, resolveTerminalStatus } from './terminal-label';
import { TerminalManager } from './terminal-manager';
import {
  terminalOrdinal,
  useActiveTerminalId,
  useNumberedTerminals,
} from './terminal-session-store';
import type { TerminalScope } from './types';
import { setBoardLaneCollapsed, useCollapsedBoardLanes } from './use-collapsed-board-lanes';
import { useSessionBranch } from './use-session-branch';
import { useSendToTerminal } from './use-send-to-terminal';
import { useSideDock } from './use-side-dock';
import { isResolvedTerminalScope, useProjectTerminalScope } from './use-terminal-scope';
import { SessionQuestionButton } from '@/components/questions/session-question-button';

const DOCK_CONFIG = {
  defaultWidth: 640,
  minWidth: 320,
  storageKey: 'engy-terminals-dock-width',
} as const;

const TITLE = 'Command Center';

function useBoardProjects(): BoardProject[] | undefined {
  const { data: workspaces } = trpc.workspace.list.useQuery();
  const projectQueries = trpc.useQueries((t) =>
    (workspaces ?? []).map((w) => t.project.list({ workspaceId: w.id })),
  );
  if (!workspaces || !projectQueries.every((q) => q.data)) return undefined;
  return workspaces.flatMap((workspace, i) =>
    [...(projectQueries[i].data ?? [])]
      .sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
      .map((project) => ({
        workspaceSlug: workspace.slug,
        workspaceName: workspace.name,
        projectSlug: project.slug,
        projectName: project.name,
        isDefault: project.isDefault,
      })),
  );
}

function CardTime({ at }: { at: number }) {
  const now = useNow(30_000);
  const date = new Date(at);
  return (
    <time
      dateTime={date.toISOString()}
      title={date.toLocaleString()}
      className="shrink-0 text-[10px] text-muted-foreground"
    >
      {formatRelativeTime(at, now)}
    </time>
  );
}

function BoardCard({
  session,
  number,
  selected,
  onOpen,
  onClose,
}: {
  session: SessionListItem;
  number: number | null;
  selected: boolean;
  onOpen: (session: SessionListItem) => void;
  onClose: (session: SessionListItem) => void;
}) {
  const tab = sessionToTab(session, '');
  const name = resolveTerminalName(tab);
  const status = resolveTerminalStatus(tab);
  const { branch } = useSessionBranch(tab.scope);
  const boardStatus = boardStatusOf(session);
  const style = BOARD_STATUS_STYLES[boardStatus];
  const { at, context } = cardDetails(session, boardStatus);
  const canHover = useCanHover();
  return (
    <div className="group/card relative flex min-w-0">
      <button
        type="button"
        onClick={() => onOpen(session)}
        aria-current={selected || undefined}
        aria-label={`${number === null ? 'Terminal' : `Terminal ${number}`}: ${name}, ${style.label}`}
        title={[name, status, branch, context].filter(Boolean).join('\n')}
        className={cn(
          'flex min-w-0 flex-1 flex-col gap-1 border bg-card p-2 text-left hover:bg-muted/50',
          style.border,
          style.motion,
          selected && 'bg-muted ring-2 ring-inset ring-primary hover:bg-muted',
        )}
      >
        <span className="flex items-center gap-1.5 pr-5">
          <span
            className={cn(
              'flex h-5 min-w-5 shrink-0 items-center justify-center rounded-[5px] px-1 text-[10px] font-semibold tabular-nums',
              style.badge,
            )}
            aria-hidden
          >
            {number ?? '·'}
          </span>
          <span className="min-w-0 flex-1 truncate text-xs font-semibold">{name}</span>
          {at !== null && <CardTime at={at} />}
        </span>
        {status && <span className="truncate text-[11px] text-foreground/80">{status}</span>}
        {branch && (
          <span className="truncate font-mono text-[10px] text-muted-foreground">{branch}</span>
        )}
        {context && (
          <span
            className={cn(
              'truncate text-[11px]',
              boardStatus === 'needs' && 'text-amber-400',
              boardStatus === 'error' && 'text-destructive',
              boardStatus !== 'needs' && boardStatus !== 'error' && 'text-muted-foreground',
            )}
          >
            {context}
          </span>
        )}
      </button>
      <button
        type="button"
        aria-label={`Close ${name}`}
        title="Close terminal"
        onClick={() => onClose(session)}
        className={cn(
          'absolute right-1.5 top-2 rounded-sm p-0.5 text-muted-foreground hover:bg-muted-foreground/20 hover:text-foreground focus-visible:opacity-100',
          canHover && 'opacity-0 group-hover/card:opacity-100',
        )}
      >
        <RiCloseLine className="size-3.5" />
      </button>
      <SessionQuestionButton
        sessionId={session.sessionId}
        className="absolute bottom-1.5 right-1.5 bg-card"
      />
    </div>
  );
}

const ROW_ACTION_CLASS =
  'flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground disabled:opacity-50';

function BoardRowActions({
  row,
  onNewTerminal,
}: {
  row: BoardRow;
  onNewTerminal: (scope: TerminalScope) => void;
}) {
  const scope = useProjectTerminalScope(row.workspaceSlug, row.projectSlug);
  const requestNewTask = useRequestNewTask();
  const { projectId } = scope;
  return (
    <span className="ml-auto flex items-center gap-3">
      <button
        type="button"
        aria-label={`New task in ${row.label}`}
        disabled={projectId === undefined}
        onClick={() => projectId !== undefined && requestNewTask(projectId)}
        className={ROW_ACTION_CLASS}
      >
        <RiTaskLine className="size-3" />
        New task
      </button>
      <button
        type="button"
        aria-label={`New terminal in ${row.label}`}
        disabled={!isResolvedTerminalScope(scope)}
        onClick={() => onNewTerminal(scope)}
        className={ROW_ACTION_CLASS}
      >
        <RiAddLine className="size-3" />
        New terminal
      </button>
    </span>
  );
}

function BoardLane({
  row,
  collapsed,
  numberOf,
  selectedId,
  onOpen,
  onClose,
  onNewTerminal,
}: {
  row: BoardRow;
  collapsed: boolean;
  numberOf: (sessionId: string) => number | null;
  selectedId: string | null;
  onOpen: (session: SessionListItem) => void;
  onClose: (session: SessionListItem) => void;
  onNewTerminal: (scope: TerminalScope) => void;
}) {
  const count = row.sessions.length;
  const Chevron = collapsed ? RiArrowRightSLine : RiArrowDownSLine;
  return (
    <section
      aria-label={row.label}
      className={cn('border border-l-2 border-border bg-background', projectColor(row.key).border)}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2 py-2">
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${row.label}`}
          onClick={() => setBoardLaneCollapsed(row.key, !collapsed)}
          className="flex min-w-0 items-center gap-1.5 text-xs font-semibold"
        >
          <Chevron className="size-4 shrink-0 text-muted-foreground" />
          <span className={cn('size-2.5 shrink-0', projectColor(row.key).swatch)} aria-hidden />
          <span className="truncate">{row.label}</span>
        </button>
        <span className="text-[11px] text-muted-foreground">
          {count} {count === 1 ? 'terminal' : 'terminals'}
        </span>
        {row.needsCount > 0 && (
          <span className="text-[11px] font-semibold text-amber-400">
            {row.needsCount} waiting on you
          </span>
        )}
        <BoardRowActions row={row} onNewTerminal={onNewTerminal} />
      </div>
      {!collapsed && (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-2 px-2 pb-2">
          {row.sessions.map((session) => (
            <BoardCard
              key={session.sessionId}
              session={session}
              number={numberOf(session.sessionId)}
              selected={session.sessionId === selectedId}
              onOpen={onOpen}
              onClose={onClose}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function StatusLegend() {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
      {BOARD_STATUSES.map((status) => (
        <span key={status} className="flex items-center gap-1">
          <span
            className={cn('h-2.5 w-3.5 border', BOARD_STATUS_STYLES[status].border)}
            aria-hidden
          />
          {BOARD_STATUS_STYLES[status].label}
        </span>
      ))}
    </div>
  );
}

interface BoardProps {
  rows: BoardRow[];
  numberOf: (sessionId: string) => number | null;
  selectedId: string | null;
  onOpen: (session: SessionListItem) => void;
  onClose: (session: SessionListItem) => void;
  onNewTerminal: (scope: TerminalScope) => void;
}

function Board({ rows, numberOf, selectedId, onOpen, onClose, onNewTerminal }: BoardProps) {
  const collapsedLanes = useCollapsedBoardLanes();
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h1 className="text-sm font-semibold">{TITLE}</h1>
        <StatusLegend />
      </div>
      {rows.map((row) => (
        <BoardLane
          key={row.key}
          row={row}
          collapsed={collapsedLanes.includes(row.key)}
          numberOf={numberOf}
          selectedId={selectedId}
          onOpen={onOpen}
          onClose={onClose}
          onNewTerminal={onNewTerminal}
        />
      ))}
    </div>
  );
}

function BoardContent({ rows, ...props }: Omit<BoardProps, 'rows'> & { rows: BoardRow[] | null }) {
  return (
    <div className="min-h-0 flex-1 overflow-auto p-4">
      {!rows && <p className="text-xs text-muted-foreground">Loading terminals…</p>}
      {rows && rows.length === 0 && (
        <p className="text-xs text-muted-foreground">
          No live terminals. Start one from a project page.
        </p>
      )}
      {rows && rows.length > 0 && <Board rows={rows} {...props} />}
    </div>
  );
}

function MobileDockSheet({
  open,
  hidden,
  onClose,
  onMounted,
}: {
  open: boolean;
  hidden: boolean;
  onClose: () => void;
  onMounted: () => void;
}) {
  const headerOffset = `${useOptionalMobileOverlay()?.headerHeight ?? 0}px`;
  const contentRef = useRef<HTMLDivElement>(null);
  const settled = useSettledWhenOpen(open, contentRef);
  const mounted = open && settled;

  useEffect(() => {
    if (!mounted) return;
    const id = setTimeout(onMounted, 0);
    return () => clearTimeout(id);
  }, [mounted, onMounted]);

  return (
    <Sheet open={open} modal={false} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        side="right"
        className={cn(
          'flex h-auto w-full flex-col gap-0 border-l border-border bg-background p-0',
          hidden && 'hidden',
        )}
        showCloseButton={false}
        style={{ top: headerOffset }}
        overlayStyle={{ top: headerOffset, display: hidden ? 'none' : undefined }}
        onInteractOutside={(e) => e.preventDefault()}
        onEscapeKeyDown={(e) => hidden && e.preventDefault()}
      >
        <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-2">
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close terminals">
            <RiArrowRightSLine className="size-4" />
          </Button>
          <SheetTitle className="text-xs text-muted-foreground">{TITLE}</SheetTitle>
        </div>
        <div ref={contentRef} className="flex min-h-0 flex-1 bg-[#0a0a0a]">
          {mounted && (
            <TerminalManager
              global
              hideDormant
              publishKey={COMMAND_CENTER_GROUP_KEY}
              onCollapse={onClose}
            />
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

export function TerminalBoardPage() {
  const isMobile = useIsMobile();
  const isTabActive = useOptionalTab()?.isActive ?? true;
  const sessions = useAllTerminals();
  const projects = useBoardProjects();
  const numbered = useNumberedTerminals();
  const activeTerminalId = useActiveTerminalId();
  const liveSessions = useMemo(() => sessions?.filter(isBoardSession), [sessions]);
  const { focusTerminal, openNewTerminal } = useSendToTerminal();
  const {
    collapsed: dockCollapsed,
    setCollapsed: setDockCollapsed,
    runInDock,
    markMounted,
  } = useSideDock({ waitForMount: isMobile });
  const collapseDock = useCallback(() => setDockCollapsed(true), [setDockCollapsed]);
  const [closingSession, setClosingSession] = useState<SessionListItem | null>(null);
  const closeSession = trpc.terminal.closeSession.useMutation({
    onError: (err) => toast.error(err.message),
  });
  const revealDock = useCallback(() => setDockCollapsed(false), [setDockCollapsed]);

  const rows = useMemo(
    () =>
      projects && liveSessions
        ? buildBoardRows(
            projects,
            liveSessions,
            numbered.map((tab) => tab.sessionId),
          )
        : null,
    [projects, liveSessions, numbered],
  );

  // The rail's numbers while the dock lists the terminals (a terminal in a collapsed rail
  // group has none), else the board's own order: the mobile dock mounts only when open.
  const numberOf = useMemo(() => {
    if (numbered.length > 0) return (id: string) => terminalOrdinal(numbered, id);
    const boardOrder = (rows ?? []).flatMap((row) => row.sessions.map((s) => s.sessionId));
    return (id: string) => boardOrder.indexOf(id) + 1;
  }, [rows, numbered]);

  const openSession = (session: SessionListItem) =>
    runInDock(() => focusTerminal(session.sessionId));
  const newTerminal = (scope: TerminalScope) => runInDock(() => openNewTerminal(scope));

  const content = (
    <>
      <BoardContent
        rows={rows}
        numberOf={numberOf}
        selectedId={activeTerminalId}
        onOpen={openSession}
        onClose={setClosingSession}
        onNewTerminal={newTerminal}
      />
      <CloseTerminalDialog
        open={closingSession !== null}
        onOpenChange={(open) => {
          if (!open) setClosingSession(null);
        }}
        label={closingSession ? resolveTerminalName(sessionToTab(closingSession, '')) : ''}
        onConfirm={() => closeSession.mutate({ sessionId: closingSession!.sessionId })}
      />
    </>
  );

  if (isMobile) {
    return (
      <MobileOverlayProvider>
        <div className="flex min-h-0 flex-1 flex-col">
          <MobileIdentityBar />
          {content}
          <MobileDockSheet
            open={!dockCollapsed}
            hidden={!isTabActive}
            onClose={collapseDock}
            onMounted={markMounted}
          />
        </div>
      </MobileOverlayProvider>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ThreePanelLayout
        className="min-h-0 flex-1"
        right={DOCK_CONFIG}
        rightCollapsed={dockCollapsed}
        onRightCollapsedChange={setDockCollapsed}
        rightShortcut="toggleTerminal"
        rightMaximizeShortcut="toggleTerminalMaximize"
        centerContent={content}
        rightContent={
          <div className="flex min-h-0 flex-1 flex-col bg-[#0a0a0a]">
            <TerminalManager
              global
              hideDormant
              publishKey={COMMAND_CENTER_GROUP_KEY}
              onCollapse={collapseDock}
              onReveal={revealDock}
            />
          </div>
        }
      />
    </div>
  );
}
