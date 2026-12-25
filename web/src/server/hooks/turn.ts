import type { TerminalSessionMeta, TurnEndReason } from '../trpc/context';
import { persistTerminalSession } from '../ws/terminal-session-store';
import { applyActivityState } from './activity';
import { isSubagentEvent } from './shared';
import { clearAttention } from './title';
import type { HookHandler, HookPayload } from './types';

export const TURN_START_EVENT = 'TurnStart';
export const TURN_COMPLETE_EVENT = 'TurnComplete';

const TURN_END_REASONS: ReadonlySet<string> = new Set<TurnEndReason>([
  'answer',
  'aborted',
  'refusal',
  'error',
]);

function readTurnEndReason(reason: unknown): TurnEndReason {
  return typeof reason === 'string' && TURN_END_REASONS.has(reason)
    ? (reason as TurnEndReason)
    : 'answer';
}

// SessionStart also fires for /clear and compaction inside the same process.
export function isNewAgentProcess(payload: HookPayload): boolean {
  return payload.source === 'startup' || payload.source === 'resume';
}

/** A new agent process reports no turns until its mod loads, so relay inference applies again. */
export function resetTurnTracking(meta: TerminalSessionMeta): boolean {
  if (meta.turnDriven === undefined && meta.turnRunning === undefined) return false;
  delete meta.turnDriven;
  delete meta.turnRunning;
  return true;
}

export const handleTurnStart: HookHandler = (_payload, meta, state, sessionId) => {
  meta.turnDriven = true;
  meta.turnRunning = true;
  delete meta.lastTurnEnd;
  persistTerminalSession(sessionId, meta);
  applyActivityState(state, sessionId, 'active', 'hook');
};

// Stop comes before the end of an answered turn. Escape on a permission prompt
// also ends the turn as an answer, but with no Stop, so the state is still busy.
// An interrupt is the user's own action at the terminal, so it reads as seen.
export const handleTurnComplete: HookHandler = (payload, meta, state, sessionId) => {
  const reason = readTurnEndReason(payload.reason);
  meta.turnDriven = true;
  meta.turnRunning = false;
  meta.lastTurnEnd = reason;
  persistTerminalSession(sessionId, meta);
  const settledByStop = meta.activityState === 'done' || meta.activityState === 'idle';
  if (reason === 'answer' && settledByStop) return;
  clearAttention(state, sessionId);
  const interrupted = reason === 'aborted' || reason === 'answer';
  applyActivityState(state, sessionId, interrupted ? 'idle' : 'done', 'hook');
};

// A tool that ran after a prompt means the prompt was answered.
export const handleToolResumed: HookHandler = (payload, meta, state, sessionId) => {
  if (isSubagentEvent(payload) || !meta.turnRunning) return;
  clearAttention(state, sessionId);
  if (meta.activityState === 'waiting') applyActivityState(state, sessionId, 'active', 'hook');
};
