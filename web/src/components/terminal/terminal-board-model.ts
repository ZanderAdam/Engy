import type { SessionListItem } from './session-to-tab';
import {
  TERMINAL_ACTIVITY_BOX_STYLES,
  TERMINAL_ERROR_BOX_STYLE,
  type TurnEndReason,
} from './types';

export const TERMINAL_STATUSES = ['needs', 'running', 'error', 'done', 'idle'] as const;
export type TerminalStatus = (typeof TERMINAL_STATUSES)[number];

interface StatusStyle {
  label: string;
  border: string;
  badge: string;
  motion?: string;
}

export const TERMINAL_STATUS_STYLES: Record<TerminalStatus, StatusStyle> = {
  needs: {
    label: 'Needs you',
    border: 'border-amber-400 shadow-[0_0_10px] shadow-amber-400/25',
    motion: 'motion-safe:animate-attention-hop',
    badge: TERMINAL_ACTIVITY_BOX_STYLES.waiting,
  },
  running: {
    label: 'Running',
    border: 'border-blue-500',
    badge: TERMINAL_ACTIVITY_BOX_STYLES.active,
  },
  error: { label: 'Error', border: 'border-destructive', badge: TERMINAL_ERROR_BOX_STYLE },
  done: { label: 'Done', border: 'border-emerald-500', badge: TERMINAL_ACTIVITY_BOX_STYLES.done },
  idle: { label: 'Idle', border: 'border-border', badge: TERMINAL_ACTIVITY_BOX_STYLES.idle },
};

export function terminalStatusOf(session: SessionListItem): TerminalStatus {
  if (session.activityState === 'waiting' || session.needsAttention) return 'needs';
  if (session.lastFailure || session.lastTurnEnd === 'error') return 'error';
  if (session.activityState === 'active') return 'running';
  if (session.activityState === 'done') return 'done';
  return 'idle';
}

const TURN_END_LABELS: Record<TurnEndReason, string | null> = {
  answer: null,
  aborted: 'Interrupted',
  refusal: 'Refused',
  error: 'Turn ended with an error',
};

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
  sessions: SessionListItem[];
  needsCount: number;
}

function projectLabel(project: BoardProject): string {
  if (project.isDefault) return project.workspaceName;
  return `${project.workspaceName} / ${project.projectName}`;
}

/** Sessions in the order of `orderedIds`; the rest follow in their given order. */
function inTerminalOrder(sessions: SessionListItem[], orderedIds: string[]): SessionListItem[] {
  const rank = new Map(orderedIds.map((id, index) => [id, index]));
  const rankOf = (session: SessionListItem) => rank.get(session.sessionId) ?? Infinity;
  return [...sessions].sort((a, b) => rankOf(a) - rankOf(b));
}

/**
 * One row per project, in the order `projects` lists them. A project shows when it is not
 * archived or still has a live session; a session whose project is not listed gets a row
 * named by its slugs, so no live session drops off the board.
 */
export function buildBoardRows(
  projects: BoardProject[],
  sessions: SessionListItem[],
  orderedIds: string[] = [],
): BoardRow[] {
  const sessionsByRow = new Map<string, SessionListItem[]>();
  for (const session of inTerminalOrder(sessions, orderedIds)) {
    if (!isBoardSession(session)) continue;
    const key = boardRowKey(session.workspaceSlug!, session.projectSlug!);
    sessionsByRow.set(key, [...(sessionsByRow.get(key) ?? []), session]);
  }

  const toRow = (
    workspaceSlug: string,
    projectSlug: string,
    label: string,
    rowSessions: SessionListItem[],
  ): BoardRow => ({
    key: boardRowKey(workspaceSlug, projectSlug),
    workspaceSlug,
    projectSlug,
    label,
    sessions: rowSessions,
    needsCount: rowSessions.filter((s) => terminalStatusOf(s) === 'needs').length,
  });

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
  at: number | null;
  context: string | null;
}

export function cardDetails(session: SessionListItem, status: TerminalStatus): CardDetails {
  if (status === 'error' && session.lastFailure) {
    const { message, type, at } = session.lastFailure;
    return { at, context: message || type };
  }
  const at = session.activityStateAt ?? null;
  switch (status) {
    case 'error':
      return { at, context: TURN_END_LABELS.error };
    case 'needs':
      return { at, context: session.attentionMessage ?? 'Waiting for input' };
    case 'done':
    case 'idle':
      return { at, context: session.lastTurnEnd ? TURN_END_LABELS[session.lastTurnEnd] : null };
    case 'running':
      return { at, context: null };
  }
}
