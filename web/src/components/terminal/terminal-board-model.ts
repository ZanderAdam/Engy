import { laneCollapsed } from '@/components/projects/task-views/kanban-collapse';
import type { SessionListItem } from './session-to-tab';

export const TERMINAL_COLUMNS = ['needs', 'running', 'error', 'done'] as const;
export type TerminalColumn = (typeof TERMINAL_COLUMNS)[number];

export const TERMINAL_COLUMN_LABELS: Record<TerminalColumn, string> = {
  needs: 'Needs you',
  running: 'Running',
  error: 'Error',
  done: 'Done / Idle',
};

export const TERMINAL_COLUMN_DOT_COLORS: Record<TerminalColumn, string> = {
  needs: 'bg-amber-400',
  running: 'bg-emerald-500',
  error: 'bg-red-500',
  done: 'bg-sky-400',
};

export function terminalColumnOf(session: SessionListItem): TerminalColumn {
  if (session.activityState === 'waiting' || session.needsAttention) return 'needs';
  if (session.lastFailure) return 'error';
  if (session.activityState === 'active') return 'running';
  return 'done';
}

export function isBoardSession(session: SessionListItem): boolean {
  return !session.dormant && !!session.workspaceSlug && !!session.projectSlug;
}

function boardRowKey(workspaceSlug: string, projectSlug: string): string {
  return `${workspaceSlug}/${projectSlug}`;
}

export interface BoardProject {
  workspaceSlug: string;
  workspaceName: string;
  projectSlug: string;
  projectName: string;
  isDefault: boolean;
  archived: boolean;
}

export interface BoardRow {
  key: string;
  workspaceSlug: string;
  projectSlug: string;
  label: string;
  sessionCount: number;
  cells: Record<TerminalColumn, SessionListItem[]>;
}

function emptyCells(): Record<TerminalColumn, SessionListItem[]> {
  return { needs: [], running: [], error: [], done: [] };
}

function projectLabel(project: BoardProject): string {
  if (project.isDefault) return project.workspaceName;
  return `${project.workspaceName} / ${project.projectName}`;
}

/**
 * One row per project, in the order `projects` lists them. A project shows when it is not
 * archived or still has a live session; a session whose project is not listed gets a row
 * named by its slugs, so no live session drops off the board.
 */
export function buildBoardRows(
  projects: BoardProject[],
  sessions: SessionListItem[],
  columnOf: (session: SessionListItem) => TerminalColumn = terminalColumnOf,
): BoardRow[] {
  const sessionsByRow = new Map<string, SessionListItem[]>();
  for (const session of sessions) {
    if (!isBoardSession(session)) continue;
    const key = boardRowKey(session.workspaceSlug!, session.projectSlug!);
    sessionsByRow.set(key, [...(sessionsByRow.get(key) ?? []), session]);
  }

  const toRow = (
    workspaceSlug: string,
    projectSlug: string,
    label: string,
    rowSessions: SessionListItem[],
  ): BoardRow => {
    const cells = emptyCells();
    for (const session of rowSessions) cells[columnOf(session)].push(session);
    return {
      key: boardRowKey(workspaceSlug, projectSlug),
      workspaceSlug,
      projectSlug,
      label,
      sessionCount: rowSessions.length,
      cells,
    };
  };

  const rows: BoardRow[] = [];
  const listed = new Set<string>();
  for (const project of projects) {
    const key = boardRowKey(project.workspaceSlug, project.projectSlug);
    listed.add(key);
    const rowSessions = sessionsByRow.get(key) ?? [];
    if (project.archived && rowSessions.length === 0) continue;
    rows.push(
      toRow(project.workspaceSlug, project.projectSlug, projectLabel(project), rowSessions),
    );
  }
  for (const [key, rowSessions] of sessionsByRow) {
    if (listed.has(key)) continue;
    const { workspaceSlug, projectSlug } = rowSessions[0];
    rows.push(toRow(workspaceSlug!, projectSlug!, key.replace('/', ' / '), rowSessions));
  }
  return rows;
}

export function countByColumn(rows: BoardRow[]): Record<TerminalColumn, number> {
  const counts: Record<TerminalColumn, number> = { needs: 0, running: 0, error: 0, done: 0 };
  for (const row of rows) {
    for (const column of TERMINAL_COLUMNS) counts[column] += row.cells[column].length;
  }
  return counts;
}

export type ColumnCollapseOverrides = Partial<Record<TerminalColumn, boolean>>;

export function isColumnCollapsed(
  counts: Record<TerminalColumn, number>,
  column: TerminalColumn,
  overrides: ColumnCollapseOverrides,
): boolean {
  const hasAnySessions = TERMINAL_COLUMNS.some((c) => counts[c] > 0);
  return laneCollapsed(column, counts[column], overrides[column], hasAnySessions);
}

const PROJECT_COLORS = [
  { border: 'border-l-blue-400', swatch: 'bg-blue-400' },
  { border: 'border-l-violet-400', swatch: 'bg-violet-400' },
  { border: 'border-l-teal-400', swatch: 'bg-teal-400' },
  { border: 'border-l-orange-300', swatch: 'bg-orange-300' },
  { border: 'border-l-rose-400', swatch: 'bg-rose-400' },
  { border: 'border-l-lime-400', swatch: 'bg-lime-400' },
  { border: 'border-l-cyan-400', swatch: 'bg-cyan-400' },
  { border: 'border-l-fuchsia-400', swatch: 'bg-fuchsia-400' },
] as const;

type ProjectColor = (typeof PROJECT_COLORS)[number];

export function projectColor(rowKey: string): ProjectColor {
  let hash = 0;
  for (const char of rowKey) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return PROJECT_COLORS[Math.abs(hash) % PROJECT_COLORS.length];
}

interface CardDetails {
  time: string | null;
  context: string | null;
}

function formatClock(epochMs: number): string {
  const date = new Date(epochMs);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}h${minutes}`;
}

export function cardDetails(
  session: SessionListItem,
  column: TerminalColumn,
  label: string,
): CardDetails {
  if (column === 'error' && session.lastFailure) {
    const { message, type, at } = session.lastFailure;
    return { time: formatClock(at), context: message || type };
  }
  const time = session.activityStateAt ? formatClock(session.activityStateAt) : null;
  if (column === 'needs') {
    return { time, context: session.attentionMessage ?? 'Waiting for input' };
  }
  const context = session.lastTitle && session.lastTitle !== label ? session.lastTitle : null;
  return { time, context };
}

export const COLUMN_HOLD_MS = 5_000;

export interface ColumnHold {
  shown: TerminalColumn;
  pending: TerminalColumn;
  since: number;
}

export type ColumnHolds = Record<string, ColumnHold>;

function settle(hold: ColumnHold | undefined, column: TerminalColumn, now: number): ColumnHold {
  if (hold && hold.shown === column && hold.pending === column) return hold;
  return { shown: column, pending: column, since: now };
}

function advanceHold(hold: ColumnHold | undefined, raw: TerminalColumn, now: number): ColumnHold {
  if (!hold || raw === hold.shown) return settle(hold, raw, now);
  if (raw !== hold.pending) return { shown: hold.shown, pending: raw, since: now };
  if (now - hold.since >= COLUMN_HOLD_MS) return settle(hold, raw, now);
  return hold;
}

export function holdColumns(
  prev: ColumnHolds,
  sessions: SessionListItem[],
  now: number,
): ColumnHolds {
  let changed = false;
  const next: ColumnHolds = {};
  for (const session of sessions) {
    const hold = advanceHold(prev[session.sessionId], terminalColumnOf(session), now);
    next[session.sessionId] = hold;
    if (hold !== prev[session.sessionId]) changed = true;
  }
  if (Object.keys(next).length !== Object.keys(prev).length) changed = true;
  return changed ? next : prev;
}

export function shownColumn(
  hold: ColumnHold | undefined,
  session: SessionListItem,
): TerminalColumn {
  return hold?.shown ?? terminalColumnOf(session);
}

export function msUntilNextColumnChange(holds: ColumnHolds, now: number): number | null {
  let soonest: number | null = null;
  for (const hold of Object.values(holds)) {
    if (hold.pending === hold.shown) continue;
    const left = Math.max(0, hold.since + COLUMN_HOLD_MS - now);
    if (soonest === null || left < soonest) soonest = left;
  }
  return soonest;
}
