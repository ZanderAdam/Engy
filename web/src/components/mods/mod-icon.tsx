import { RiPuzzleLine } from '@remixicon/react';
import { ACTION_ICONS } from '@/components/custom-action-icons';
import type { ModInfo } from './types';

export function ModIcon({ icon, className }: { icon: ModInfo['icon']; className?: string }) {
  const Icon = icon ? ACTION_ICONS[icon] : RiPuzzleLine;
  return <Icon className={className} />;
}
