import type { ModServerState } from '@engy/common';
import { eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import { modTrust } from '../db/schema';
import type { AppState } from '../trpc/context';
import {
  dispatchModServerStart,
  dispatchModServerStatus,
  dispatchModServerStop,
} from '../ws/server';
import { getModById, modTrustHash, type ModInfo } from './loader';
import { getModServerState, listModServerStates, setModServerState } from './server-state';

interface ModServerView extends ModServerState {
  trusted: boolean;
  changed: boolean;
  command: string[];
}

export function stoppedModState(modId: string): ModServerState {
  return { modId, status: 'stopped', port: null, exitCode: null, error: null, log: [] };
}

function isActive(state: ModServerState): boolean {
  return state.status === 'starting' || state.status === 'running';
}

async function requireMod(state: AppState, modId: string): Promise<ModInfo> {
  const mod = await getModById(state, modId);
  if (!mod)
    throw new Error(`Mod "${modId}" was not found. Get the current mod list and try again.`);
  return mod;
}

function storedTrustHash(modId: string): string | undefined {
  return getDb().select().from(modTrust).where(eq(modTrust.modId, modId)).get()?.commandHash;
}

function storeTrustHash(modId: string, commandHash: string): void {
  const trustedAt = new Date().toISOString();
  getDb()
    .insert(modTrust)
    .values({ modId, commandHash, trustedAt })
    .onConflictDoUpdate({ target: modTrust.modId, set: { commandHash, trustedAt } })
    .run();
}

export function isModTrusted(mod: ModInfo): boolean {
  return storedTrustHash(mod.id) === modTrustHash(mod);
}

/** `shownHash` comes only with a click of the user, for the settings that the user saw. */
export async function startModServer(
  state: AppState,
  modId: string,
  shownHash?: string,
): Promise<ModServerState> {
  const mod = await requireMod(state, modId);
  const { server } = mod;
  if (!server) throw new Error(`Mod "${mod.name}" has no server to start.`);

  const hash = modTrustHash(mod);
  const stored = storedTrustHash(mod.id);
  if (shownHash !== undefined && shownHash !== hash) {
    throw new Error(
      `The settings of mod "${mod.name}" changed after this page showed them. Read them again, then press Start.`,
    );
  }
  if (shownHash === undefined && stored !== hash) {
    throw new Error(
      `Mod "${mod.name}" needs a click from the user before its server can start. Ask the user to open the mod in Engy and press Start.`,
    );
  }
  // The daemon keeps a running server, which still has the old settings.
  if (stored && stored !== hash) await stopModServer(state, mod.id);
  if (shownHash) storeTrustHash(mod.id, hash);

  const answer = await dispatchModServerStart(
    {
      modId: mod.id,
      modDir: mod.dir,
      containerDir: mod.containerDir,
      command: server.command,
      cwd: server.cwd,
      basePath: `/m/${mod.id}`,
      write: server.write,
      read: server.read,
    },
    state,
  );
  setModServerState(answer);
  return answer;
}

export async function stopModServer(state: AppState, modId: string): Promise<ModServerState> {
  const answer = await dispatchModServerStop(modId, state);
  setModServerState(answer);
  return answer;
}

/** The daemon sends state events only on a status change, so ask it for fresh log lines. */
async function currentState(state: AppState, modId: string): Promise<ModServerState> {
  const cached = getModServerState(modId) ?? stoppedModState(modId);
  if (!isActive(cached) || !state.daemon) return cached;
  try {
    const fresh = await dispatchModServerStatus(modId, state);
    setModServerState(fresh);
    return fresh;
  } catch (err) {
    console.error(`[mods] cannot read the state of ${modId}:`, err);
    return cached;
  }
}

export async function getModServerView(state: AppState, modId: string): Promise<ModServerView> {
  const mod = await requireMod(state, modId);
  const stored = storedTrustHash(mod.id);
  const trusted = stored === modTrustHash(mod);
  return {
    ...(await currentState(state, mod.id)),
    trusted,
    changed: stored !== undefined && !trusted,
    command: mod.server?.command ?? [],
  };
}

/** Stops servers whose mod is gone or changed. `listed` saves a lookup for those mods. */
export async function stopStaleModServers(state: AppState, listed: ModInfo[]): Promise<void> {
  for (const { modId } of listModServerStates().filter(isActive)) {
    try {
      const mod = listed.find((m) => m.id === modId) ?? (await getModById(state, modId));
      if (!mod || !isModTrusted(mod)) await stopModServer(state, modId);
    } catch (err) {
      console.error(`[mods] cannot stop the stale server of ${modId}:`, err);
    }
  }
}
