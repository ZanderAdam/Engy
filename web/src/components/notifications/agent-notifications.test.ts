import { describe, it, expect } from 'vitest';
import {
  notificationClickAction,
  questionNotification,
  resolveNotificationToggle,
  shouldShowNotification,
  terminalAttentionNotification,
} from './agent-notifications';

describe('agent notifications', () => {
  describe('terminalAttentionNotification', () => {
    it('[FR-TERMINAL-1310] names the session and shows the hook message with the project', () => {
      expect(
        terminalAttentionNotification({
          sessionId: 'sess-1',
          label: 'api worker',
          projectSlug: 'initial',
          message: 'Claude needs your permission to use Bash',
        }),
      ).toEqual({
        title: 'api worker needs your attention',
        body: 'initial — Claude needs your permission to use Bash',
        tag: 'terminal:sess-1',
        target: { kind: 'terminal', sessionId: 'sess-1' },
      });
    });

    it('[FR-TERMINAL-1310] uses a default body when the hook sent no message or project', () => {
      expect(terminalAttentionNotification({ sessionId: 's', label: 'shell' }).body).toBe(
        'The agent is waiting for you',
      );
    });
  });

  describe('questionNotification', () => {
    it('[FR-TERMINAL-1310] announces a new question for its task', () => {
      expect(questionNotification({ action: 'created', taskId: 42, sessionId: 'agent-1' })).toEqual(
        {
          title: 'An agent asked you a question',
          body: 'Task #42',
          tag: 'question:42',
          target: { kind: 'question', group: { taskId: 42 } },
        },
      );
    });

    it('[FR-TERMINAL-1310] keys a session-scoped question by its session', () => {
      expect(questionNotification({ action: 'created', sessionId: 'agent-1' })).toMatchObject({
        body: 'Open Engy to answer',
        tag: 'question:agent-1',
        target: { kind: 'question', group: { sessionId: 'agent-1' } },
      });
    });

    it('[FR-TERMINAL-1310] ignores an answered question', () => {
      expect(questionNotification({ action: 'answered', taskId: 42 })).toBeNull();
    });
  });

  describe('notificationClickAction', () => {
    const terminal = { kind: 'terminal', sessionId: 'sess/1' } as const;

    it('[FR-TERMINAL-1310] focuses a terminal that is in the visible dock', () => {
      expect(notificationClickAction(terminal, ['other', 'sess/1'])).toEqual({
        kind: 'focus-terminal',
        sessionId: 'sess/1',
      });
    });

    it('[FR-TERMINAL-1310] opens the terminal link page for a terminal outside the visible dock', () => {
      expect(notificationClickAction(terminal, ['other'])).toEqual({
        kind: 'open-path',
        path: '/t/sess%2F1',
      });
    });

    it("[FR-TERMINAL-1310] opens the question dialog of the question's task", () => {
      expect(notificationClickAction({ kind: 'question', group: { taskId: 7 } }, [])).toEqual({
        kind: 'open-question',
        group: { taskId: 7 },
      });
    });

    it("[FR-TERMINAL-1310] opens the question dialog of the question's session when it has no task", () => {
      expect(
        notificationClickAction({ kind: 'question', group: { sessionId: 'agent-1' } }, []),
      ).toEqual({ kind: 'open-question', group: { sessionId: 'agent-1' } });
    });

    it('[FR-TERMINAL-1310] only focuses Engy for a question with no task and no session', () => {
      expect(notificationClickAction({ kind: 'question' }, [])).toEqual({ kind: 'none' });
    });
  });

  describe('shouldShowNotification', () => {
    it('[FR-TERMINAL-1310] shows only when enabled, granted and the page is not focused', () => {
      expect(
        shouldShowNotification({ enabled: true, permission: 'granted', pageFocused: false }),
      ).toBe(true);
      expect(
        shouldShowNotification({ enabled: true, permission: 'granted', pageFocused: true }),
      ).toBe(false);
      expect(
        shouldShowNotification({ enabled: false, permission: 'granted', pageFocused: false }),
      ).toBe(false);
      expect(
        shouldShowNotification({ enabled: true, permission: 'default', pageFocused: false }),
      ).toBe(false);
    });
  });

  describe('resolveNotificationToggle', () => {
    const base = { supported: true, secure: true, permission: 'default', enabled: true } as const;

    it('[FR-TERMINAL-1320] hides the toggle when the browser has no Notification API', () => {
      expect(resolveNotificationToggle({ ...base, supported: false }).hidden).toBe(true);
    });

    it('[FR-TERMINAL-1320] disables the toggle and explains why on an insecure origin', () => {
      expect(resolveNotificationToggle({ ...base, secure: false })).toEqual({
        hidden: false,
        disabled: true,
        checked: false,
        hint: 'Needs HTTPS or localhost',
      });
    });

    it('[FR-TERMINAL-1320] disables the toggle and explains why when permission is denied', () => {
      expect(resolveNotificationToggle({ ...base, permission: 'denied' })).toEqual({
        hidden: false,
        disabled: true,
        checked: false,
        hint: 'Blocked in browser settings',
      });
    });

    it('[FR-TERMINAL-1320] shows the toggle unchecked before permission is asked', () => {
      expect(resolveNotificationToggle(base)).toEqual({
        hidden: false,
        disabled: false,
        checked: false,
      });
    });

    it('[FR-TERMINAL-1320] reflects the stored on/off choice once permission is granted', () => {
      expect(resolveNotificationToggle({ ...base, permission: 'granted' }).checked).toBe(true);
      expect(
        resolveNotificationToggle({ ...base, permission: 'granted', enabled: false }).checked,
      ).toBe(false);
    });
  });
});
