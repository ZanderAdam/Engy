'use client';

import { useMemo } from 'react';
import { RiAddLine } from '@remixicon/react';
import { MobileIdentityBar } from '@/components/layout/mobile-identity-bar';
import { useVirtualNavigate } from '@/components/tabs/tab-context';
import { useAllTerminals } from '@/hooks/use-all-terminals';
import { useIsMobile } from '@/hooks/use-mobile';
import { trpc } from '@/lib/trpc';
import { cn } from '@/lib/utils';
import { projectGroupKey } from './group-key';
import { requestTerminalOpen } from './pending-terminal-open';
import { sessionToTab, type SessionListItem } from './session-to-tab';
import {
  buildBoardRows,
  cardDetails,
  countByColumn,
  isBoardSession,
  projectColor,
  TERMINAL_COLUMN_DOT_COLORS,
  TERMINAL_COLUMN_LABELS,
  TERMINAL_COLUMNS,
  type BoardProject,
  type BoardRow,
  type TerminalColumn,
} from './terminal-board-model';
import { resolveTerminalLabel } from './terminal-label';
import { useHeldTerminalColumns } from './use-held-terminal-columns';

const GRID_COLUMNS = 'minmax(10rem, 0.8fr) repeat(4, minmax(10rem, 1fr))';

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

function RowHeader({
  row,
  onNewTerminal,
}: {
  row: BoardRow;
  onNewTerminal: (row: BoardRow) => void;
}) {
  return (
    <div role="rowheader" className="flex flex-col gap-1 bg-background p-3">
      <span className="flex items-center gap-2 text-xs font-semibold">
        <span className={cn('size-2.5 shrink-0', projectColor(row.key).swatch)} aria-hidden />
        <span className="truncate">{row.label}</span>
      </span>
      <span className="text-[11px] text-muted-foreground">
        {row.sessionCount} {row.sessionCount === 1 ? 'terminal' : 'terminals'}
      </span>
      <button
        type="button"
        aria-label={`New terminal in ${row.label}`}
        onClick={() => onNewTerminal(row)}
        className="mt-1 flex w-fit items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
      >
        <RiAddLine className="size-3" />
        New terminal
      </button>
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
  onNewTerminal: (row: BoardRow) => void;
}

function DesktopBoard({ rows, onOpen, onNewTerminal }: BoardProps) {
  const counts = countByColumn(rows);
  return (
    <div
      role="table"
      aria-label="All terminals"
      className="grid gap-px border border-border bg-border"
      style={{ gridTemplateColumns: GRID_COLUMNS }}
    >
      <div role="row" className="contents">
        <div
          role="columnheader"
          className="bg-background p-3 text-[11px] uppercase tracking-wide text-muted-foreground"
        >
          Project
        </div>
        {TERMINAL_COLUMNS.map((column) => (
          <div key={column} role="columnheader" className="bg-background p-3">
            <ColumnHeading column={column} count={counts[column]} />
          </div>
        ))}
      </div>
      {rows.map((row) => (
        <div key={row.key} role="row" aria-label={row.label} className="contents">
          <RowHeader row={row} onNewTerminal={onNewTerminal} />
          {TERMINAL_COLUMNS.map((column) => (
            <div
              key={column}
              role="cell"
              aria-label={TERMINAL_COLUMN_LABELS[column]}
              className="flex flex-col gap-2 bg-background p-2"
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
                <span aria-hidden className="m-auto size-1 rounded-full bg-muted-foreground/30" />
              )}
            </div>
          ))}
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
  const nav = useVirtualNavigate();
  const sessions = useAllTerminals();
  const projects = useBoardProjects();
  const liveSessions = useMemo(() => sessions?.filter(isBoardSession), [sessions]);
  const columnOf = useHeldTerminalColumns(liveSessions);

  const rows = projects && liveSessions ? buildBoardRows(projects, liveSessions, columnOf) : null;

  const openSession = (session: SessionListItem) =>
    nav.push(`/t/${encodeURIComponent(session.sessionId)}`);

  const newTerminal = (row: BoardRow) => {
    requestTerminalOpen(projectGroupKey(row.workspaceSlug, row.projectSlug));
    nav.push(`/w/${row.workspaceSlug}/projects/${row.projectSlug}`);
  };

  const Board = isMobile ? MobileBoard : DesktopBoard;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {isMobile && <MobileIdentityBar />}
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
    </div>
  );
}
