import { existsSync } from 'node:fs';
import path from 'node:path';
import { hasGitSegment, isInsideOrEqual, realpathNearest } from '../ws/path-guard.js';

const ENGY_SECRET_FILES = ['auth-token', 'daemon-secret', 'session-secret', 'engy.db'];

/** Real paths of the folder that holds a mod and of the Engy data folder. */
export interface Confinement {
  container: string;
  engyDir: string;
}

export function holdsEngySecrets({ container, engyDir }: Confinement): boolean {
  if (container === engyDir) return true;
  return (
    isInsideOrEqual(container, engyDir) &&
    ENGY_SECRET_FILES.some((file) => existsSync(path.join(container, file)))
  );
}

export function confinementRefusal(
  real: string,
  { container, engyDir }: Confinement,
): string | null {
  if (!isInsideOrEqual(real, container)) return `it is outside ${container}`;
  if (hasGitSegment(path.relative(container, real))) return 'it is inside a .git folder';
  // A workspace or project mod is inside the Engy folder, so there its own folder is the limit.
  if (isInsideOrEqual(real, engyDir) && !isInsideOrEqual(container, engyDir)) {
    return 'it is inside the Engy data folder';
  }
  return null;
}

export async function resolveConfinement(
  containerDir: string,
  engyDir: string,
): Promise<Confinement> {
  const confinement = {
    container: await realpathNearest(containerDir),
    engyDir: await realpathNearest(engyDir),
  };
  if (holdsEngySecrets(confinement)) {
    throw new Error(
      `A mod cannot use ${containerDir}, because it holds Engy secrets. Move the mod to a repo, workspace or project folder.`,
    );
  }
  return confinement;
}
