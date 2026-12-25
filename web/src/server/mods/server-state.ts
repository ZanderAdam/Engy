import type { ModServerState } from '@engy/common';

const STORE_KEY = '__engy_mod_server_states__' as const;

function store(): Map<string, ModServerState> {
  const g = globalThis as { [STORE_KEY]?: Map<string, ModServerState> };
  g[STORE_KEY] ??= new Map();
  return g[STORE_KEY];
}

export function setModServerState(state: ModServerState): void {
  store().set(state.modId, state);
}

export function getModServerState(modId: string): ModServerState | null {
  return store().get(modId) ?? null;
}

export function getRunningModPort(modId: string): number | null {
  const state = getModServerState(modId);
  return state?.status === 'running' ? state.port : null;
}

export function listModServerStates(): ModServerState[] {
  return [...store().values()];
}

export function clearModServerStates(): void {
  store().clear();
}
