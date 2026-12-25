import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveEngyDir } from '../engy-dir.js';
import { hasGitSegment, isInsideOrEqual } from '../ws/path-guard.js';
import { holdsEngySecrets } from './confine.js';

const SANDBOX_SOCKET_DIR = '/run/engy-mod';
export const SANDBOX_SOCKET_NAME = 's.sock';
const SANDBOX_BRIDGE = '/run/engy-bridge.mjs';
const BRIDGE_FILE = fileURLToPath(new URL('./sandbox-bridge.mjs', import.meta.url));

const HOME_SECRETS = [
  '.ssh',
  '.gnupg',
  '.aws',
  '.config',
  '.claude',
  '.codex',
  '.local/share/godot-kit',
];
// A read-only bind does not stop a connect() to a Unix socket, and these hold host sockets.
const SOCKET_DIRS = ['/run', '/var/run', '/proc', '/sys', '/dev'];
const SYSTEM_LINKS = ['/bin', '/sbin', '/lib', '/lib32', '/lib64'];

export interface SandboxPaths {
  modDir: string;
  containerDir: string;
  cwd: string;
  write: string[];
  read: string[];
}

function realNearest(target: string): string {
  if (existsSync(target)) return realpathSync(target);
  const parent = path.dirname(target);
  return parent === target ? target : path.join(realNearest(parent), path.basename(target));
}

function overlaps(a: string, b: string): boolean {
  return isInsideOrEqual(a, b) || isInsideOrEqual(b, a);
}

function engyDataDir(): string {
  return realNearest(resolveEngyDir());
}

function homeSecretDirs(): string[] {
  return HOME_SECRETS.map((dir) => realNearest(path.join(os.homedir(), dir)));
}

function coversHome(target: string): boolean {
  return isInsideOrEqual(realNearest(os.homedir()), target);
}

function refuse(reason: string): never {
  throw new Error(`Cannot start the mod server: ${reason}`);
}

function existingDir(target: string, field: string): string {
  try {
    const resolved = realpathSync(target);
    if (statSync(resolved).isDirectory()) return resolved;
  } catch (err) {
    throw new Error(`Cannot start the mod server: ${(err as Error).message}. Check ${field}.`, {
      cause: err,
    });
  }
  return refuse(`${target} is not a folder. Check ${field}.`);
}

function resolveContainer(containerDir: string): string {
  const container = existingDir(containerDir, 'the folder that holds the mod');
  if (
    coversHome(container) ||
    holdsEngySecrets({ container, engyDir: engyDataDir() }) ||
    homeSecretDirs().some((secret) => isInsideOrEqual(container, secret))
  ) {
    refuse(
      `${container} holds your home folder or your credentials, so a server cannot see it. Move the mod to a repo, workspace or project folder.`,
    );
  }
  return container;
}

function inside(container: string, target: string, field: string): string {
  const resolved = existingDir(target, field);
  if (!isInsideOrEqual(resolved, container)) {
    refuse(`${field} ${resolved} is outside ${container}. Set it to a folder inside.`);
  }
  return resolved;
}

/** The first entry below `dir` that a server must not change. Symlinks are not followed. */
async function findProtected(dir: string): Promise<string | null> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const target = path.join(dir, entry.name);
    const name = entry.name.toLowerCase();
    // A new mod.json where Engy looks for mods is a static mod that needs no Start click.
    if (name === '.git' || name === 'mod.json' || (name === 'mods' && entry.isDirectory())) {
      return target;
    }
    if (!entry.isDirectory()) continue;
    const found = await findProtected(target);
    if (found) return found;
  }
  return null;
}

function assertWritable(target: string, container: string, modDir: string, entry: string): void {
  const no = (why: string) => refuse(`server.write "${entry}" ${why}`);
  const engyDir = engyDataDir();

  if (!isInsideOrEqual(target, container)) no(`is outside ${container}.`);
  if (hasGitSegment(path.relative(container, target))) no('is inside .git.');
  if (isInsideOrEqual(container, target)) no('is the whole folder that holds the mod.');
  if (isInsideOrEqual(modDir, target)) no('holds the mod folder. Use a subfolder of it.');
  const engyInContainer = engyDir !== container && isInsideOrEqual(engyDir, container);
  if (engyInContainer && overlaps(target, engyDir)) no('overlaps the Engy data folder.');
  const inOwnFolder = isInsideOrEqual(target, modDir);
  // Only a workspace dir has a workspace.yaml, and Engy loads mods from these two folders there.
  const workspaceModDirs = existsSync(path.join(container, 'workspace.yaml'))
    ? ['mods', 'projects'].map((name) => path.join(container, name))
    : [];
  const touchesModFiles =
    path.basename(target).toLowerCase() === 'mods' ||
    [path.dirname(modDir), ...workspaceModDirs].some((dir) => overlaps(target, dir)) ||
    isInsideOrEqual(path.join(container, '.engy'), target) ||
    path.relative(container, target).split(path.sep).includes('.engy');
  if (!inOwnFolder && touchesModFiles) {
    no('touches .engy or another mod. Use a subfolder of the mod folder.');
  }
}

async function resolveWrite(entry: string, container: string, modDir: string): Promise<string> {
  const target = realNearest(path.resolve(modDir, entry));
  assertWritable(target, container, modDir, entry);
  mkdirSync(target, { recursive: true });
  const resolved = realpathSync(target);
  assertWritable(resolved, container, modDir, entry);
  const found = await findProtected(resolved);
  if (found) refuse(`server.write "${entry}" contains ${found}.`);
  return resolved;
}

function resolveRead(entry: string): string {
  const expanded =
    entry === '~' || entry.startsWith('~/') ? path.join(os.homedir(), entry.slice(1)) : entry;
  if (!path.isAbsolute(expanded)) {
    refuse(`server.read "${entry}" must be an absolute path or start with ~/.`);
  }
  const resolved = existingDir(expanded, `server.read "${entry}"`);
  const forbidden =
    resolved === '/' ||
    resolved === realNearest(os.tmpdir()) ||
    coversHome(resolved) ||
    isInsideOrEqual(resolved, engyDataDir()) ||
    homeSecretDirs().some((secret) => overlaps(resolved, secret)) ||
    SOCKET_DIRS.some((dir) => isInsideOrEqual(resolved, dir));
  if (forbidden) {
    refuse(`server.read "${entry}" is not allowed, because it can expose credentials.`);
  }
  return resolved;
}

export async function resolveSandboxPaths(request: SandboxPaths): Promise<SandboxPaths> {
  const containerDir = resolveContainer(request.containerDir);
  const modDir = inside(containerDir, request.modDir, 'the mod folder');
  return {
    containerDir,
    modDir,
    cwd: inside(containerDir, request.cwd, 'server.cwd'),
    read: request.read.map(resolveRead),
    write: await Promise.all(
      request.write.map((entry) => resolveWrite(entry, containerDir, modDir)),
    ),
  };
}

function isExecutableFile(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

export function findExecutable(command: string, cwd: string): string | null {
  const candidates = command.includes('/')
    ? [path.resolve(cwd, command)]
    : (process.env.PATH ?? '')
        .split(path.delimiter)
        .filter(Boolean)
        .map((dir) => path.join(dir, command));
  return candidates.find(isExecutableFile) ?? null;
}

/** Every path that the lookup of `file` goes through, symlinks included. */
function lookupPaths(file: string): string[] {
  const visited: string[] = [];
  const parts = path.resolve(file).split(path.sep).filter(Boolean);
  let current: string = path.sep;
  let links = 0;
  while (parts.length > 0) {
    const next = path.join(current, parts.shift() as string);
    visited.push(next);
    if (!lstatSync(next).isSymbolicLink()) {
      current = next;
      continue;
    }
    if (++links > 40) refuse(`${file} has too many symlinks.`);
    const target = readlinkSync(next);
    if (path.isAbsolute(target)) current = path.sep;
    parts.unshift(...target.split(path.sep).filter(Boolean));
  }
  return visited;
}

/** A server can rewrite its write folders, and so choose what the next start runs and binds. */
export function assertExecutableNotWritable(executable: string, write: string[]): void {
  const writable = lookupPaths(executable).some((visited) =>
    write.some((dir) => isInsideOrEqual(visited, dir)),
  );
  if (writable) {
    refuse(
      `the command ${executable} is in a server.write folder. Keep programs outside the folders that the server can write.`,
    );
  }
}

/** A toolchain or a venv, as opposed to a project that has a `bin` folder. */
function isInstallRoot(dir: string): boolean {
  const has = (name: string) => existsSync(path.join(dir, name));
  if (has('.git')) return false;
  if (has('pyvenv.cfg') || has('lib/node_modules') || has('lib/rustlib')) return true;
  return has('lib') && readdirSync(path.join(dir, 'lib')).some((name) => /^python3/.test(name));
}

/** The host paths that let a program outside /usr run: its toolchain, or only the file. */
function installBinds(executable: string): string[] {
  const secrets = [engyDataDir(), ...homeSecretDirs()];
  const bindFor = (file: string) => {
    const dir = path.dirname(file);
    const root = path.dirname(dir);
    const isToolchain =
      path.basename(dir) === 'bin' &&
      !coversHome(root) &&
      !secrets.some((secret) => overlaps(root, secret)) &&
      isInstallRoot(root);
    return isToolchain ? root : file;
  };
  const found = path.join(realpathSync(path.dirname(executable)), path.basename(executable));
  return [...new Set([bindFor(found), bindFor(realpathSync(executable))])].filter(
    (bind) => ![...secrets, '/usr'].some((dir) => isInsideOrEqual(bind, dir)),
  );
}

function systemArgs(): string[] {
  const links = SYSTEM_LINKS.flatMap((dir) => {
    const info = lstatSync(dir, { throwIfNoEntry: false });
    if (!info) return [];
    return info.isSymbolicLink() ? ['--symlink', readlinkSync(dir), dir] : ['--ro-bind', dir, dir];
  });
  return ['--ro-bind', '/usr', '/usr', '--ro-bind', '/etc', '/etc', ...links];
}

interface SandboxSpec {
  paths: SandboxPaths;
  command: string[];
  executable: string;
  socketDir: string;
  port: number;
  basePath: string;
}

export function sandboxEnv(port: number, basePath: string): Record<string, string> {
  return {
    PATH: '/usr/bin:/bin',
    HOME: os.homedir(),
    LANG: process.env.LANG ?? 'C.UTF-8',
    TERM: process.env.TERM ?? 'dumb',
    PORT: String(port),
    ENGY_MOD_BASE_PATH: basePath,
  };
}

export function bwrapArgs(spec: SandboxSpec): string[] {
  const { paths, command, executable, socketDir, port } = spec;
  const node = realpathSync(process.execPath);
  const ro = (dir: string) => ['--ro-bind', dir, dir];
  const engyDir = engyDataDir();
  const maskEngyDirUnder = (binds: string[]) =>
    binds.some((bind) => bind !== engyDir && isInsideOrEqual(engyDir, bind)) && existsSync(engyDir)
      ? ['--tmpfs', engyDir]
      : [];
  const installs = [executable, node]
    .filter((file) => !isInsideOrEqual(realpathSync(file), paths.containerDir))
    .flatMap(installBinds);

  const env = sandboxEnv(port, spec.basePath);
  // PATH entries such as fnm's per-shell links are not in the sandbox.
  env.PATH = [
    ...new Set([
      realpathSync(path.dirname(executable)),
      path.dirname(node),
      '/usr/local/bin',
      '/usr/bin',
      '/bin',
    ]),
  ].join(path.delimiter);

  return [
    '--unshare-all',
    '--die-with-parent',
    '--new-session',
    '--clearenv',
    ...Object.entries(env).flatMap(([key, value]) => ['--setenv', key, value]),
    ...systemArgs(),
    ...[
      '--proc',
      '/proc',
      '--dev',
      '/dev',
      '--tmpfs',
      '/tmp',
      '--tmpfs',
      realNearest(os.homedir()),
    ],
    ...[...new Set(installs)].flatMap(ro),
    // The mod can be inside the Engy folder, so mask after the reads and before the mod binds.
    ...paths.read.flatMap(ro),
    ...maskEngyDirUnder(paths.read),
    ...ro(paths.containerDir),
    ...maskEngyDirUnder([paths.containerDir]),
    ...paths.write.flatMap((dir) => ['--bind', dir, dir]),
    ...['--ro-bind', BRIDGE_FILE, SANDBOX_BRIDGE],
    ...['--ro-bind', socketDir, SANDBOX_SOCKET_DIR],
    ...['--chdir', paths.cwd, '--'],
    node,
    SANDBOX_BRIDGE,
    path.join(SANDBOX_SOCKET_DIR, SANDBOX_SOCKET_NAME),
    String(port),
    ...command,
  ];
}
