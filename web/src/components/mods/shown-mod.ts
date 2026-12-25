import type { ModError, ModInfo } from './types';

/** A mod that the list could not read, for example while the daemon is offline,
 * stays as it was, so the page keeps its state. */
export function shownMod(
  found: ModInfo | undefined,
  known: ModInfo | undefined,
  errors: readonly ModError[],
): ModInfo | undefined {
  if (found || !known) return found;
  const unreadable = errors.some(
    ({ sourcePath, message }) =>
      message.startsWith('cannot read') &&
      (known.dir.startsWith(`${sourcePath}/`) || sourcePath.startsWith(`${known.dir}/`)),
  );
  return unreadable ? known : undefined;
}
