import { WebSocket } from 'ws';
import type { TerminalActivityState } from '@engy/common';
import {
  getAppState,
  type TerminalRailGroup,
  type TerminalSessionMeta,
  type TurnEndReason,
} from '../trpc/context';
import { isShellGroupKey } from '@/components/terminal/group-key';

// ── Event Types ─────────────────────────────────────────────────────

interface FileChangeEvent {
  type: 'FILE_CHANGE';
  payload: {
    workspaceSlug: string;
    path: string;
    eventType: 'add' | 'change' | 'unlink';
  };
}

interface TaskChangeEvent {
  type: 'TASK_CHANGE';
  payload: {
    action: 'created' | 'updated' | 'deleted';
    taskId: number;
    projectId?: number;
  };
}

interface QuestionChangeEvent {
  type: 'QUESTION_CHANGE';
  payload: {
    action: 'created' | 'answered';
    taskId?: number;
    sessionId?: string;
  };
}

interface TerminalSessionsChangeEvent {
  type: 'TERMINAL_SESSIONS_CHANGE';
  payload: {
    action:
      | 'created'
      | 'destroyed'
      | 'attached'
      | 'detached'
      | 'renamed'
      | 'retitled'
      | 'regrouped'
      | 'parked';
    brief?: string;
    sessionId: string;
    groupKey?: string;
    newLabel?: string;
    railGroup?: TerminalRailGroup | null;
    // 'killed' = deliberate teardown (user kill / terminal_close / board close) — the UI
    // removes the tab. A natural PTY exit omits it so the tab stays visible
    // with its final output.
    reason?: 'killed';
  };
}

interface MemoryChangeEvent {
  type: 'MEMORY_CHANGE';
  payload: {
    action: 'created' | 'updated' | 'deleted' | 'promoted' | 'dismissed' | 'restored';
    workspaceId: number;
    memoryId?: number;
  };
}

interface TerminalActivityChangeEvent {
  type: 'TERMINAL_ACTIVITY_CHANGE';
  payload: {
    sessionId: string;
    // Not `workspaceSlug`: useOnServerEvent drops events for other workspaces on that field, and the
    // Command Center dock must see every workspace's activity.
    sessionWorkspaceSlug?: string;
    projectSlug?: string;
    state?: TerminalActivityState;
    // True when the session ended — consumers drop it from the rollup.
    removed?: boolean;
    // True once a hook event has landed for this session — the browser tab
    // badge trusts this state over its own PTY-parsed heuristic when set.
    hookDriven?: boolean;
    // A shell-dock terminal: project activity counts leave it out.
    shell?: boolean;
    sessionTitle?: string;
    lastTurnEnd?: TurnEndReason;
  };
}

interface TerminalAttentionEvent {
  type: 'TERMINAL_ATTENTION';
  payload: {
    sessionId: string;
    sessionWorkspaceSlug?: string;
    projectSlug?: string;
    label: string;
    message?: string;
  };
}

interface TerminalBranchChangeEvent {
  type: 'TERMINAL_BRANCH_CHANGE';
  payload: {
    sessionId: string;
    worktreeBranch: string;
    /** Directory the branch was read from — a worktree once the agent enters one. */
    trackedDir: string;
  };
}

interface PrChangeEvent {
  type: 'PR_CHANGE';
  payload: {
    workspaceId: number;
    repo: string;
  };
}

interface PrAttentionEvent {
  type: 'PR_ATTENTION';
  payload: {
    workspaceId: number;
    repo: string;
    prNumber: number;
    reason: string;
  };
}

interface InboxChangeEvent {
  type: 'INBOX_CHANGE';
  payload: {
    itemId: number | null;
    unreadPriorityCount: number;
  };
}

interface CommentChangeEvent {
  type: 'COMMENT_CHANGE';
  payload: {
    documentPath: string;
    threadId: string;
  };
}

interface MediaMarksChangeEvent {
  type: 'MEDIA_MARKS_CHANGE';
  payload: { documentPath: string };
}

interface CommentLiveChangeEvent {
  type: 'COMMENT_LIVE_CHANGE';
  payload: {
    scopeKey: string;
    sessionId: string | null;
    reason?: 'session-ended';
  };
}

interface UsageChangeEvent {
  type: 'USAGE_CHANGE';
  payload: {
    scannedFiles: number;
    newSessions: number;
  };
}

interface TerminalWorkersChangeEvent {
  type: 'TERMINAL_WORKERS_CHANGE';
  payload: {
    sessionId: string;
    connected: boolean;
    orchestrator: boolean;
  };
}

// An agent asking to be heard. Carries the terminal it came from so the
// browser can attribute the voice to a session, and so a future per-terminal
// mute has something to key on.
interface VoiceSpeakEvent {
  type: 'VOICE_SPEAK';
  payload: {
    text: string;
    // Carried so only the workspace that was spoken to hears it — broadcasts
    // reach every open browser, whatever workspace it is showing.
    workspaceSlug?: string;
    sessionId?: string;
    scopeLabel?: string;
  };
}

type ServerEvent =
  | FileChangeEvent
  | TaskChangeEvent
  | QuestionChangeEvent
  | TerminalSessionsChangeEvent
  | MemoryChangeEvent
  | TerminalActivityChangeEvent
  | TerminalAttentionEvent
  | TerminalBranchChangeEvent
  | PrChangeEvent
  | PrAttentionEvent
  | InboxChangeEvent
  | TerminalWorkersChangeEvent
  | VoiceSpeakEvent
  | CommentChangeEvent
  | MediaMarksChangeEvent
  | CommentLiveChangeEvent
  | UsageChangeEvent;

// ── Generic Broadcast ───────────────────────────────────────────────

function broadcastEvent(event: ServerEvent): void {
  const state = getAppState();
  const msg = JSON.stringify(event);
  for (const ws of state.fileChangeListeners) {
    if (ws.readyState === WebSocket.OPEN) ws.send(msg);
  }
}

// ── Typed Wrappers ──────────────────────────────────────────────────

export function broadcastFileChange(
  workspaceSlug: string,
  path: string,
  eventType: 'add' | 'change' | 'unlink',
): void {
  broadcastEvent({
    type: 'FILE_CHANGE',
    payload: { workspaceSlug, path, eventType },
  });
}

export function broadcastTaskChange(
  action: TaskChangeEvent['payload']['action'],
  taskId: number,
  projectId?: number,
): void {
  broadcastEvent({
    type: 'TASK_CHANGE',
    payload: { action, taskId, projectId },
  });
}

export function broadcastQuestionChange(
  action: QuestionChangeEvent['payload']['action'],
  taskId?: number,
  sessionId?: string,
): void {
  broadcastEvent({
    type: 'QUESTION_CHANGE',
    payload: { action, taskId, sessionId },
  });
}

export function broadcastTerminalSessionsChange(
  action: TerminalSessionsChangeEvent['payload']['action'],
  sessionId: string,
  groupKey?: string,
  newLabel?: string,
  reason?: 'killed',
): void {
  broadcastEvent({
    type: 'TERMINAL_SESSIONS_CHANGE',
    payload: { action, sessionId, groupKey, newLabel, reason },
  });
}

export function broadcastTerminalSessionParked(
  sessionId: string,
  groupKey: string | undefined,
  brief: string | undefined,
): void {
  broadcastEvent({
    type: 'TERMINAL_SESSIONS_CHANGE',
    payload: { action: 'parked', sessionId, groupKey, brief },
  });
}

export function broadcastTerminalRailGroupChange(
  sessionId: string,
  groupKey: string | undefined,
  railGroup: TerminalRailGroup | null,
): void {
  broadcastEvent({
    type: 'TERMINAL_SESSIONS_CHANGE',
    payload: { action: 'regrouped', sessionId, groupKey, railGroup },
  });
}

export function broadcastMemoryChange(
  action: MemoryChangeEvent['payload']['action'],
  workspaceId: number,
  memoryId?: number,
): void {
  broadcastEvent({
    type: 'MEMORY_CHANGE',
    payload: { action, workspaceId, memoryId },
  });
}

export function broadcastTerminalActivityChange(
  payload: TerminalActivityChangeEvent['payload'],
): void {
  broadcastEvent({ type: 'TERMINAL_ACTIVITY_CHANGE', payload });
}

export function broadcastSessionActivity(sessionId: string, meta: TerminalSessionMeta): void {
  broadcastTerminalActivityChange({
    sessionId,
    sessionWorkspaceSlug: meta.workspaceSlug,
    projectSlug: meta.projectSlug,
    state: meta.activityState,
    hookDriven: meta.hookDriven,
    shell: isShellGroupKey(meta.groupKey),
    sessionTitle: meta.sessionTitle,
    lastTurnEnd: meta.lastTurnEnd,
  });
}

export function broadcastTerminalAttention(payload: TerminalAttentionEvent['payload']): void {
  broadcastEvent({ type: 'TERMINAL_ATTENTION', payload });
}

export function broadcastTerminalBranchChange(
  sessionId: string,
  worktreeBranch: string,
  trackedDir: string,
): void {
  broadcastEvent({
    type: 'TERMINAL_BRANCH_CHANGE',
    payload: { sessionId, worktreeBranch, trackedDir },
  });
}

export function broadcastPrChange(workspaceId: number, repo: string): void {
  broadcastEvent({ type: 'PR_CHANGE', payload: { workspaceId, repo } });
}

export function broadcastPrAttention(
  workspaceId: number,
  repo: string,
  prNumber: number,
  reason: string,
): void {
  broadcastEvent({ type: 'PR_ATTENTION', payload: { workspaceId, repo, prNumber, reason } });
}

export function broadcastInboxChange(itemId: number | null, unreadPriorityCount: number): void {
  broadcastEvent({ type: 'INBOX_CHANGE', payload: { itemId, unreadPriorityCount } });
}

export function broadcastTerminalWorkersChange(
  sessionId: string,
  connected: boolean,
  orchestrator: boolean,
): void {
  broadcastEvent({
    type: 'TERMINAL_WORKERS_CHANGE',
    payload: { sessionId, connected, orchestrator },
  });
}

export function broadcastVoiceSpeak(payload: VoiceSpeakEvent['payload']): void {
  broadcastEvent({ type: 'VOICE_SPEAK', payload });
}

export function broadcastCommentChange(documentPath: string, threadId: string): void {
  broadcastEvent({ type: 'COMMENT_CHANGE', payload: { documentPath, threadId } });
}

export function broadcastMediaMarksChange(documentPath: string): void {
  broadcastEvent({ type: 'MEDIA_MARKS_CHANGE', payload: { documentPath } });
}

export function broadcastCommentLiveChange(
  scopeKey: string,
  sessionId: string | null,
  reason?: 'session-ended',
): void {
  broadcastEvent({ type: 'COMMENT_LIVE_CHANGE', payload: { scopeKey, sessionId, reason } });
}

export function broadcastUsageChange(scannedFiles: number, newSessions: number): void {
  broadcastEvent({ type: 'USAGE_CHANGE', payload: { scannedFiles, newSessions } });
}
