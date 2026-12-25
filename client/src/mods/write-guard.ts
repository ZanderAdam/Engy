import path from 'node:path';
import type { ModWriteGuard } from '@engy/common';
import { resolveEngyDir } from '../engy-dir.js';
import { isInsideOrEqual, realpathNearest, writeFileGuarded } from '../ws/path-guard.js';
import { confinementRefusal, resolveConfinement, type Confinement } from './confine.js';

interface RealGuard {
  confinement: Confinement;
  modDir: string;
  writeDirs?: string[];
}

function refusalOf(real: string, { confinement, modDir, writeDirs }: RealGuard): string | null {
  const refusal = confinementRefusal(real, confinement);
  if (refusal) return refusal;
  if (path.basename(real).toLowerCase() === 'mod.json') return 'a mod cannot write a mod.json';
  // Relative, because ENGY_DIR itself is often a folder with the name .engy.
  const segments = path.relative(confinement.container, real).toLowerCase().split(path.sep);
  if (segments.includes('.engy') && !isInsideOrEqual(real, modDir)) {
    return 'under .engy, a mod can write only in its own folder';
  }
  if (writeDirs && !writeDirs.some((dir) => isInsideOrEqual(real, dir))) {
    return 'a server mod can write only in the server.write folders of its mod.json';
  }
  return null;
}

/** Writes a file for a mod page. All rules apply to real paths, so a symlink does not help. */
export async function writeModFile(
  target: string,
  data: string | Buffer,
  containerDir: string,
  guard: ModWriteGuard,
  assertAllowed: (real: string) => Promise<void>,
): Promise<void> {
  const real: RealGuard = {
    confinement: await resolveConfinement(containerDir, resolveEngyDir()),
    modDir: await realpathNearest(guard.modDir),
    writeDirs: guard.writeDirs && (await Promise.all(guard.writeDirs.map(realpathNearest))),
  };
  const check = async (candidate: string) => {
    await assertAllowed(candidate);
    const refusal = refusalOf(candidate, real);
    if (refusal) throw new Error(`Cannot write ${candidate}: ${refusal}.`);
  };
  // writeFileGuarded checks the folder of a new file, not the file path.
  await check(await realpathNearest(target));
  await writeFileGuarded(target, data, check);
}
