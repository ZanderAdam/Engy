import type { QuestionGroup } from '@/components/questions/question-groups';

type NotificationTarget =
  | { kind: 'terminal'; sessionId: string }
  | { kind: 'question'; group?: QuestionGroup };

export interface AgentNotification {
  title: string;
  body: string;
  tag: string;
  target: NotificationTarget;
}

interface TerminalAttention {
  sessionId: string;
  label: string;
  projectSlug?: string;
  message?: string;
}

interface QuestionChange {
  action: 'created' | 'answered';
  taskId?: number;
  sessionId?: string;
}

export function terminalAttentionNotification(attention: TerminalAttention): AgentNotification {
  const parts = [attention.projectSlug, attention.message].filter(Boolean);
  return {
    title: `${attention.label} needs your attention`,
    body: parts.length > 0 ? parts.join(' — ') : 'The agent is waiting for you',
    tag: `terminal:${attention.sessionId}`,
    target: { kind: 'terminal', sessionId: attention.sessionId },
  };
}

export function questionNotification(change: QuestionChange): AgentNotification | null {
  if (change.action !== 'created') return null;
  return {
    title: 'An agent asked you a question',
    body: change.taskId !== undefined ? `Task #${change.taskId}` : 'Open Engy to answer',
    tag: `question:${change.taskId ?? change.sessionId ?? 'session'}`,
    target: { kind: 'question', group: questionGroupOf(change) },
  };
}

function questionGroupOf(change: QuestionChange): QuestionGroup | undefined {
  if (change.taskId !== undefined) return { taskId: change.taskId };
  if (change.sessionId !== undefined) return { sessionId: change.sessionId };
  return undefined;
}

type NotificationClickAction =
  | { kind: 'focus-terminal'; sessionId: string }
  | { kind: 'open-path'; path: string }
  | { kind: 'open-question'; group: QuestionGroup }
  | { kind: 'none' };

export function notificationClickAction(
  target: NotificationTarget,
  visibleDockSessionIds: readonly string[],
): NotificationClickAction {
  if (target.kind === 'question') {
    return target.group === undefined
      ? { kind: 'none' }
      : { kind: 'open-question', group: target.group };
  }
  if (visibleDockSessionIds.includes(target.sessionId)) {
    return { kind: 'focus-terminal', sessionId: target.sessionId };
  }
  return { kind: 'open-path', path: `/t/${encodeURIComponent(target.sessionId)}` };
}

export function shouldShowNotification({
  enabled,
  permission,
  pageFocused,
}: {
  enabled: boolean;
  permission: NotificationPermission;
  pageFocused: boolean;
}): boolean {
  return enabled && permission === 'granted' && !pageFocused;
}

interface ToggleInput {
  supported: boolean;
  secure: boolean;
  permission: NotificationPermission;
  enabled: boolean;
}

export interface NotificationToggle {
  hidden: boolean;
  disabled: boolean;
  checked: boolean;
  hint?: string;
}

export function resolveNotificationToggle(input: ToggleInput): NotificationToggle {
  if (!input.supported) return { hidden: true, disabled: true, checked: false };
  if (!input.secure) {
    return { hidden: false, disabled: true, checked: false, hint: 'Needs HTTPS or localhost' };
  }
  if (input.permission === 'denied') {
    return { hidden: false, disabled: true, checked: false, hint: 'Blocked in browser settings' };
  }
  return {
    hidden: false,
    disabled: false,
    checked: input.permission === 'granted' && input.enabled,
  };
}
