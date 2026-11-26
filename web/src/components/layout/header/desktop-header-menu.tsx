'use client';

import { RiKeyboardLine, RiMore2Line } from '@remixicon/react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { AgentNotifications } from '@/components/notifications/use-agent-notifications';
import { MenuItemLabel } from '@/components/menu-item-label';
import { ThemeMenuItems } from '@/components/theme-menu-items';
import { shortcutText } from '@/lib/shortcuts';
import { useMenuDialogFocus } from './use-menu-dialog-focus';

interface DesktopHeaderMenuProps {
  onOpenHelp: () => void;
  notifications: AgentNotifications;
}

export function DesktopHeaderMenu({ onOpenHelp, notifications }: DesktopHeaderMenuProps) {
  const { openFromMenu, onCloseAutoFocus } = useMenuDialogFocus();
  const { toggle, onToggle } = notifications;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label="More actions">
          <RiMore2Line className="size-4 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60" onCloseAutoFocus={onCloseAutoFocus}>
        <DropdownMenuItem onSelect={() => openFromMenu(onOpenHelp)}>
          <RiKeyboardLine />
          Keyboard shortcuts
          <DropdownMenuShortcut>{shortcutText('help')}</DropdownMenuShortcut>
        </DropdownMenuItem>
        {!toggle.hidden && (
          <DropdownMenuCheckboxItem
            checked={toggle.checked}
            disabled={toggle.disabled}
            onCheckedChange={() => void onToggle()}
          >
            <MenuItemLabel label="Agent notifications" hint={toggle.hint} />
          </DropdownMenuCheckboxItem>
        )}
        <DropdownMenuSeparator />
        <ThemeMenuItems />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
