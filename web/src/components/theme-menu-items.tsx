'use client';

import { useTheme } from 'next-themes';
import { RiPaletteLine } from '@remixicon/react';
import {
  DropdownMenuCheckboxItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from '@/components/ui/dropdown-menu';
import { MenuItemLabel } from './menu-item-label';
import { useThemeFlavor, type ThemeFlavor } from './theme-provider';

export function ThemeMenuItems() {
  const { resolvedTheme, setTheme } = useTheme();
  const { flavor, setFlavor } = useThemeFlavor();
  const isCyberpunk = flavor === 'cyberpunk';

  return (
    <>
      <DropdownMenuCheckboxItem
        checked={resolvedTheme === 'dark'}
        disabled={isCyberpunk}
        onCheckedChange={(checked) => setTheme(checked ? 'dark' : 'light')}
      >
        <MenuItemLabel
          label="Dark mode"
          hint={isCyberpunk ? 'Cyberpunk is dark only' : undefined}
        />
      </DropdownMenuCheckboxItem>
      <DropdownMenuLabel className="flex items-center gap-1.5">
        <RiPaletteLine className="size-3.5" />
        Theme
      </DropdownMenuLabel>
      <DropdownMenuRadioGroup value={flavor} onValueChange={(v) => setFlavor(v as ThemeFlavor)}>
        <DropdownMenuRadioItem value="default">Default</DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="cyberpunk">Cyberpunk</DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
    </>
  );
}
