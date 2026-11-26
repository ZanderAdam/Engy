type NotificationTarget =
  | { kind: 'terminal'; sessionId: string }
  | { kind: 'question'; taskId?: number };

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
    target: { kind: 'question', taskId: change.taskId },
  };
}

type NotificationClickAction =
  | { kind: 'focus-terminal'; sessionId: string }
  | { kind: 'open-path'; path: string }
  | { kind: 'open-question'; taskId: number }
  | { kind: 'none' };

export function notificationClickAction(
  target: NotificationTarget,
  visibleDockSessionIds: readonly string[],
): NotificationClickAction {
  if (target.kind === 'question') {
    return target.taskId === undefined
      ? { kind: 'none' }
      : { kind: 'open-question', taskId: target.taskId };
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

interface ToggleState {
  hidden: boolean;
  disabled: boolean;
  active: boolean;
  label: string;
}

const TURN_ON = 'Turn on browser notifications for agents';
const TURN_OFF = 'Turn off browser notifications for agents';

export function resolveNotificationToggle(input: ToggleInput): ToggleState {
  if (!input.supported) return { hidden: true, disabled: true, active: false, label: '' };
  if (!input.secure) {
    return {
      hidden: false,
      disabled: true,
      active: false,
      label: 'Browser notifications need HTTPS or localhost',
    };
  }
  if (input.permission === 'denied') {
    return {
      hidden: false,
      disabled: true,
      active: false,
      label: 'Browser notifications are blocked in your browser settings',
    };
  }
  const active = input.permission === 'granted' && input.enabled;
  return { hidden: false, disabled: false, active, label: active ? TURN_OFF : TURN_ON };
}
