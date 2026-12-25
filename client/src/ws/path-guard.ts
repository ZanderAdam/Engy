import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, unlink, type FileHandle } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import path from 'node:path';

export async function realpathNearest(target: string): Promise<string> {
  const resolved = path.resolve(target);
  try {
    return await realpath(resolved);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    const parent = path.dirname(resolved);
    if ((code !== 'ENOENT' && code !== 'ENOTDIR') || parent === resolved) throw err;
    return path.join(await realpathNearest(parent), path.basename(resolved));
  }
}

type PathCheck = (realPath: string) => Promise<void>;

const IS_LINUX = process.platform === 'linux';

async function openPinnedDir(dir: string, check: PathCheck): Promise<FileHandle> {
  const handle = await open(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    await check(await realpath(`/proc/self/fd/${handle.fd}`));
    return handle;
  } catch (err) {
    await handle.close();
    throw err;
  }
}

async function resolveWriteDestination(
  parent: string,
  name: string,
  check: PathCheck,
): Promise<{ parent: string; name: string; existingMode?: number }> {
  const destination = path.join(parent, name);
  const info = await lstat(destination).catch(() => undefined);
  if (info?.isSymbolicLink()) {
    const real = await realpath(destination);
    await check(real);
    const realParent = path.dirname(real);
    await check(realParent);
    return resolveWriteDestination(realParent, path.basename(real), check);
  }
  return { parent, name, existingMode: info?.isFile() ? info.mode & 0o777 : undefined };
}

export async function writeFileGuarded(
  target: string,
  content: string | Buffer,
  check: PathCheck,
): Promise<void> {
  const resolved = path.resolve(target);
  const parentInput = await realpathNearest(path.dirname(resolved));
  await check(parentInput);
  await mkdir(parentInput, { recursive: true });
  const parentReal = await realpath(parentInput);
  await check(parentReal);

  const { parent, name, existingMode } = await resolveWriteDestination(
    parentReal,
    path.basename(resolved),
    check,
  );
  const pinned = IS_LINUX ? await openPinnedDir(parent, check) : undefined;
  try {
    const dir = pinned ? `/proc/self/fd/${pinned.fd}` : parent;
    const temp = path.join(dir, `.${name}.${randomBytes(6).toString('hex')}.tmp`);
    const destination = path.join(dir, name);
    const handle = await open(
      temp,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      existingMode ?? 0o666,
    );
    try {
      try {
        if (existingMode !== undefined) await handle.chmod(existingMode);
        await handle.writeFile(content);
      } finally {
        await handle.close();
      }
      await rename(temp, destination);
    } catch (err) {
      await unlink(temp).catch(() => {});
      throw err;
    }
  } finally {
    await pinned?.close();
  }

  if (!IS_LINUX) {
    const finalPath = path.join(parent, name);
    try {
      await check(await realpath(path.dirname(finalPath)));
    } catch (err) {
      await unlink(finalPath).catch(() => {});
      throw err;
    }
  }
}

export async function mkdirGuarded(target: string, check: PathCheck): Promise<void> {
  const nearest = await realpathNearest(target);
  await check(nearest);
  if (!IS_LINUX) {
    await mkdir(nearest, { recursive: true });
    await check(await realpath(nearest));
    return;
  }

  let existing = nearest;
  const missing: string[] = [];
  while (
    !(await lstat(existing).then(
      () => true,
      () => false,
    ))
  ) {
    missing.unshift(path.basename(existing));
    existing = path.dirname(existing);
  }
  let current = await openPinnedDir(existing, check);
  try {
    for (const name of missing) {
      const child = path.join(`/proc/self/fd/${current.fd}`, name);
      await mkdir(child).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'EEXIST') throw err;
      });
      const next = await open(
        child,
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
      await current.close();
      current = next;
      await check(await realpath(`/proc/self/fd/${current.fd}`));
    }
  } finally {
    await current.close();
  }
}

export async function readFileGuarded(
  target: string,
  check: PathCheck,
  tailBytes?: number,
): Promise<string> {
  const handle = await open(target, constants.O_RDONLY);
  try {
    if (process.platform === 'linux') {
      await check(await realpath(`/proc/self/fd/${handle.fd}`));
    }
    if (!tailBytes) return await handle.readFile('utf-8');
    const { size } = await handle.stat();
    const length = Math.min(size, tailBytes);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    return buffer.toString('utf-8');
  } finally {
    await handle.close();
  }
}

export async function readBytesGuarded(
  target: string,
  check: PathCheck,
  maxBytes: number,
): Promise<Buffer> {
  const handle = await open(target, constants.O_RDONLY);
  try {
    if (process.platform === 'linux') {
      await check(await realpath(`/proc/self/fd/${handle.fd}`));
    }
    const { size } = await handle.stat();
    if (size > maxBytes) {
      throw new Error(`File too large to read (${size} bytes, max ${maxBytes})`);
    }
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

/** Runs `use` on a path that stays on the checked folder, also when a symlink is swapped. */
export async function withGuardedDir<T>(
  target: string,
  check: PathCheck,
  use: (dir: string) => Promise<T>,
): Promise<T> {
  const real = await realpathNearest(target);
  await check(real);
  if (!IS_LINUX) return use(real);
  const handle = await openPinnedDir(real, check);
  try {
    return await use(`/proc/self/fd/${handle.fd}`);
  } finally {
    await handle.close();
  }
}

export async function readRangeGuarded(
  target: string,
  check: PathCheck,
  offset: number,
  length: number,
): Promise<{ size: number; mtimeMs: number; bytes: Buffer }> {
  // O_NONBLOCK: opening a FIFO would otherwise block until a writer appears.
  const handle = await open(target, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (process.platform === 'linux') {
      await check(await realpath(`/proc/self/fd/${handle.fd}`));
    }
    const info = await handle.stat();
    if (!info.isFile()) throw new Error(`Not a file: ${target}`);
    const buffer = Buffer.alloc(Math.max(0, Math.min(length, info.size - offset)));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
    return { size: info.size, mtimeMs: info.mtimeMs, bytes: buffer.subarray(0, bytesRead) };
  } finally {
    await handle.close();
  }
}

export function isInsideOrEqual(candidate: string, root: string): boolean {
  return (
    candidate === root || candidate.startsWith(root.endsWith(path.sep) ? root : root + path.sep)
  );
}

export function hasGitSegment(target: string): boolean {
  return target.split(/[\\/]+/).some((segment) => segment.toLowerCase() === '.git');
}

export function assertNoGitSegment(target: string, label: string): void {
  if (hasGitSegment(target)) {
    throw new Error(
      `${label} points inside a .git directory: ${target}. Writes there can run code on the next git command; change files outside .git.`,
    );
  }
}

interface ServerUrlCheck {
  ok: boolean;
  reason?: string;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function isOwnInterfaceAddress(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return Object.values(networkInterfaces()).some((addresses) =>
    addresses?.some((address) => address.address.toLowerCase() === host),
  );
}

export function checkServerUrlTransport(serverUrl: string): ServerUrlCheck {
  let url: URL;
  try {
    url = new URL(serverUrl);
  } catch {
    return { ok: false, reason: `ENGY_SERVER_URL is not a valid URL: ${serverUrl}` };
  }
  const secure = url.protocol === 'https:' || url.protocol === 'wss:';
  const plain = url.protocol === 'http:' || url.protocol === 'ws:';
  if (!secure && !plain) {
    return {
      ok: false,
      reason: `ENGY_SERVER_URL must start with https:// (or http:// for localhost), got: ${serverUrl}`,
    };
  }
  const host = url.hostname.toLowerCase();
  if (plain && !LOOPBACK_HOSTS.has(host) && !isOwnInterfaceAddress(host)) {
    return {
      ok: false,
      reason: `ENGY_SERVER_URL ${serverUrl} sends the daemon token over plain text to a non-local host. Use https:// (or wss://), run the server on localhost, or use an address of this machine.`,
    };
  }
  return { ok: true };
}
