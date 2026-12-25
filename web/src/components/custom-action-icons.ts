import type { ElementType } from 'react';
import {
  RiBugLine,
  RiFlaskLine,
  RiHammerLine,
  RiPlayLine,
  RiRocketLine,
  RiTerminalBoxLine,
} from '@remixicon/react';
import type { CustomActionIcon } from '@/lib/custom-actions';

export const ACTION_ICONS: Record<CustomActionIcon, ElementType> = {
  play: RiPlayLine,
  build: RiHammerLine,
  test: RiFlaskLine,
  debug: RiBugLine,
  terminal: RiTerminalBoxLine,
  deploy: RiRocketLine,
};
