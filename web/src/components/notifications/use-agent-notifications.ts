'use client';

import { useEffect, useState } from 'react';
import { useTabsList } from '@/components/tabs/tab-context';
import { readVisibleDockSessionIds } from '@/components/terminal/terminal-session-store';
import { useOnServerEvent } from '@/contexts/events-context';
import type { QuestionGroup } from '@/components/questions/question-groups';
import {
  notificationClickAction,
  questionNotification,
  resolveNotificationToggle,
  shouldShowNotification,
  terminalAttentionNotification,
  type AgentNotification,
  type NotificationToggle,
} from './agent-notifications';

const ENABLED_KEY = 'engy:agent-notifications';

interface BrowserSupport {
  supported: boolean;
  secure: boolean;
  permission: NotificationPermission;
}

const UNKNOWN_SUPPORT: BrowserSupport = { supported: false, secure: false, permission: 'default' };

function readSupport(): BrowserSupport {
  const supported = 'Notification' in window;
  return {
    supported,
    secure: window.isSecureContext,
    permission: supported ? Notification.permission : 'default',
  };
}

function readEnabled(): boolean {
  try {
    return localStorage.getItem(ENABLED_KEY) === 'on';
  } catch {
    return false;
  }
}

function writeEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(ENABLED_KEY, enabled ? 'on' : 'off');
  } catch {
    // Storage blocked: the choice lasts until reload.
  }
}

function isPageFocused(): boolean {
  return document.visibilityState === 'visible' && document.hasFocus();
}

export interface AgentNotifications {
  toggle: NotificationToggle;
  onToggle: () => Promise<void>;
}

export function useAgentNotifications(
  onOpenQuestion: (group: QuestionGroup) => void,
): AgentNotifications {
  const tabsList = useTabsList();
  const [support, setSupport] = useState<BrowserSupport>(UNKNOWN_SUPPORT);
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    // Read after mount: the server render has no window, so reading during render breaks hydration.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSupport(readSupport());
    setEnabled(readEnabled());
  }, []);

  function openTarget(target: AgentNotification['target']) {
    const action = notificationClickAction(target, readVisibleDockSessionIds());
    switch (action.kind) {
      case 'focus-terminal':
        window.dispatchEvent(
          new CustomEvent('terminal:focus', { detail: { sessionId: action.sessionId } }),
        );
        return;
      case 'open-path':
        tabsList?.openNewTab(action.path);
        return;
      case 'open-question':
        onOpenQuestion(action.group);
        return;
      case 'none':
        return;
    }
  }

  function show(notification: AgentNotification | null) {
    if (!notification || !support.supported) return;
    const visible = shouldShowNotification({
      enabled,
      permission: Notification.permission,
      pageFocused: isPageFocused(),
    });
    if (!visible) return;
    try {
      const shown = new Notification(notification.title, {
        body: notification.body,
        tag: notification.tag,
      });
      shown.onclick = () => {
        window.focus();
        shown.close();
        openTarget(notification.target);
      };
    } catch (err) {
      // Android Chrome only allows notifications from a service worker and throws here.
      console.error('Failed to show browser notification:', err);
    }
  }

  useOnServerEvent('TERMINAL_ATTENTION', (payload) => show(terminalAttentionNotification(payload)));
  useOnServerEvent('QUESTION_CHANGE', (payload) => show(questionNotification(payload)));

  function saveEnabled(value: boolean) {
    setEnabled(value);
    writeEnabled(value);
  }

  async function onToggle() {
    if (support.permission === 'granted') {
      saveEnabled(!enabled);
      return;
    }
    const permission = await Notification.requestPermission();
    setSupport((current) => ({ ...current, permission }));
    if (permission === 'granted') saveEnabled(true);
  }

  return { toggle: resolveNotificationToggle({ ...support, enabled }), onToggle };
}
