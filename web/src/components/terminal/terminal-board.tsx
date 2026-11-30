'use client';

import { useCallback, useMemo, useState } from 'react';
import { RiAddLine, RiArrowRightSLine } from '@remixicon/react';
import { MobileIdentityBar } from '@/components/layout/mobile-identity-bar';
import { ThreePanelLayout } from '@/components/layout/three-panel-layout';
import { CollapsedLaneRail } from '@/components/projects/task-views/collapsed-lane-rail';
import { useAllTerminals } from '@/hooks/use-all-terminals';
import { useIsMobile } from '@/hooks/use-mobile';
import { trpc } from '@/lib/trpc';
import { cn } from '@/lib/utils';
import { sessionToTab, type SessionListItem } from './session-to-tab';
import {
  buildBoardRows,
  cardDetails,
  countByColumn,
  isBoardSession,
  isColumnCollapsed,
  projectColor,
  TERMINAL_COLUMN_DOT_COLORS,
  TERMINAL_COLUMN_LABELS,
  TERMINAL_COLUMNS,
  type BoardProject,
  type BoardRow,
  type ColumnCollapseOverrides,
  type TerminalColumn,
} from './terminal-board-model';
import { resolveTerminalLabel } from './terminal-label';
import { TerminalManager } from './terminal-manager';
import type { TerminalScope } from './types';
import { useHeldTerminalColumns } from './use-held-terminal-columns';
import { useSendToTerminal } from './use-send-to-terminal';
import { useSideDock } from './use-side-dock';
import { isResolvedTerminalScope, useProjectTerminalScope } from './use-terminal-scope';

const DOCK_CONFIG = {
  defaultWidth: 640,
  minWidth: 320,
  maxWidth: 1200,
  storageKey: 'engy-terminals-dock-width',
} as const;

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
        archived: project.status === 'archived',
      })),
  );
}

function BoardCard({
  session,
  column,
  borderClass,
  onOpen,
}: {
  session: SessionListItem;
  column: TerminalColumn;
  borderClass: string;
  onOpen: (session: SessionListItem) => void;
}) {
  const tab = sessionToTab(session, '');
  const label = resolveTerminalLabel(tab.scope, tab.oscTitle);
  const { time, context } = cardDetails(session, column, label);
  return (
    <button
      type="button"
      onClick={() => onOpen(session)}
      title={session.worktreeBranch ? `${label} (${session.worktreeBranch})` : label}
      className={cn(
        'flex w-full flex-col gap-1 border border-l-2 border-border bg-card p-2 text-left hover:bg-muted/50',
        borderClass,
      )}
    >
      <span className="flex items-center gap-1.5">
        <span
          className={cn('size-2 shrink-0 rounded-full', TERMINAL_COLUMN_DOT_COLORS[column])}
          aria-hidden
        />
        <span className="min-w-0 flex-1 truncate text-xs font-semibold">{label}</span>
        {time && <span className="shrink-0 text-[10px] text-muted-foreground">{time}</span>}
      </span>
      {context && (
        <span
          className={cn(
            'truncate text-[11px]',
            column === 'needs' && 'text-amber-400',
            column === 'error' && 'text-red-400',
            (column === 'running' || column === 'done') && 'text-muted-foreground',
          )}
        >
          {context}
        </span>
      )}
    </button>
  );
}

function NewTerminalButton({
  row,
  onNewTerminal,
}: {
  row: BoardRow;
  onNewTerminal: (scope: TerminalScope) => void;
}) {
  const scope = useProjectTerminalScope(row.workspaceSlug, row.projectSlug);
  return (
    <button
      type="button"
      aria-label={`New terminal in ${row.label}`}
      disabled={!isResolvedTerminalScope(scope)}
      onClick={() => onNewTerminal(scope)}
      className="mt-1 flex w-fit items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground disabled:opacity-50"
    >
      <RiAddLine className="size-3" />
      New terminal
    </button>
  );
}

function RowHeader({
  row,
  onNewTerminal,
  style,
}: {
  row: BoardRow;
  onNewTerminal: (scope: TerminalScope) => void;
  style?: React.CSSProperties;
}) {
  return (
    <div role="rowheader" className="flex flex-col gap-1 bg-background p-3" style={style}>
      <span className="flex items-center gap-2 text-xs font-semibold">
        <span className={cn('size-2.5 shrink-0', projectColor(row.key).swatch)} aria-hidden />
        <span className="truncate">{row.label}</span>
      </span>
      <span className="text-[11px] text-muted-foreground">
        {row.sessionCount} {row.sessionCount === 1 ? 'terminal' : 'terminals'}
      </span>
      <NewTerminalButton row={row} onNewTerminal={onNewTerminal} />
    </div>
  );
}

function ColumnHeading({ column, count }: { column: TerminalColumn; count: number }) {
  return (
    <span
      className={cn(
        'flex items-center gap-2 text-[11px] uppercase tracking-wide',
        column === 'needs' && count > 0 ? 'text-amber-400' : 'text-muted-foreground',
      )}
    >
      <span className={cn('size-2 rounded-full', TERMINAL_COLUMN_DOT_COLORS[column])} aria-hidden />
      {TERMINAL_COLUMN_LABELS[column]}
      <span className="text-muted-foreground">{count}</span>
    </span>
  );
}

interface BoardProps {
  rows: BoardRow[];
  onOpen: (session: SessionListItem) => void;
  onNewTerminal: (scope: TerminalScope) => void;
}

function gridCell(row: number, column: number, rowSpan = 1): React.CSSProperties {
  return { gridRow: `${row} / span ${rowSpan}`, gridColumn: column };
}

function DesktopBoard({ rows, onOpen, onNewTerminal }: BoardProps) {
  const counts = countByColumn(rows);
  const [overrides, setOverrides] = useState<ColumnCollapseOverrides>({});
  const collapsed = (column: TerminalColumn) => isColumnCollapsed(counts, column, overrides);
  const toggleColumn = (column: TerminalColumn) =>
    setOverrides((prev) => ({ ...prev, [column]: !isColumnCollapsed(counts, column, prev) }));
  const gridTemplateColumns = [
    'minmax(10rem, 0.8fr)',
    ...TERMINAL_COLUMNS.map((column) => (collapsed(column) ? 'auto' : 'minmax(10rem, 1fr)')),
  ].join(' ');

  return (
    <div
      role="table"
      aria-label="All terminals"
      className="grid gap-px border border-border bg-border"
      style={{ gridTemplateColumns }}
    >
      <div role="row" className="contents">
        <div
          role="columnheader"
          className="bg-background p-3 text-[11px] uppercase tracking-wide text-muted-foreground"
          style={gridCell(1, 1)}
        >
          Project
        </div>
        {TERMINAL_COLUMNS.map((column, i) =>
          collapsed(column) ? (
            <div
              key={column}
              role="columnheader"
              className="flex flex-col bg-background"
              style={gridCell(1, i + 2, rows.length + 1)}
            >
              <CollapsedLaneRail
                label={TERMINAL_COLUMN_LABELS[column]}
                count={counts[column]}
                onExpand={() => toggleColumn(column)}
              />
            </div>
          ) : (
            <div
              key={column}
              role="columnheader"
              className="flex items-center bg-background p-3"
              style={gridCell(1, i + 2)}
            >
              <ColumnHeading column={column} count={counts[column]} />
              <button
                type="button"
                aria-label={`Collapse ${TERMINAL_COLUMN_LABELS[column]}`}
                onClick={() => toggleColumn(column)}
                className="ml-auto text-muted-foreground/60 hover:text-muted-foreground"
              >
                <RiArrowRightSLine className="size-4 rotate-180" />
              </button>
            </div>
          ),
        )}
      </div>
      {rows.map((row, r) => (
        <div key={row.key} role="row" aria-label={row.label} className="contents">
          <RowHeader row={row} onNewTerminal={onNewTerminal} style={gridCell(r + 2, 1)} />
          {TERMINAL_COLUMNS.map(
            (column, i) =>
              !collapsed(column) && (
                <div
                  key={column}
                  role="cell"
                  aria-label={TERMINAL_COLUMN_LABELS[column]}
                  className="flex flex-col gap-2 bg-background p-2"
                  style={gridCell(r + 2, i + 2)}
                >
                  {row.cells[column].map((session) => (
                    <BoardCard
                      key={session.sessionId}
                      session={session}
                      column={column}
                      borderClass={projectColor(row.key).border}
                      onOpen={onOpen}
                    />
                  ))}
                  {row.cells[column].length === 0 && (
                    <span
                      aria-hidden
                      className="m-auto size-1 rounded-full bg-muted-foreground/30"
                    />
                  )}
                </div>
              ),
          )}
        </div>
      ))}
    </div>
  );
}

function MobileBoard({ rows, onOpen, onNewTerminal }: BoardProps) {
  const counts = countByColumn(rows);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {TERMINAL_COLUMNS.map((column) => (
          <ColumnHeading key={column} column={column} count={counts[column]} />
        ))}
      </div>
      {rows.map((row) => (
        <section
          key={row.key}
          aria-label={row.label}
          className="flex flex-col gap-px border border-border bg-border"
        >
          <RowHeader row={row} onNewTerminal={onNewTerminal} />
          {TERMINAL_COLUMNS.filter((column) => row.cells[column].length > 0).map((column) => (
            <div key={column} className="flex flex-col gap-2 bg-background p-2">
              <ColumnHeading column={column} count={row.cells[column].length} />
              {row.cells[column].map((session) => (
                <BoardCard
                  key={session.sessionId}
                  session={session}
                  column={column}
                  borderClass={projectColor(row.key).border}
                  onOpen={onOpen}
                />
              ))}
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

export function TerminalBoardPage() {
  const isMobile = useIsMobile();
  const sessions = useAllTerminals();
  const projects = useBoardProjects();
  const liveSessions = useMemo(() => sessions?.filter(isBoardSession), [sessions]);
  const columnOf = useHeldTerminalColumns(liveSessions);
  const { focusTerminal, openNewTerminal } = useSendToTerminal();
  const { collapsed: dockCollapsed, setCollapsed: setDockCollapsed, runInDock } = useSideDock();
  const collapseDock = useCallback(() => setDockCollapsed(true), [setDockCollapsed]);
  const revealDock = useCallback(() => setDockCollapsed(false), [setDockCollapsed]);

  const rows = projects && liveSessions ? buildBoardRows(projects, liveSessions, columnOf) : null;

  const openSession = (session: SessionListItem) =>
    runInDock(() => focusTerminal(session.sessionId));
  const newTerminal = (scope: TerminalScope) => runInDock(() => openNewTerminal(scope));

  const Board = isMobile ? MobileBoard : DesktopBoard;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {isMobile && <MobileIdentityBar />}
      <ThreePanelLayout
        className="min-h-0 flex-1"
        right={DOCK_CONFIG}
        rightCollapsed={dockCollapsed}
        onRightCollapsedChange={setDockCollapsed}
        rightShortcut="toggleTerminal"
        isMobile={isMobile}
        centerContent={
          <div className="min-h-0 flex-1 overflow-auto p-4">
            {!rows && <p className="text-xs text-muted-foreground">Loading terminals…</p>}
            {rows && rows.length === 0 && (
              <p className="text-xs text-muted-foreground">
                No projects yet. Create a workspace to start a terminal.
              </p>
            )}
            {rows && rows.length > 0 && (
              <Board rows={rows} onOpen={openSession} onNewTerminal={newTerminal} />
            )}
          </div>
        }
        rightContent={
          <div className="flex min-h-0 flex-1 flex-col bg-[#0a0a0a]">
            <TerminalManager global hideDormant onCollapse={collapseDock} onReveal={revealDock} />
          </div>
        }
      />
    </div>
  );
}
