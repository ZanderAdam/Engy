'use client';

import { useSyncExternalStore } from 'react';
import { createPersistentValue } from '@/lib/persistent-value';

const collapsedLanes = createPersistentValue<readonly string[]>(
  'engy:command-center-collapsed-lanes:v1',
  [],
  {
    parse(raw) {
      try {
        const parsed: unknown = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter((key) => typeof key === 'string') : undefined;
      } catch {
        return undefined;
      }
    },
    serialize: (keys) => JSON.stringify(keys),
  },
);

export function setBoardLaneCollapsed(laneKey: string, collapsed: boolean): void {
  const current = collapsedLanes.get();
  if (current.includes(laneKey) === collapsed) return;
  collapsedLanes.set(collapsed ? [...current, laneKey] : current.filter((key) => key !== laneKey));
}

export function useCollapsedBoardLanes(): readonly string[] {
  return useSyncExternalStore(
    collapsedLanes.subscribe,
    collapsedLanes.get,
    collapsedLanes.getServerSnapshot,
  );
}
