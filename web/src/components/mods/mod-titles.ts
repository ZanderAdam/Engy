import { useSyncExternalStore } from 'react';

// Tab titles come from the URL alone, which holds only the mod id.
const STORAGE_KEY = 'engy:mod-titles';

let titles: Record<string, string> | null = null;
const listeners = new Set<() => void>();

function read(): Record<string, string> {
  if (titles) return titles;
  if (typeof window === 'undefined') return {};
  try {
    titles = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, string>;
  } catch {
    titles = {};
  }
  return titles;
}

export function modTitle(modId: string): string {
  return read()[modId] ?? modId.replace(/^[0-9a-f]{8}-/, '');
}

export function setModTitles(mods: readonly { id: string; label: string }[]): void {
  const current = read();
  if (mods.every((mod) => current[mod.id] === mod.label)) return;
  titles = { ...current, ...Object.fromEntries(mods.map((mod) => [mod.id, mod.label])) };
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(titles));
  } catch {
    // localStorage may be full or unavailable
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useModTitles(): Record<string, string> {
  return useSyncExternalStore(subscribe, read, () => EMPTY);
}

const EMPTY: Record<string, string> = {};
