'use client';

import { useEffect, useState } from 'react';
import { RiNotification3Line, RiNotificationOffLine } from '@remixicon/react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useTabsList } from '@/components/tabs/tab-context';
import { readVisibleDockSessionIds } from '@/components/terminal/terminal-session-store';
import { useOnServerEvent } from '@/contexts/events-context';
import {
  notificationClickAction,
  questionNotification,
  resolveNotificationToggle,
  shouldShowNotification,
  terminalAttentionNotification,
  type AgentNotification,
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

interface AgentNotificationsButtonProps {
  onOpenQuestion: (taskId: number) => void;
}

export function AgentNotificationsButton({ onOpenQuestion }: AgentNotificationsButtonProps) {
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
        onOpenQuestion(action.taskId);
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

  const toggle = resolveNotificationToggle({ ...support, enabled });
  if (toggle.hidden) return null;

  function saveEnabled(value: boolean) {
    setEnabled(value);
    writeEnabled(value);
  }

  async function onClick() {
    if (support.permission === 'granted') {
      saveEnabled(!enabled);
      return;
    }
    const permission = await Notification.requestPermission();
    setSupport((current) => ({ ...current, permission }));
    if (permission === 'granted') saveEnabled(true);
  }

  const Icon = toggle.active ? RiNotification3Line : RiNotificationOffLine;

  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex">
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={onClick}
              disabled={toggle.disabled}
              aria-label={toggle.label}
              aria-pressed={toggle.active}
            >
              <Icon className="size-4 text-muted-foreground" />
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent>{toggle.label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
