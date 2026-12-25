import type { TerminalAckCmd, TerminalActivityState } from '@engy/common';
import type { AppState, TerminalSessionMeta } from '../trpc/context';
import { persistTerminalSession } from '../ws/terminal-session-store';
import { broadcastSessionActivity } from '../ws/broadcast';
import { flushDispatchInbox } from '../terminal-dispatch';
import { flushLiveComments } from '../comment-delivery';
import { flushFeedback } from '../game-feedback/delivery';
import { ATTENTION_NOTIFICATION_TYPES, isSubagentEvent, resolveNotificationType } from './shared';
import type { HookHandler } from './types';

// 'user' is a direct action (focusing the terminal), so it outranks the hook
// trust window that 'relay' inference is held to. 'heal' is the daemon sync
// after a relay outage.
type ActivitySource = 'relay' | 'heal' | 'hook' | 'user';

/**
 * Bounds how long a hook-derived activity state resists a stale `{t:'act'}`
 * relay message. No measured `Stop` lag exists — TG1's probe needed a human
 * and wasn't run — so this is sized off the only concrete number available:
 * the daemon's own debounce (`ACTIVITY_DEBOUNCE_MS`, 3s,
 * `client/src/terminal/manager.ts`), which bounds how stale a trailing act
 * message can be. Doubled for headroom against hook POST/GC latency on top
 * of that worst case. A dropped `Stop` therefore self-heals via the relay
 * within one extra debounce cycle instead of pinning the session forever.
 */
export const ACTIVITY_HOOK_TRUST_WINDOW_MS = 6_000;

function isWithinHookTrustWindow(meta: TerminalSessionMeta): boolean {
  if (!meta.hookDriven || meta.lastHookAt == null) return false;
  return Date.now() - meta.lastHookAt < ACTIVITY_HOOK_TRUST_WINDOW_MS;
}

function isRefused(
  meta: TerminalSessionMeta,
  next: TerminalActivityState,
  source: ActivitySource,
): boolean {
  switch (source) {
    case 'hook':
      return false;
    case 'user':
      return next === 'idle' && meta.turnRunning === true;
    case 'relay':
      return meta.turnDriven === true || isWithinHookTrustWindow(meta);
    case 'heal':
      // Only a turn end lost while the server was away is worth healing.
      if (meta.turnDriven) return meta.activityState !== 'active' || next === 'active';
      return isWithinHookTrustWindow(meta);
  }
}

/**
 * Shared by the relay's `{t:'act'}` handler, the daemon sync and every hook
 * that observes activity. Hooks always apply. Relay inference is dropped for a
 * session with turn events, and inside the hook trust window for one without.
 * A focus ack does not idle a turn that is still running.
 */
export function applyActivityState(
  state: AppState,
  sessionId: string,
  next: TerminalActivityState,
  source: ActivitySource,
): void {
  const meta = state.terminalSessionMeta.get(sessionId);
  if (!meta || meta.dormant) return;
  if (isRefused(meta, next, source)) return;
  if (source === 'heal' && meta.turnDriven) meta.turnRunning = false;

  if (meta.activityState !== next) meta.activityStateAt = Date.now();
  meta.activityState = next;
  persistTerminalSession(sessionId, meta);
  broadcastSessionActivity(sessionId, meta);
  if (source === 'hook' && next === 'idle') settleDaemonTracker(state, sessionId);
  // Idle-gated delivery: a terminal that just finished its turn receives the
  // next queued cross-terminal dispatch, game feedback or live comments.
  if (next === 'idle' || next === 'done') flushIdleSession(state, sessionId);
}

// The daemon sync heal adopts the daemon tracker's state, so a server-only
// idle would come back as done after the next relay reconnect.
function settleDaemonTracker(state: AppState, sessionId: string): void {
  const daemon = state.terminalDaemon;
  if (!daemon || daemon.readyState !== daemon.OPEN) return;
  daemon.send(JSON.stringify({ t: 'ack', sessionId } satisfies TerminalAckCmd));
}

export function flushIdleSession(state: AppState, sessionId: string): void {
  if (flushDispatchInbox(state, sessionId) || flushFeedback(state, sessionId)) return;
  flushLiveComments(state, sessionId);
}

export const handleUserPromptSubmitActivity: HookHandler = (payload, _meta, state, sessionId) => {
  if (isSubagentEvent(payload)) return;
  applyActivityState(state, sessionId, 'active', 'hook');
};

export const handleStopActivity: HookHandler = (payload, meta, state, sessionId) => {
  if (isSubagentEvent(payload)) return;
  meta.turnRunning = false;
  applyActivityState(state, sessionId, 'done', 'hook');
};

const IDLE_NOTIFICATION_TYPES = new Set(['idle_prompt']);

export const handleNotificationActivity: HookHandler = (payload, _meta, state, sessionId) => {
  if (isSubagentEvent(payload)) return;
  const type = resolveNotificationType(payload);
  if (!type) return;

  let next: TerminalActivityState | undefined;
  if (ATTENTION_NOTIFICATION_TYPES.has(type)) next = 'waiting';
  else if (IDLE_NOTIFICATION_TYPES.has(type)) next = 'idle';
  if (!next) return;

  applyActivityState(state, sessionId, next, 'hook');
};
