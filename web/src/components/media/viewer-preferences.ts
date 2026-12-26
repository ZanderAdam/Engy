import { useSyncExternalStore } from 'react';
import { MARK_COLORS } from './mark-drawing';
import type { Tool } from './use-mark-tools';

interface DrawingPreferences {
  tool: Tool;
  color: string;
}

// Outside React: a viewer that the dock replaces keeps the chosen tool and colour.
let preferences: DrawingPreferences = { tool: 'pan', color: MARK_COLORS[0] };
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function read(): DrawingPreferences {
  return preferences;
}

export function setDrawingPreferences(change: Partial<DrawingPreferences>) {
  preferences = { ...preferences, ...change };
  for (const listener of listeners) listener();
}

export function useDrawingPreferences(): DrawingPreferences {
  return useSyncExternalStore(subscribe, read, read);
}
